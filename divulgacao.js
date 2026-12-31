'use strict';
// Kit Marketplace: quem publica no perfil pessoal e nos grupos é a pessoa. O sistema só deixa o texto pronto
// e guarda onde cada anúncio já foi divulgado, para lembrar o que falta e de onde tirar quando vender.
const { conexao: db, erro } = require('./db');
const publicacoes = require('./publicacoes');
const { montarPublicacao, SITE_PADRAO } = require('./redes-sociais');

db.exec(`
CREATE TABLE IF NOT EXISTS grupos_facebook (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  link TEXT NOT NULL UNIQUE,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS divulgacoes (
  publicacao_id INTEGER NOT NULL REFERENCES publicacoes(id) ON DELETE CASCADE,
  destino TEXT NOT NULL,
  nome TEXT NOT NULL,
  link TEXT NOT NULL,
  feito_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (publicacao_id, destino)
);
`);
const MARKETPLACE = { nome: 'Marketplace', link: 'https://www.facebook.com/marketplace/you/selling' };
const MAX_GRUPOS = 60;

function grupos() { return db.prepare('SELECT id, nome, link FROM grupos_facebook ORDER BY id').all(); }
function feitos(id) { return db.prepare('SELECT destino, nome, link, feito_em FROM divulgacoes WHERE publicacao_id = ? ORDER BY feito_em, destino').all(id); }
function resumo() {
  const porAnuncio = {};
  for (const { publicacao_id, ...d } of db.prepare('SELECT * FROM divulgacoes ORDER BY feito_em, destino').all()) (porAnuncio[publicacao_id] ??= []).push(d);
  return { grupos: grupos(), feitos: porAnuncio };
}

// Aceita o link do navegador (/groups/...) e o que o aplicativo copia (/share/g/...)
function linkGrupo(v) {
  let u;
  try { u = new URL(String(v || '').trim()); } catch { throw erro('Cole o link do grupo, começando com https://'); }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== 'https:' || u.username || u.port || !(host === 'facebook.com' || host.endsWith('.facebook.com'))) throw erro('O link precisa ser de um grupo do facebook.com');
  const m = u.pathname.match(/^\/(groups|share\/g|share)\/([\w.-]+)/);
  if (!m) throw erro('Este link não é de um grupo. Abra o grupo no Facebook e copie o endereço dele');
  return `https://www.facebook.com/${m[1]}/${m[2]}/`;
}
function criarGrupo(dados) {
  const nome = typeof dados?.nome === 'string' ? dados.nome.trim() : '';
  if (!nome || nome.length > 80) throw erro('Informe o nome do grupo (até 80 letras)');
  const link = linkGrupo(dados.link);
  if (db.prepare('SELECT 1 FROM grupos_facebook WHERE link = ?').get(link)) throw erro('Este grupo já está na lista', 409);
  if (grupos().length >= MAX_GRUPOS) throw erro(`A lista aceita até ${MAX_GRUPOS} grupos`);
  db.prepare('INSERT INTO grupos_facebook (nome, link) VALUES (?, ?)').run(nome, link);
  return grupos();
}
// Tirar o grupo da lista não apaga o registro dos carros já divulgados nele
function removerGrupo(id) {
  if (!db.prepare('DELETE FROM grupos_facebook WHERE id = ?').run(Number(id)).changes) throw erro('Grupo não encontrado', 404);
  return grupos();
}

function marcar(id, dados) {
  const p = publicacoes.obter(id);
  const destino = String(dados?.destino || '');
  if (dados?.feito !== true && dados?.feito !== false) throw erro('Informe se o anúncio foi feito');
  if (!dados.feito) db.prepare('DELETE FROM divulgacoes WHERE publicacao_id = ? AND destino = ?').run(p.id, destino);
  else {
    if (p.situacao !== 'publicado' || !p.visivel) throw erro('Só dá para marcar um anúncio que está à venda no site');
    const m = destino.match(/^grupo:(\d+)$/);
    const alvo = destino === 'marketplace' ? MARKETPLACE : m && db.prepare('SELECT nome, link FROM grupos_facebook WHERE id = ?').get(Number(m[1]));
    if (!alvo) throw erro('Grupo não encontrado', 404);
    db.prepare('INSERT OR IGNORE INTO divulgacoes (publicacao_id, destino, nome, link) VALUES (?, ?, ?, ?)').run(p.id, destino, alvo.nome, alvo.link);
  }
  return feitos(p.id);
}

// Textos prontos: a descrição do Marketplace não repete título e valor, que têm campo próprio lá
function textos(id) {
  const a = publicacoes.publico(id);
  if (a.vendido) throw erro('Este anúncio já está marcado como vendido');
  const link = new URL(`/carro/${a.id}`, process.env.ENDERECO_PUBLICO || SITE_PADRAO).href;
  const grupo = montarPublicacao(a).texto.replace(/^🌐.*$/m, () => `🌐 Veja no nosso site: ${link}`);
  const rodape = grupo.slice(grupo.lastIndexOf('📍 Corrêa Veículos'));
  return { grupo, marketplace: [a.descricao, rodape].filter(Boolean).join('\n\n') };
}

module.exports = { resumo, criarGrupo, removerGrupo, marcar, textos, linkGrupo };
