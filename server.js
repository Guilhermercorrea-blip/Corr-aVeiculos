'use strict';
// Servidor da Corrêa Veículos: entrega as telas (pasta public) e a API em /api.
// A vitrine é pública. Sistema, anúncios, contratos e documentos exigem login.
const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('./db');
const auth = require('./auth');
const leitor = require('./leitor');
const contratos = require('./contratos');
const anuncios = require('./anuncios');
const publicacoes = require('./publicacoes');
const enviosAnuncios = require('./envios-anuncios');
const descricao = require('./descricao');
const placa = require('./placa');
const redesSociais = require('./redes-sociais');
const redesMeta = require('./redes-meta');
const galeriaLoja = require('./galeria-loja');
const nfe = require('./nfe');
const nfseServico = require('./nfse-servico');
const nfeDireta = require('./nfe-direta');
const avaliacoes = require('./avaliacoes');
const aniversarios = require('./aniversarios');
const divulgacao = require('./divulgacao');

const PORTA = Number(process.env.PORT) || 3000;
const PUBLICO = path.join(__dirname, 'public');
const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webmanifest': 'application/manifest+json',
};

// Endereços que abrem sem login
const PAGINAS_LIVRES = new Set(['/', '/sistema-para-revendas', '/robots.txt', '/sitemap.xml', '/loja.html', '/loja.css', '/loja.js', '/login.html', '/celular.html', '/fotos-anuncio.html', '/fotos-anuncio.js', '/redefinir.html', '/estilo.css', '/manifest.webmanifest']);
const API_LIVRE = [
  ['GET', /^\/api\/publico\/catalogo$/],
  ['GET', /^\/api\/publico\/carros\/\d+$/],
  ['GET', /^\/api\/publico\/loja-fotos$/],
  ['POST', /^\/api\/login$/],
  ['GET', /^\/api\/redefinir-senha\/[\w-]+$/],
  ['POST', /^\/api\/redefinir-senha$/],
  ['POST', /^\/api\/logout$/],
  ['GET', /^\/api\/primeiro-usuario$/],
  ['POST', /^\/api\/primeiro-usuario$/],
  ['GET', /^\/api\/envios\/[\w-]+$/],
  ['POST', /^\/api\/envios\/[\w-]+\/foto$/],
  ['GET', /^\/api\/anuncios-celular\/[\w-]+$/],
  ['POST', /^\/api\/anuncios-celular\/[\w-]+\/fotos$/],
];

function acessoLivre(metodo, caminho) {
  if (caminho.startsWith('/api/')) return API_LIVRE.some(([m, re]) => m === metodo && re.test(caminho));
  return PAGINAS_LIVRES.has(caminho) || caminho.startsWith('/img/') || /^\/carro\/\d+$/.test(caminho) || /^\/midia\/anuncios\/\d+\/\d+$/.test(caminho) || /^\/midia\/loja\/\d+$/.test(caminho);
}

const rotas = [];
function rota(metodo, padrao, fn) {
  const chaves = [];
  const re = new RegExp('^' + padrao.replace(/:(\w+)/g, (_, k) => (chaves.push(k), '([^/]+)')) + '$');
  rotas.push({ metodo, re, chaves, fn });
}

// ---------- login ----------

function lerCookie(req, nome) {
  const par = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(nome + '='));
  try { return par ? decodeURIComponent(par.slice(nome.length + 1)) : null; }
  catch { return null; }
}

// Atrás do proxy HTTPS da nuvem, o endereço real do visitante vem no cabeçalho
function ipDe(req) {
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  const encaminhado = req.headers['x-forwarded-for'];
  return local && encaminhado ? encaminhado.split(',')[0].trim() : req.socket.remoteAddress;
}

// O primeiro usuário só pode ser criado no próprio computador do sistema (nunca pela internet)
const pedidoLocal = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !req.headers['x-forwarded-for'];

function gravarCookie(ctx, token, maxAge) {
  const seguro = ctx.req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  ctx.res.setHeader('Set-Cookie', `sessao=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${seguro}`);
}

rota('POST', '/api/login', (p, q, corpo, ctx) => {
  const { token, maxAge } = auth.entrar(corpo, ipDe(ctx.req));
  gravarCookie(ctx, token, maxAge);
  return { ok: true };
});
rota('POST', '/api/logout', (p, q, corpo, ctx) => {
  auth.sair(ctx.token);
  gravarCookie(ctx, '', 0);
  return { ok: true };
});
rota('GET', '/api/primeiro-usuario', (p, q, c, ctx) => ({ disponivel: !auth.temUsuarios() && pedidoLocal(ctx.req), temUsuarios: auth.temUsuarios() }));
rota('POST', '/api/primeiro-usuario', (p, q, corpo, ctx) => {
  if (auth.temUsuarios()) throw db.erro('Já existe usuário. Entre com usuário e senha.', 403);
  if (!pedidoLocal(ctx.req)) throw db.erro('O primeiro usuário só pode ser criado no computador onde o sistema está instalado.', 403);
  auth.criarUsuario(corpo);
  const { token, maxAge } = auth.entrar(corpo, ipDe(ctx.req));
  gravarCookie(ctx, token, maxAge);
  return { ok: true };
});
rota('GET', '/api/redefinir-senha/:token', p => auth.usuarioDaRedefinicao(p.token));
rota('POST', '/api/redefinir-senha', (p, q, corpo) => auth.redefinirSenha(corpo));
rota('GET', '/api/eu', (p, q, c, ctx) => ctx.usuario);
rota('GET', '/api/usuarios', () => auth.listarUsuarios());
rota('POST', '/api/usuarios', (p, q, corpo) => auth.criarUsuario(corpo));
rota('DELETE', '/api/usuarios/:id', (p, q, c, ctx) => auth.removerUsuario(p.id, ctx.usuario.id));
rota('PUT', '/api/minha-senha', (p, q, corpo, ctx) => auth.trocarSenha(ctx.usuario.id, ctx.token, corpo));

// ---------- dados da loja ----------

// A API pública tem sua própria lista de campos; nunca reutilizar a API financeira aqui.
rota('GET', '/api/publico/catalogo', () => anuncios.catalogo());
rota('GET', '/api/publico/loja-fotos', () => galeriaLoja.listar());
// Galeria de fotos da loja (área da equipe)
rota('GET', '/api/site/loja-fotos', () => galeriaLoja.listar());
rota('POST', '/api/site/loja-fotos', (p, q, corpo) => galeriaLoja.adicionar({
  conteudo: Buffer.from(String(corpo.base64 || ''), 'base64'), tipoMime: corpo.tipo_mime, nomeOriginal: corpo.nome,
}));
rota('PUT', '/api/site/loja-fotos/ordem', (p, q, corpo) => galeriaLoja.ordenar(corpo.ids));
rota('DELETE', '/api/site/loja-fotos/:id', p => galeriaLoja.remover(p.id));
rota('GET', '/api/publico/carros/:id', p => anuncios.anuncioPublico(p.id));
rota('GET', '/api/site/anuncios', () => anuncios.listarAnuncios());
rota('PUT', '/api/site/anuncios/:id', (p, q, corpo) => anuncios.salvarAnuncio(p.id, corpo));
rota('DELETE', '/api/site/anuncios/:id', p => anuncios.retirarAnuncio(p.id));
rota('GET', '/api/site/config', () => anuncios.configPublica());
rota('PUT', '/api/site/config', (p, q, corpo) => anuncios.configurarSite(corpo));
rota('GET', '/api/site/publicacoes', () => publicacoes.listar());
rota('GET', '/api/site/publicacoes/:id', p => publicacoes.obter(p.id));
rota('POST', '/api/site/publicacoes', (p, q, corpo) => publicacoes.criar(corpo));
rota('PUT', '/api/site/publicacoes/:id', (p, q, corpo) => publicacoes.salvar(p.id, corpo));
rota('POST', '/api/site/publicacoes/:id/retirar', (p, q, corpo) => publicacoes.retirar(p.id, corpo.revisao));
rota('POST', '/api/site/publicacoes/:id/excluir', (p, q, corpo) => publicacoes.excluir(p.id, corpo.revisao));
rota('POST', '/api/site/publicacoes/:id/fotos', (p, q, corpo) => publicacoes.adicionarFoto(p.id, {
  conteudo: Buffer.from(String(corpo.base64 || ''), 'base64'), tipoMime: corpo.tipo_mime, nomeOriginal: corpo.nome,
}));
rota('GET', '/api/site/descricao/opcoes', () => ({ acessorios: descricao.ACESSORIOS, destaques: descricao.DESTAQUES }));
rota('POST', '/api/site/descricao', (p, q, corpo) => descricao.gerarDescricao(corpo));
rota('POST', '/api/site/redes/previa', (p, q, corpo) => redesSociais.montarPublicacao(corpo));
rota('GET', '/api/site/redes/conexao', () => redesMeta.conexao());
rota('GET', '/api/site/publicacoes/:id/redes', p => redesMeta.situacao(p.id));
rota('POST', '/api/site/publicacoes/:id/redes', (p, q, corpo) => redesMeta.postar(p.id, corpo));
// Vendido: a tela manda a capa já com o selo; o servidor deixa só ela e apaga as outras fotos do anúncio
rota('POST', '/api/site/publicacoes/:id/vendido', (p, q, corpo) => publicacoes.marcarVendido(p.id, corpo));
rota('POST', '/api/site/publicacoes/:id/redes-vendido', p => redesMeta.postarVendido(p.id));
// Kit Marketplace: textos prontos, lista de grupos e onde cada anúncio já foi divulgado
rota('GET', '/api/site/divulgacao', () => divulgacao.resumo());
rota('POST', '/api/site/grupos-facebook', (p, q, corpo) => divulgacao.criarGrupo(corpo));
rota('DELETE', '/api/site/grupos-facebook/:id', p => divulgacao.removerGrupo(p.id));
rota('GET', '/api/site/publicacoes/:id/kit', p => divulgacao.textos(p.id));
rota('PUT', '/api/site/publicacoes/:id/divulgacao', (p, q, corpo) => divulgacao.marcar(p.id, corpo));
rota('GET', '/api/site/estoque', () => publicacoes.estoque());
rota('GET', '/api/site/estoque/:id', p => publicacoes.dadosEstoque(p.id));
rota('POST', '/api/site/publicacoes/:id/celular', p => {
  const envio = enviosAnuncios.criar(p.id), rede = enderecosRede();
  const url = new URL('/fotos-anuncio.html', process.env.ENDERECO_PUBLICO || rede.ips[0] || rede.nome);
  url.searchParams.set('c', envio.codigo);
  return { ...envio, url: url.href };
});
rota('GET', '/api/site/publicacoes/:id/celular/:codigo', p => enviosAnuncios.acompanhar(p.id, p.codigo));
rota('POST', '/api/site/publicacoes/:id/celular/:codigo/encerrar', p => enviosAnuncios.encerrar(p.id, p.codigo));
rota('GET', '/api/anuncios-celular/:codigo', p => enviosAnuncios.publico(p.codigo));
rota('POST', '/api/anuncios-celular/:codigo/fotos', (p, q, corpo) => enviosAnuncios.enviar(p.codigo, {
  chave: corpo.chave, conteudo: Buffer.from(String(corpo.base64 || ''), 'base64'), tipoMime: corpo.tipo_mime, nomeOriginal: corpo.nome,
}));

rota('GET', '/api/resumo', () => db.resumo());
// Aniversariantes de hoje e dos próximos 7 dias, com a mensagem de parabéns pronta para o WhatsApp
rota('GET', '/api/aniversarios', () => aniversarios.listar());
rota('POST', '/api/aniversarios/:id/enviado', p => aniversarios.confirmar(p.id));
rota('GET', '/api/veiculos', (p, q) => db.listarVeiculos(q.get('status')));
rota('GET', '/api/veiculos/:id', p => db.obterVeiculo(p.id));
rota('PUT', '/api/veiculos/:id', (p, q, corpo) => db.atualizarVeiculo(p.id, corpo));
// Nota fiscal de entrada de consignação: XML para importar no Emissor do Sebrae
rota('GET', '/api/veiculos/:id/nfe/:tipo', async p => { await lerFichaDoCrlvAntigo(p.id); return nfe.sugestao(p.id, p.tipo); });
rota('POST', '/api/veiculos/:id/nfe/:tipo', (p, q, corpo) => nfe.gerarNota(p.id, p.tipo, corpo));
// Nota de serviço (comissão de banco) emitida direto na Receita. Só no computador da loja: pela internet nada disso funciona
// Na nuvem, NFSE_REMOTO=1 libera a emissão para quem estiver logado (o certificado fica no servidor e a senha dele é digitada a cada nota)
const emissaoLiberada = ctx => process.env.NFSE_REMOTO === '1' || pedidoLocal(ctx.req);
const soNoComputadorDaLoja = ctx => { if (!emissaoLiberada(ctx)) throw db.erro('A nota de serviço só pode ser emitida no computador da loja.', 403); };
rota('GET', '/api/nfse', (p, q, c, ctx) => { const d = nfseServico.listar(); return { ...d, habilitado: d.habilitado && emissaoLiberada(ctx) }; });
rota('POST', '/api/nfse/previa', (p, q, corpo, ctx) => { soNoComputadorDaLoja(ctx); return nfseServico.previa(corpo); });
rota('POST', '/api/nfse/emitir', (p, q, corpo, ctx) => { soNoComputadorDaLoja(ctx); return nfseServico.emitir(corpo); });
// NF-e direto na SEFAZ (página do carro). Mesma regra da nota de serviço: só onde a emissão está liberada
rota('GET', '/api/veiculos/:id/nfe/:tipo/direta', (p, q, c, ctx) => { const d = nfeDireta.estado(p.id, p.tipo); return { ...d, habilitado: d.habilitado && emissaoLiberada(ctx) }; });
rota('GET', '/api/veiculos/:id/notas', p => nfeDireta.notasDoCarro(p.id));
// Cancelamento (até 24 h) e carta de correção das notas da loja, na SEFAZ-SP
rota('POST', '/api/nfe-notas/:id/cancelar', (p, q, corpo, ctx) => { soNoComputadorDaLoja(ctx); return require('./nfe-eventos').cancelar(p.id, corpo); });
rota('POST', '/api/nfe-notas/:id/cce', (p, q, corpo, ctx) => { soNoComputadorDaLoja(ctx); return require('./nfe-eventos').cartaCorrecao(p.id, corpo); });
rota('GET', '/api/nfe-eventos/:id/xml', p => { const r = require('./nfe-eventos').xmlDoEvento(p.id); return { arquivo: r.arquivo, conteudo: r.conteudo }; });
rota('GET', '/api/nfe/devolucoes-pendentes', (p, q, c, ctx) => ({ pendentes: nfeDireta.devolucoesPendentes(), ambiente: nfeDireta.ambienteAtual('devolucao_consignacao'), habilitado: emissaoLiberada(ctx) }));
rota('POST', '/api/nfe/devolucoes-lote', (p, q, corpo, ctx) => { soNoComputadorDaLoja(ctx); return nfeDireta.emitirDevolucoes(corpo); });
rota('POST', '/api/veiculos/:id/nfe/:tipo/direta', (p, q, corpo, ctx) => { soNoComputadorDaLoja(ctx); return nfeDireta.emitir(p.id, p.tipo, corpo); });
rota('POST', '/api/veiculos/:id/nfe/:tipo/xml', (p, q, corpo) => nfeDireta.anexarXml(p.id, p.tipo, corpo.xml));
rota('GET', '/api/notas-mes', (p, q) => require('./notas-mes').listar(q.get('mes') || require('./notas-mes').mesAnterior()));
rota('GET', '/api/nfe-notas/:id/xml', p => nfeDireta.xmlDaNotaRegistrada(p.id));
rota('GET', '/api/nfe-envios/:id/xml', (p, q, c, ctx) => { soNoComputadorDaLoja(ctx); return nfeDireta.xmlDoEnvio(p.id); });
rota('GET', '/api/nfse/:id/xml', (p, q, c, ctx) => { soNoComputadorDaLoja(ctx); return nfseServico.xmlDaNota(Number(p.id)); });
rota('POST', '/api/compras', (p, q, corpo) => {
  if (corpo?.veiculo?.km_entrada == null || String(corpo.veiculo.km_entrada).trim() === '') throw db.erro('Informe o km de entrada do carro');
  return db.criarCompra(corpo);
});
rota('POST', '/api/estoque-rapido', (p, q, corpo) => db.criarEstoqueRapido(corpo.carros));
rota('DELETE', '/api/veiculos/:id', p => db.excluirVeiculo(p.id));
rota('GET', '/api/veiculos/:id/repasse', p => db.obterRascunhoRepasse(p.id));
rota('PUT', '/api/veiculos/:id/repasse', (p, q, corpo) => db.salvarRascunhoRepasse(p.id, corpo));
rota('PUT', '/api/veiculos/:id/devolvido', (p, q, corpo) => db.marcarDevolvido(p.id, corpo.devolvido !== false));
rota('GET', '/api/veiculos/:id/placa', p => placa.obter(p.id));
rota('PUT', '/api/veiculos/:id/placa', (p, q, corpo) => placa.salvar(p.id, corpo));
rota('POST', '/api/placa/interpretar', (p, q, corpo) => placa.interpretar(corpo));
rota('GET', '/api/placa/opcionais', () => placa.OPCIONAIS_PLACA);
rota('POST', '/api/veiculos/:id/gastos', (p, q, corpo) => db.adicionarGasto(p.id, corpo));
rota('DELETE', '/api/gastos/:id', p => db.removerGasto(p.id));
rota('POST', '/api/veiculos/:id/venda', (p, q, corpo) => {
  if (corpo?.troca && (corpo.troca.km_entrada == null || String(corpo.troca.km_entrada).trim() === '')) throw db.erro('Informe o km do carro da troca');
  return db.registrarVenda(p.id, corpo);
});
rota('PUT', '/api/veiculos/:id/venda', (p, q, corpo) => db.atualizarKmVenda(p.id, corpo));
rota('DELETE', '/api/veiculos/:id/venda', p => db.desfazerVenda(p.id));
rota('GET', '/api/veiculos/:id/avaliacao', p => avaliacoes.obter(p.id));
rota('POST', '/api/veiculos/:id/avaliacao/enviado', (p, q, corpo) => avaliacoes.confirmar(p.id, corpo));
rota('GET', '/api/pessoas', (p, q) => db.listarPessoas({ busca: q.get('busca'), cpf: q.get('cpf'), arquivadas: q.get('arquivadas') === '1' }));
rota('GET', '/api/pessoas/:id', p => db.obterPessoa(p.id));
rota('PUT', '/api/pessoas/:id', (p, q, corpo) => db.atualizarPessoa(p.id, corpo));
rota('DELETE', '/api/pessoas/:id', p => db.excluirPessoa(p.id));
rota('POST', '/api/pessoas/:id/restaurar', p => db.restaurarPessoa(p.id));
rota('GET', '/api/categorias', () => db.CATEGORIAS_GASTO);

// Endereços para abrir o sistema de outro computador ou do celular na mesma rede Wi-Fi
function enderecosRede() {
  const ips = Object.values(os.networkInterfaces()).flat()
    .filter(i => i.family === 'IPv4' && !i.internal && /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address))
    .map(i => `http://${i.address}:${PORTA}`);
  return { nome: `http://${os.hostname()}:${PORTA}`, ips };
}
// Na nuvem (ENDERECO_PUBLICO definido), o QR Code usa o endereço da internet
rota('GET', '/api/rede', () => (process.env.ENDERECO_PUBLICO
  ? { nome: process.env.ENDERECO_PUBLICO, ips: [process.env.ENDERECO_PUBLICO] }
  : enderecosRede()));
rota('GET', '/api/config', () => db.obterConfig());
rota('PUT', '/api/config', (p, q, corpo) => db.salvarConfig(corpo));
rota('GET', '/api/leitura/disponivel', () => ({ disponivel: Boolean(leitor.lerChave()) }));

// Recebe a foto/PDF em base64, guarda o arquivo e devolve o que foi lido nele
rota('POST', '/api/documentos/ler', (p, q, corpo) => lerDocumentoEnviado(corpo));
rota('POST', '/api/fotos', (p, q, corpo) => guardarFotoVeiculo(corpo));
rota('POST', '/api/hodometro/ler', (p, q, corpo) => lerHodometroEnviado(corpo));

// Envio pelo celular: o computador (logado) abre um "envio" com um código secreto, mostrado em QR Code.
// O celular manda as fotos para esse código sem precisar de login; o computador busca o que chegou.
const envios = new Map();
const VALIDADE_ENVIO = 3 * 3600e3;

rota('POST', '/api/envios', (p, q, corpo) => {
  const contexto = corpo.contexto || 'entrada';
  if (!['entrada', 'venda'].includes(contexto)) throw db.erro('Tipo de envio inválido');
  for (const [codigo, e] of envios) if (Date.now() - e.criado > VALIDADE_ENVIO) envios.delete(codigo);
  const codigo = crypto.randomBytes(12).toString('base64url');
  envios.set(codigo, { criado: Date.now(), contexto, itens: [] });
  return { codigo };
});

function pegarEnvio(codigo) {
  const envio = envios.get(String(codigo));
  if (!envio || Date.now() - envio.criado > VALIDADE_ENVIO) {
    throw db.erro('Código não encontrado ou vencido. Gere um QR Code novo no computador.', 404);
  }
  return envio;
}

rota('GET', '/api/envios/:codigo', p => pegarEnvio(p.codigo));

rota('POST', '/api/envios/:codigo/foto', async (p, q, corpo) => {
  const envio = pegarEnvio(p.codigo);
  const finalidade = corpo.finalidade || 'documento';
  if (!['documento', 'foto_veiculo', 'hodometro'].includes(finalidade)) throw db.erro('Tipo de arquivo inválido');
  if (corpo.destino === 'troca' && envio.contexto !== 'venda') throw db.erro('Este envio não é para um carro da troca');
  const item = { id: envio.itens.length + 1, nome: corpo.nome || `foto ${envio.itens.length + 1}`, status: 'lendo', resultado: null };
  envio.itens.push(item);
  try {
    item.resultado = finalidade === 'foto_veiculo' ? guardarFotoVeiculo(corpo)
      : finalidade === 'hodometro' ? await lerHodometroEnviado(corpo) : await lerDocumentoEnviado(corpo);
  } catch (e) {
    item.resultado = { erro: e.message };
  }
  item.status = 'pronto';
  const r = item.resultado;
  return { ok: !r.erro, tipo: r.tipo || null, nome: r.pessoa?.nome || r.veiculo?.placa || null, km: r.km ?? null, avisos: r.avisos || [], erro: r.erro || null };
});

// Fotos do carro são guardadas como imagens, sem leitura automática de documentos.
function guardarFotoVeiculo(corpo, tipo = 'foto_veiculo') {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(corpo.tipo_mime)) {
    throw db.erro('Para fotos do carro, envie uma imagem JPG, PNG ou WebP');
  }
  const destino = corpo.destino || 'principal';
  if (!['principal', 'troca'].includes(destino)) throw db.erro('Escolha o carro das fotos');
  const conteudo = Buffer.from(String(corpo.base64 || ''), 'base64');
  if (!conteudo.length) throw db.erro('Arquivo vazio');
  const assinatura = corpo.tipo_mime === 'image/jpeg' ? conteudo[0] === 0xff && conteudo[1] === 0xd8 && conteudo[2] === 0xff
    : corpo.tipo_mime === 'image/png' ? conteudo.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : conteudo.toString('ascii', 0, 4) === 'RIFF' && conteudo.toString('ascii', 8, 12) === 'WEBP';
  if (!assinatura) throw db.erro('A imagem não pôde ser reconhecida. Envie novamente como JPG, PNG ou WebP');
  const anexo_id = db.criarAnexo({ conteudo, tipoMime: corpo.tipo_mime, nomeOriginal: corpo.nome });
  db.definirTipoAnexo(anexo_id, tipo);
  return { anexo_id, tipo, destino, avisos: [] };
}

async function lerHodometroEnviado(corpo) {
  const salvo = guardarFotoVeiculo(corpo, 'hodometro');
  try {
    const lido = await leitor.lerHodometro({ conteudo: Buffer.from(corpo.base64, 'base64'), tipoMime: corpo.tipo_mime });
    return { ...salvo, ...lido };
  } catch (e) {
    if (!e.status) console.error(e);
    return { ...salvo, km: null, erro: e.status ? e.message : 'Não foi possível ler o km. Preencha manualmente ou tente outra foto.' };
  }
}

// CRLV anexado antes de a leitura pegar motor, potência etc.: lê de novo uma vez (só se o carro ainda não tem a ficha salva)
async function lerFichaDoCrlvAntigo(veiculoId) {
  try {
    const carro = db.conexao.prepare('SELECT placa, ficha_nfe FROM veiculos WHERE id = ?').get(veiculoId);
    if (!carro || JSON.parse(carro.ficha_nfe || '{}').motor) return;
    const crlvs = db.crlvsDoCarro(veiculoId);
    if (!crlvs.length || crlvs.some(a => a.ficha_lida != null)) return;
    const a = db.obterAnexo(crlvs[0].id);
    const lido = await leitor.lerDocumento({ conteudo: fs.readFileSync(a.caminho), tipoMime: a.tipo_mime });
    // só aproveita se o documento é mesmo deste carro
    const mesmo = lido.tipo === 'crlv' && (!carro.placa || !lido.veiculo.placa || lido.veiculo.placa === carro.placa.replace(/[^A-Z0-9]/gi, '').toUpperCase());
    db.guardarFichaAnexo(a.id, mesmo ? lido.ficha : {});
  } catch (e) {
    console.error('Releitura do CRLV para a nota:', e.message);
  }
}

async function lerDocumentoEnviado(corpo) {
  const conteudo = Buffer.from(String(corpo.base64 || ''), 'base64');
  if (!conteudo.length) throw db.erro('Arquivo vazio');
  const anexo_id = db.criarAnexo({ conteudo, tipoMime: corpo.tipo_mime, nomeOriginal: corpo.nome });
  // Se a leitura falhar, o arquivo continua anexado e o usuário preenche à mão
  try {
    const lido = await leitor.lerDocumento({ conteudo, tipoMime: corpo.tipo_mime });
    db.definirTipoAnexo(anexo_id, lido.tipo);
    if (lido.tipo === 'crlv') db.guardarFichaAnexo(anexo_id, lido.ficha);
    return { anexo_id, ...lido };
  } catch (e) {
    if (!e.status) console.error(e);
    return { anexo_id, erro: e.status ? e.message : 'Erro ao ler o documento: ' + e.message };
  }
}

// ---------- HTTP ----------

// Fotos de celular vão reduzidas pelo navegador, mas PDF pode ser maior
const LIMITE_CORPO = 30 * 1024 * 1024;

function lerCorpo(req) {
  return new Promise((resolve, reject) => {
    let dados = '';
    req.setEncoding('utf8');
    req.on('data', parte => {
      dados += parte;
      if (dados.length > LIMITE_CORPO) {
        reject(Object.assign(new Error('Arquivo grande demais (máximo 20 MB)'), { status: 413 }));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        const corpo = dados ? JSON.parse(dados) : {};
        if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) throw new Error('Objeto esperado');
        resolve(corpo);
      }
      catch { reject(Object.assign(new Error('JSON inválido'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function responder(res, status, corpo) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(corpo ?? null));
}

async function api(req, res, url, ctx) {
  for (const r of rotas) {
    const m = r.metodo === req.method && url.pathname.match(r.re);
    if (!m) continue;
    const params = Object.fromEntries(r.chaves.map((k, i) => [k, /^\d+$/.test(m[i + 1]) ? Number(m[i + 1]) : m[i + 1]]));
    try {
      let corpo = null;
      if (['POST', 'PUT'].includes(req.method)) {
        // Só aceita JSON: bloqueia formulários de outros sites tentando agir em nome de quem está logado
        if (!String(req.headers['content-type'] || '').includes('application/json')) throw db.erro('Envio inválido', 415);
        corpo = await lerCorpo(req);
      }
      return responder(res, 200, await r.fn(params, url.searchParams, corpo, ctx));
    } catch (e) {
      if (!e.status) console.error(e);
      return responder(res, e.status || 500, { erro: e.status ? e.message : 'Erro interno: ' + e.message });
    }
  }
  responder(res, 404, { erro: 'Rota não encontrada' });
}

// Endereço do site para o Google e para a prévia de link no WhatsApp/Facebook
function enderecoSite(req) {
  if (process.env.ENDERECO_PUBLICO) return process.env.ENDERECO_PUBLICO.replace(/\/+$/, '');
  return `http://${req.headers.host || 'localhost:' + PORTA}`;
}
const escaparAttr = t => String(t ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function robots(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
  res.end(`User-agent: *
Disallow: /sistema$
Disallow: /api/
Disallow: /anexos/
Disallow: /contrato/
Allow: /

Sitemap: ${enderecoSite(req)}/sitemap.xml
`);
}

function sitemap(req, res) {
  const base = enderecoSite(req);
  let carros = [];
  try { carros = anuncios.catalogo().carros.filter(c => !c.vendido); } catch (e) { console.error(e); }
  const urls = ['/', '/sistema-para-revendas', ...carros.map(c => `/carro/${c.id}`)];
  res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
  res.end(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(u => `  <url><loc>${escaparAttr(base + u)}</loc></url>`).join('\n')}
</urlset>
`);
}

// Página da loja com título, descrição e foto certos para a prévia do link (cada carro com a foto dele)
function paginaLoja(req, res, url, conteudo) {
  const base = enderecoSite(req);
  let html = conteudo.toString('utf8');
  const id = url.pathname.match(/^\/carro\/(\d+)$/)?.[1];
  let titulo = null, descricao = null, imagem = '/img/banner.jpg';
  if (id) {
    try {
      const c = anuncios.anuncioPublico(Number(id)).carro;
      const ano = c.ano_fab && c.ano_mod && c.ano_fab !== c.ano_mod ? `${c.ano_fab}/${c.ano_mod}` : (c.ano_mod || c.ano_fab || '');
      const preco = c.vendido ? 'Vendido' : c.preco ? (c.preco / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : 'Consulte';
      titulo = `${c.titulo}${ano ? ' ' + ano : ''} | Corrêa Veículos`;
      descricao = [preco, c.km ? `${Number(c.km).toLocaleString('pt-BR')} km` : '', c.cambio, 'Corrêa Veículos, Barra Bonita/SP'].filter(Boolean).join(' · ');
      if (c.fotos?.[0]?.url) imagem = c.fotos[0].url;
    } catch { /* carro fora do site: fica a prévia da loja */ }
  }
  if (titulo) {
    html = html.replace(/<title>[^<]*<\/title>/, `<title>${escaparAttr(titulo)}</title>`)
      .replace(/(<meta property="og:title" content=")[^"]*/, `$1${escaparAttr(titulo)}`)
      .replace(/(<meta property="og:description" content=")[^"]*/, `$1${escaparAttr(descricao)}`)
      .replace(/(<meta name="description" content=")[^"]*/, `$1${escaparAttr(descricao)}`);
  }
  html = html.replace(/(<meta property="og:image" content=")[^"]*/, `$1${escaparAttr(base + imagem)}`)
    .replace('<meta property="og:type"', `<meta property="og:url" content="${escaparAttr(base + url.pathname)}">
  <meta property="og:type"`);
  return html;
}

function estatico(res, url, req) {
  let relativo;
  try {
    relativo = url.pathname === '/' || /^\/carro\/\d+$/.test(url.pathname) ? 'loja.html'
      : url.pathname === '/sistema' ? 'index.html' : url.pathname === '/sistema-para-revendas' ? 'revendas.html'
      : decodeURIComponent(url.pathname).replace(/^\/+/, '');
  }
  catch { res.writeHead(400); return res.end('Endereço inválido'); }
  if (relativo.includes('\0')) { res.writeHead(400); return res.end('Endereço inválido'); }
  const arquivo = path.normalize(path.join(PUBLICO, relativo));
  if (arquivo !== PUBLICO && !arquivo.startsWith(PUBLICO + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(arquivo, (err, conteudo) => {
    if (err) { res.writeHead(404); return res.end('Não encontrado'); }
    if (relativo === 'loja.html' || relativo === 'revendas.html') {
      try { conteudo = paginaLoja(req, res, url, conteudo); } catch (e) { console.error(e); }
    }
    res.writeHead(200, { 'Content-Type': TIPOS[path.extname(arquivo)] || 'application/octet-stream', 'Cache-Control': url.pathname === '/fotos-anuncio.html' ? 'no-store' : 'no-cache' });
    res.end(conteudo);
  });
}

function enviarAnexo(res, id, veiculoPublico = null) {
  let anexo;
  try { anexo = veiculoPublico === 'loja' ? galeriaLoja.fotoPublica(id) : veiculoPublico === null ? db.obterAnexo(id) : anuncios.fotoPublica(veiculoPublico, id); }
  catch { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end('Anexo não encontrado'); }
  fs.readFile(anexo.caminho, (err, conteudo) => {
    if (err) { res.writeHead(404); return res.end('Arquivo não encontrado'); }
    res.writeHead(200, { 'Content-Type': anexo.tipo_mime, 'Content-Disposition': `inline; filename="${anexo.arquivo}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(conteudo);
  });
}

// Página simples de aviso (contrato que não pode sair, por exemplo)
function paginaAviso(res, status, mensagem) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Atenção</title><body style="font-family:system-ui,sans-serif;max-width:560px;margin:40px auto;padding:0 16px">
<h2 style="color:#b42318">Não foi possível gerar</h2><p style="font-size:1.1rem">${String(mensagem).replace(/</g, '&lt;')}</p>
<p><button onclick="close()" style="font:600 15px system-ui;padding:10px 18px;border-radius:8px;border:1px solid #1f3a5f;background:#fff;color:#1f3a5f">Fechar</button></p></body>`);
}

http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch { return responder(res, 400, { erro: 'Endereço inválido' }); }
  // A pasta de imagens é pública; caminhos codificados não podem alcançar telas privadas.
  try {
    const caminho = decodeURIComponent(url.pathname);
    if (/[\\\0]/.test(caminho) || caminho.split('/').some(p => p === '.' || p === '..') || /%[0-9a-f]{2}/i.test(caminho)) throw new Error('Caminho inválido');
  } catch { return responder(res, 400, { erro: 'Endereço inválido' }); }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (['/sistema', '/index.html', '/acesso.html', '/anuncios.html', '/login.html', '/fotos-anuncio.html'].includes(url.pathname)) res.setHeader('X-Robots-Tag', 'noindex');
  if (url.pathname === '/fotos-anuncio.html' || url.pathname.startsWith('/api/anuncios-celular/')) res.setHeader('Referrer-Policy', 'no-referrer');
  const token = lerCookie(req, 'sessao');
  const usuario = auth.usuarioDaSessao(token);
  const ctx = { req, res, token, usuario };

  if (!usuario && !acessoLivre(req.method, url.pathname)) {
    res.setHeader('Cache-Control', 'private, no-store');
    if (url.pathname.startsWith('/api/')) return responder(res, 401, { erro: 'Faça login para continuar' });
    res.writeHead(302, { Location: '/login.html' });
    return res.end();
  }

  // Favoritos antigos de /index.html continuam levando ao sistema.
  if (url.pathname === '/index.html' || url.pathname === '/sistema/') {
    res.writeHead(302, { Location: '/sistema' }); return res.end();
  }
  const fotoPublica = req.method === 'GET' && url.pathname.match(/^\/midia\/anuncios\/(\d+)\/(\d+)$/);
  if (fotoPublica) return enviarAnexo(res, Number(fotoPublica[2]), Number(fotoPublica[1]));
  const fotoLoja = req.method === 'GET' && url.pathname.match(/^\/midia\/loja\/(\d+)$/);
  if (fotoLoja) return enviarAnexo(res, Number(fotoLoja[1]), 'loja');

  const anexo = url.pathname.match(/^\/anexos\/(\d+)$/);
  if (anexo) return enviarAnexo(res, Number(anexo[1]));
  // Todas as notas do mês (XML + PDF) em um ZIP (só logado)
  const zipMes = url.pathname.match(/^\/notas-mes\/(\d{4}-\d{2})\.zip$/);
  if (zipMes) {
    try {
      const r = require('./notas-mes').zipDoMes(zipMes[1]);
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="' + r.arquivo + '"', 'Cache-Control': 'no-store' });
      return res.end(r.zip);
    } catch (e) {
      if (!e.status) console.error(e);
      return paginaAviso(res, e.status || 500, e.message);
    }
  }
  // DANFE da NF-e emitida direto pelo sistema (página para imprimir / salvar PDF), a partir do XML autorizado
  // "Baixar PDF": o DANFE como arquivo PDF, gerado do XML autorizado (só logado)
  const danfePdf = url.pathname.match(/^\/danfe(-nota)?\/(\d+)\.pdf$/);
  if (danfePdf) {
    try {
      const origem = danfePdf[1] ? nfeDireta.xmlDaNotaRegistrada(Number(danfePdf[2])) : nfeDireta.xmlDoEnvio(Number(danfePdf[2]));
      const chavePdf = (String(origem.conteudo).match(/Id="NFe(\d{44})"/) || [])[1];
      const cancelada = !!(chavePdf && db.conexao.prepare('SELECT cancelada_em FROM nfe_notas WHERE chave = ?').get(chavePdf)?.cancelada_em);
      const r = require('./danfe-pdf').gerarDanfePdf(origem.conteudo, { cancelada });
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="DANFE-' + r.numero + '-' + r.chave + '.pdf"', 'Cache-Control': 'no-store' });
      return res.end(r.pdf);
    } catch (e) {
      if (!e.status) console.error(e);
      return paginaAviso(res, e.status || 500, e.message);
    }
  }
  // Carta de correção para imprimir (só logado)
  const cce = url.pathname.match(/^\/cce\/(\d+)$/);
  if (cce) {
    try {
      const html = require('./nfe-eventos').paginaCce(Number(cce[1]));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    } catch (e) {
      if (!e.status) console.error(e);
      return paginaAviso(res, e.status || 500, e.message);
    }
  }
  // DANFE de uma nota feita pelo Emissor, a partir do XML autorizado anexado ao carro
  const danfeNota = url.pathname.match(/^\/danfe-nota\/(\d+)$/);
  if (danfeNota) {
    try {
      const html = require('./danfe').gerarDanfe(nfeDireta.xmlDaNotaRegistrada(Number(danfeNota[1])).conteudo);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    } catch (e) {
      if (!e.status) console.error(e);
      return paginaAviso(res, e.status || 500, e.message);
    }
  }
  const danfeUrl = url.pathname.match(/^\/danfe\/(\d+)$/);
  if (danfeUrl) {
    try {
      const html = require('./danfe').gerarDanfe(nfeDireta.xmlDoEnvio(Number(danfeUrl[1])).conteudo);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    } catch (e) {
      if (!e.status) console.error(e);
      return paginaAviso(res, e.status || 500, e.message);
    }
  }
  const contrato = url.pathname.match(/^\/contrato\/(\d+)\/(entrada|compra|consignacao|venda|repasse|avaliacao)$/);
  if (contrato) {
    try {
      const html = contratos.gerarContrato(Number(contrato[1]), contrato[2], Object.fromEntries(url.searchParams));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    } catch (e) {
      if (!e.status) console.error(e);
      return paginaAviso(res, e.status || 500, e.message);
    }
  }
  if (url.pathname.startsWith('/api/')) return api(req, res, url, ctx);
  if (url.pathname === '/robots.txt') return robots(req, res);
  if (url.pathname === '/sitemap.xml') return sitemap(req, res);
  estatico(res, url, req);
}).listen(PORTA, () => {
  const rede = enderecosRede();
  console.log(`Corrêa Veículos rodando em http://localhost:${PORTA}`);
  console.log(`No outro computador ou no celular (mesmo Wi-Fi): ${[...rede.ips, rede.nome].join('  ou  ')}`);
  if (!auth.temUsuarios()) console.log('Primeiro acesso: abra http://localhost:' + PORTA + ' NESTE computador para criar o usuário.');
  console.log('Para fechar o sistema, feche esta janela.');
});

// Anúncios vendidos há mais de 15 dias saem do site e a foto é apagada (ao ligar e a cada 6 horas)
function limparVendidos() {
  try { const n = publicacoes.limparVendidos(); if (n) console.log(`${n} anúncio(s) vendido(s) há mais de ${publicacoes.DIAS_VENDIDO} dias excluído(s).`); }
  catch (e) { console.error('Falha ao limpar anúncios vendidos:', e.message); }
}
limparVendidos();
setInterval(limparVendidos, 6 * 60 * 60 * 1000).unref();
