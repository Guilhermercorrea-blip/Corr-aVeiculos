'use strict';
// Banco de dados da loja (SQLite embutido no Node 24, sem instalar nada).
// Todos os valores em dinheiro ficam em CENTAVOS (número inteiro) para não ter erro de arredondamento.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { calcularImpostosVenda } = require('./impostos');

// PASTA_DADOS permite rodar testes sem mexer nos dados reais da loja
const PASTA_DADOS = process.env.PASTA_DADOS || path.join(__dirname, 'data');
fs.mkdirSync(PASTA_DADOS, { recursive: true });
const db = new DatabaseSync(path.join(PASTA_DADOS, 'loja.db'));

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS pessoas (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  cpf TEXT UNIQUE,
  rg TEXT,
  nascimento TEXT,
  telefone TEXT,
  email TEXT,
  cep TEXT,
  endereco TEXT,
  numero TEXT,
  bairro TEXT,
  cidade TEXT,
  uf TEXT,
  arquivado_em TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS veiculos (
  id INTEGER PRIMARY KEY,
  marca_modelo TEXT NOT NULL,
  ano_fab INTEGER,
  ano_mod INTEGER,
  cor TEXT,
  combustivel TEXT,
  placa TEXT,
  renavam TEXT,
  chassi TEXT,
  km_entrada INTEGER,
  -- compra: vai para o nome da loja
  -- compra_sem_transferir: loja já pagou, fica em consignação com adendo de quitação
  -- consignacao: dono recebe quando vender
  -- troca: entrou como parte do pagamento de uma venda
  tipo_entrada TEXT NOT NULL CHECK (tipo_entrada IN ('compra', 'compra_sem_transferir', 'consignacao', 'troca')),
  status TEXT NOT NULL DEFAULT 'estoque' CHECK (status IN ('estoque', 'vendido', 'devolvido')),
  fornecedor_id INTEGER REFERENCES pessoas(id),
  entrada_em TEXT NOT NULL,
  valor_compra INTEGER NOT NULL DEFAULT 0,
  valor_consignacao INTEGER,
  comissao INTEGER,
  forma_pagamento TEXT,
  obs TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS gastos (
  id INTEGER PRIMARY KEY,
  veiculo_id INTEGER NOT NULL REFERENCES veiculos(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  categoria TEXT NOT NULL,
  descricao TEXT,
  valor INTEGER NOT NULL,
  criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS vendas (
  id INTEGER PRIMARY KEY,
  veiculo_id INTEGER NOT NULL UNIQUE REFERENCES veiculos(id),
  comprador_id INTEGER NOT NULL REFERENCES pessoas(id),
  vendido_em TEXT NOT NULL,
  km_saida INTEGER,
  valor_venda INTEGER NOT NULL,
  valor_entrada INTEGER,
  forma_entrada TEXT,
  valor_financiado INTEGER,
  banco TEXT,
  parcelas INTEGER,
  valor_troca INTEGER,
  troca_veiculo_id INTEGER REFERENCES veiculos(id),
  valor_saldo INTEGER,
  saldo_vencimento TEXT,
  obs TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- Fotos e PDFs anexados (CNH, CRLV...). O arquivo fica em data/anexos/<id>.<ext>
CREATE TABLE IF NOT EXISTS anexos (
  id INTEGER PRIMARY KEY,
  veiculo_id INTEGER REFERENCES veiculos(id) ON DELETE CASCADE,
  tipo TEXT,
  nome_original TEXT,
  tipo_mime TEXT NOT NULL,
  arquivo TEXT NOT NULL,
  criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- Dados da loja usados nos contratos
CREATE TABLE IF NOT EXISTS config (
  chave TEXT PRIMARY KEY,
  valor TEXT
);

-- Notas fiscais geradas para importar no Emissor do Sebrae (o número não pode repetir na série)
CREATE TABLE IF NOT EXISTS nfe_notas (
  id INTEGER PRIMARY KEY,
  veiculo_id INTEGER NOT NULL REFERENCES veiculos(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL,
  serie INTEGER NOT NULL DEFAULT 1,
  numero INTEGER NOT NULL,
  chave TEXT NOT NULL,
  valor INTEGER NOT NULL,
  ncm TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  UNIQUE (serie, numero)
);

-- NFS-e de comissão de banco emitidas pela API da Receita (o número do DPS não pode repetir na série e no ambiente)
CREATE TABLE IF NOT EXISTS nfse_notas (
  id INTEGER PRIMARY KEY,
  ambiente TEXT NOT NULL,
  serie INTEGER NOT NULL DEFAULT 1,
  n_dps INTEGER NOT NULL,
  tomador TEXT NOT NULL,
  competencia TEXT NOT NULL,
  valor INTEGER NOT NULL,
  ticket TEXT,
  status TEXT NOT NULL,
  chave TEXT,
  numero_nfse TEXT,
  mensagem TEXT,
  xml_nfse TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  UNIQUE (ambiente, serie, n_dps)
);

-- NF-e enviadas pelo sistema direto à SEFAZ (cada tentativa fica registrada; a autorizada guarda o XML com o protocolo)
CREATE TABLE IF NOT EXISTS nfe_envios (
  id INTEGER PRIMARY KEY,
  veiculo_id INTEGER NOT NULL,
  tipo TEXT NOT NULL,
  ambiente TEXT NOT NULL,
  numero INTEGER NOT NULL,
  chave TEXT NOT NULL,
  situacao TEXT NOT NULL,
  cstat TEXT,
  motivo TEXT,
  protocolo TEXT,
  xml TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_gastos_veiculo ON gastos(veiculo_id);
CREATE INDEX IF NOT EXISTS idx_anexos_veiculo ON anexos(veiculo_id);
CREATE INDEX IF NOT EXISTS idx_veiculos_status ON veiculos(status);

CREATE VIEW IF NOT EXISTS v_veiculos AS
SELECT v.*,
       p.nome AS fornecedor_nome,
       COALESCE((SELECT SUM(g.valor) FROM gastos g WHERE g.veiculo_id = v.id), 0) AS total_gastos,
       vd.valor_venda, vd.vendido_em, vd.comprador_id, c.nome AS comprador_nome
FROM veiculos v
LEFT JOIN pessoas p ON p.id = v.fornecedor_id
LEFT JOIN vendas vd ON vd.veiculo_id = v.id
LEFT JOIN pessoas c ON c.id = vd.comprador_id;
`);

// Colunas novas em bancos criados antes delas existirem
for (const [coluna, tipo] of [['tomador_doc', 'TEXT'], ['tomador_nome', 'TEXT'], ['veiculo_id', 'INTEGER']]) {
  if (!db.prepare('PRAGMA table_info(nfse_notas)').all().some(c => c.name === coluna)) db.exec(`ALTER TABLE nfse_notas ADD COLUMN ${coluna} ${tipo}`);
}
const colunasPessoa = db.prepare('PRAGMA table_info(pessoas)').all().map(c => c.name);
if (!colunasPessoa.includes('arquivado_em')) db.exec('ALTER TABLE pessoas ADD COLUMN arquivado_em TEXT');
// Inscrição estadual de empresa (ex.: loja que vendeu um carro): vai na nota quando o destinatário é contribuinte
if (!colunasPessoa.includes('ie')) db.exec('ALTER TABLE pessoas ADD COLUMN ie TEXT');
const colunasVeiculo = db.prepare('PRAGMA table_info(veiculos)').all().map(c => c.name);
// Quando o CRV está no nome de outra pessoa (procuração): a nota e o campo "Proprietário no CRV" do contrato usam esta pessoa
if (!colunasVeiculo.includes('proprietario_crv_id')) db.exec('ALTER TABLE veiculos ADD COLUMN proprietario_crv_id INTEGER REFERENCES pessoas(id)');
if (!colunasVeiculo.includes('valor_consignacao')) db.exec('ALTER TABLE veiculos ADD COLUMN valor_consignacao INTEGER');
// Dados técnicos do CRLV para a nota de venda (RENAVE): motor, potência, cilindradas, peso... (JSON)
if (!colunasVeiculo.includes('ficha_nfe')) db.exec('ALTER TABLE veiculos ADD COLUMN ficha_nfe TEXT');
// Dados técnicos lidos do CRLV (motor, potência, cilindradas, peso, lotação) para pré-preencher a nota (JSON; '{}' = já lido, nada aproveitável)
if (!db.prepare('PRAGMA table_info(anexos)').all().some(c => c.name === 'ficha_lida')) db.exec('ALTER TABLE anexos ADD COLUMN ficha_lida TEXT');
if (!colunasVeiculo.includes('rascunho_repasse')) db.exec('ALTER TABLE veiculos ADD COLUMN rascunho_repasse TEXT');
// Chave da nota de entrada que a devolução de consignação aponta
if (!db.prepare('PRAGMA table_info(nfe_notas)').all().some(c => c.name === 'referencia')) db.exec('ALTER TABLE nfe_notas ADD COLUMN referencia TEXT');
// XML autorizado (nfeProc, com o protocolo) anexado depois que o Emissor transmite: dá os botões "Baixar nota" (DANFE) e "Baixar XML"
for (const coluna of ['xml_autorizado', 'protocolo']) {
  if (!db.prepare('PRAGMA table_info(nfe_notas)').all().some(c => c.name === coluna)) db.exec(`ALTER TABLE nfe_notas ADD COLUMN ${coluna} TEXT`);
}
const colunasVenda = db.prepare('PRAGMA table_info(vendas)').all().map(c => c.name);
for (const [coluna, tipo] of [['forma_pagamento', 'TEXT'], ['valor_pix', 'INTEGER'], ['valor_deposito', 'INTEGER'], ['valor_dinheiro', 'INTEGER']]) {
  if (!colunasVenda.includes(coluna)) db.exec(`ALTER TABLE vendas ADD COLUMN ${coluna} ${tipo}`);
}

const TIPOS_ENTRADA =['compra', 'compra_sem_transferir', 'consignacao', 'troca'];
const CATEGORIAS_GASTO = ['oficina', 'pecas', 'combustivel', 'documentacao', 'estetica', 'comissao', 'outros'];

const CAMPOS_PESSOA = ['nome', 'cpf', 'rg', 'nascimento', 'telefone', 'email', 'cep', 'endereco', 'numero', 'bairro', 'cidade', 'uf', 'ie'];
const CAMPOS_VEICULO = ['marca_modelo', 'ano_fab', 'ano_mod', 'cor', 'combustivel', 'placa', 'renavam', 'chassi', 'km_entrada',
  'tipo_entrada', 'entrada_em', 'valor_compra', 'valor_consignacao', 'comissao', 'forma_pagamento', 'obs'];
const CAMPOS_GASTO = ['data', 'categoria', 'descricao', 'valor'];
const CAMPOS_VENDA = ['vendido_em', 'km_saida', 'valor_venda', 'forma_pagamento', 'valor_pix', 'valor_deposito', 'valor_dinheiro',
  'valor_financiado', 'banco', 'parcelas', 'valor_troca', 'valor_saldo', 'saldo_vencimento', 'obs'];
const INTEIROS = new Set(['ano_fab', 'ano_mod', 'km_entrada', 'valor_compra', 'valor_consignacao', 'comissao', 'valor', 'km_saida', 'valor_venda',
  'valor_entrada', 'valor_pix', 'valor_deposito', 'valor_dinheiro', 'valor_financiado', 'parcelas', 'valor_troca', 'valor_saldo']);
// Formas de pagamento da venda: à vista (PIX, depósito e/ou dinheiro), entrada + financiamento, ou só financiamento
const FORMAS_PAGAMENTO = ['avista', 'entrada_financiamento', 'financiamento'];
const MEIOS_PAGAMENTO = { pix: ['PIX', 'valor_pix'], deposito: ['Depósito bancário', 'valor_deposito'], dinheiro: ['Dinheiro', 'valor_dinheiro'], financiamento: ['Financiamento', 'valor_financiado'] };
const DATAS = new Set(['nascimento', 'entrada_em', 'vendido_em', 'data', 'saldo_vencimento']);
const SO_DIGITOS = new Set(['cpf', 'renavam', 'cep']);
const MAIUSCULAS = new Set(['placa', 'chassi', 'uf']);

function erro(mensagem, status = 400) {
  const e = new Error(mensagem);
  e.status = status;
  return e;
}

// Datas da loja seguem São Paulo, mesmo quando o servidor está em UTC.
const formatoDataLoja = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.FUSO_LOJA || 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function agora() {
  const p = Object.fromEntries(formatoDataLoja.formatToParts(new Date()).map(parte => [parte.type, parte.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

// Pega só os campos permitidos e normaliza (vazio vira null, números viram inteiros, placa em maiúsculas...)
function limpar(campos, dados = {}) {
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) throw erro('Dados do formulário inválidos');
  const saida = {};
  for (const c of campos) {
    if (!(c in dados)) continue;
    let v = dados[c];
    if (typeof v === 'string') v = v.trim();
    if (v === '' || v === undefined) v = null;
    if (v !== null && INTEIROS.has(c)) {
      if (!['number', 'string'].includes(typeof v)) throw erro(`Valor inválido no campo "${c}"`);
      v = Number(v);
      if (!Number.isSafeInteger(v) || v < 0) throw erro(`O campo "${c}" deve ser um número inteiro maior ou igual a zero`);
    } else if (v !== null) {
      v = String(v).trim();
      if (SO_DIGITOS.has(c)) v = v.replace(/\D/g, '');
      if (MAIUSCULAS.has(c)) v = v.toUpperCase().replace(c === 'placa' ? /[^A-Z0-9]/g : /\s/g, '');
      if (v === '') v = null;
    }
    if (v !== null && DATAS.has(c) && !dataValida(v)) throw erro(`Data inválida no campo "${c}"`);
    saida[c] = v;
  }
  return saida;
}

function dataValida(valor) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(valor);
  if (!m) return false;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() + 1 === Number(m[2]) && d.getUTCDate() === Number(m[3]) &&
    (m[4] === undefined || Number(m[4]) <= 23 && Number(m[5]) <= 59 && Number(m[6] || 0) <= 59);
}

function descreverPagamento(venda) {
  const partes = Object.values(MEIOS_PAGAMENTO).filter(([, campo]) => venda[campo] > 0).map(([nome]) => nome);
  if (!venda.valor_pix && !venda.valor_deposito && !venda.valor_dinheiro && venda.valor_entrada > 0) partes.unshift(venda.forma_entrada || 'Entrada');
  if (venda.valor_troca > 0) partes.push('Carro na troca');
  if (venda.valor_saldo > 0) partes.push('Saldo a receber');
  return partes.join(' + ') || 'Não informado';
}

function inserir(tabela, obj) {
  const cols = Object.keys(obj);
  const sql = `INSERT INTO ${tabela} (${cols.join(', ')}) VALUES (${cols.map(c => '@' + c).join(', ')})`;
  return Number(db.prepare(sql).run(obj).lastInsertRowid);
}

function atualizar(tabela, id, obj) {
  const cols = Object.keys(obj);
  if (!cols.length) return;
  db.prepare(`UPDATE ${tabela} SET ${cols.map(c => `${c} = @${c}`).join(', ')} WHERE id = @id`).run({ ...obj, id });
}

function transacao(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function diasEntre(inicio, fim) {
  return Math.max(0, Math.floor((new Date(fim) - new Date(inicio)) / 86400000));
}

// Custo total = compra + gastos (+ impostos da venda, quando o carro comprado pela loja já foi vendido);
// lucro = venda - custo total. Os impostos seguem a nota fiscal de venda (ver impostos.js).
function comCalculos(v) {
  const impostos = v.valor_venda != null && v.tipo_entrada === 'compra'
    ? calcularImpostosVenda(v.valor_venda, v.valor_compra, v.vendido_em) : null;
  const custo_total = v.valor_compra + v.total_gastos + (impostos?.total || 0);
  return {
    ...v,
    impostos,
    total_impostos: impostos?.total || 0,
    custo_total,
    lucro: v.valor_venda == null ? null : v.valor_venda - custo_total,
    dias_estoque: diasEntre(v.entrada_em, v.vendido_em || agora()),
  };
}

// Cadastra a pessoa ou, se o CPF já existe, atualiza o cadastro dela. Devolve o id.
function salvarPessoa(dados, { reativar = true } = {}) {
  const p = limpar(CAMPOS_PESSOA, dados);
  if (!p.nome) throw erro('Informe o nome da pessoa');
  if (p.cpf) {
    const existente = db.prepare('SELECT id FROM pessoas WHERE cpf = ?').get(p.cpf);
    if (existente) {
      const preenchidos = Object.fromEntries(Object.entries(p).filter(([, v]) => v !== null));
      atualizar('pessoas', existente.id, { ...preenchidos, ...(reativar ? { arquivado_em: null } : {}) });
      return existente.id;
    }
  }
  return inserir('pessoas', p);
}

function validarVeiculo(v) {
  if (!v.marca_modelo) throw erro('Informe a marca/modelo do carro');
  if (v.tipo_entrada && !TIPOS_ENTRADA.includes(v.tipo_entrada)) throw erro('Tipo de entrada inválido');
}

const PASTA_ANEXOS = path.join(PASTA_DADOS, 'anexos');
fs.mkdirSync(PASTA_ANEXOS, { recursive: true });
const EXTENSOES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

function criarAnexo({ conteudo, tipoMime, nomeOriginal }) {
  const ext = EXTENSOES[tipoMime];
  if (!ext) throw erro('Envie uma foto (JPG, PNG) ou um PDF');
  let caminho;
  try {
    return transacao(() => {
      const id = inserir('anexos', { tipo_mime: tipoMime, nome_original: nomeOriginal || null, arquivo: 'pendente' });
      const arquivo = `${id}.${ext}`;
      caminho = path.join(PASTA_ANEXOS, arquivo);
      fs.writeFileSync(caminho, conteudo);
      atualizar('anexos', id, { arquivo });
      return id;
    });
  } catch (e) {
    if (caminho) fs.rmSync(caminho, { force: true });
    throw e;
  }
}

function definirTipoAnexo(id, tipo) {
  atualizar('anexos', id, { tipo });
}

function guardarFichaAnexo(id, ficha) {
  atualizar('anexos', id, { ficha_lida: JSON.stringify(ficha || {}) });
}

// CRLVs do carro: o mais recente primeiro (com ou sem a ficha já lida)
function crlvsDoCarro(veiculoId) {
  return db.prepare("SELECT id, ficha_lida FROM anexos WHERE veiculo_id = ? AND tipo = 'crlv' ORDER BY id DESC").all(veiculoId);
}

function obterAnexo(id) {
  const a = db.prepare('SELECT * FROM anexos WHERE id = ?').get(id);
  if (!a) throw erro('Anexo não encontrado', 404);
  return { ...a, caminho: path.join(PASTA_ANEXOS, a.arquivo) };
}

// Liga ao carro os anexos lidos antes de salvar (só os que ainda não têm carro)
function vincularAnexos(ids, veiculoId) {
  const lista = (Array.isArray(ids) ? ids : []).map(Number).filter(n => Number.isSafeInteger(n) && n > 0);
  const sql = db.prepare('UPDATE anexos SET veiculo_id = ? WHERE id = ? AND veiculo_id IS NULL');
  for (const id of lista) sql.run(veiculoId, id);
}

function criarCompra({ pessoa, veiculo, anexos, proprietario_crv } = {}) {
  const v = limpar(CAMPOS_VEICULO, veiculo);
  validarVeiculo(v);
  if (!v.tipo_entrada || v.tipo_entrada === 'troca') throw erro('Escolha se é compra ou consignação');
  if (v.valor_compra == null) throw erro('Informe o valor do carro');
  v.entrada_em = v.entrada_em || agora();
  return transacao(() => {
    const fornecedor_id = salvarPessoa(pessoa);
    const proprietario_crv_id = proprietario_crv?.nome ? salvarPessoa(proprietario_crv) : null;
    const id = inserir('veiculos', { ...v, fornecedor_id, proprietario_crv_id, status: 'estoque' });
    vincularAnexos(anexos, id);
    return { id };
  });
}

function listarVeiculos(status) {
  const linhas = status
    ? db.prepare('SELECT * FROM v_veiculos WHERE status = ? ORDER BY COALESCE(vendido_em, entrada_em) DESC').all(status)
    : db.prepare('SELECT * FROM v_veiculos ORDER BY entrada_em DESC').all();
  return linhas.map(comCalculos);
}

function obterVeiculo(id) {
  const v = db.prepare('SELECT * FROM v_veiculos WHERE id = ?').get(id);
  if (!v) throw erro('Carro não encontrado', 404);
  const pessoa = pid => (pid ? db.prepare('SELECT * FROM pessoas WHERE id = ?').get(pid) : null);
  const linhaVenda = db.prepare('SELECT * FROM vendas WHERE veiculo_id = ?').get(id);
  const venda = linhaVenda ? { ...linhaVenda, descricao_pagamento: descreverPagamento(linhaVenda) } : null;
  const origemTroca = db.prepare(`
    SELECT vd.vendido_em, ve.id, ve.marca_modelo, ve.placa
    FROM vendas vd JOIN veiculos ve ON ve.id = vd.veiculo_id
    WHERE vd.troca_veiculo_id = ?`).get(id) || null;
  return {
    veiculo: comCalculos(v),
    fornecedor: pessoa(v.fornecedor_id),
    proprietarioCrv: pessoa(db.prepare('SELECT proprietario_crv_id AS p FROM veiculos WHERE id = ?').get(id)?.p),
    gastos: db.prepare('SELECT * FROM gastos WHERE veiculo_id = ? ORDER BY data DESC, id DESC').all(id),
    anexos: db.prepare('SELECT id, tipo, nome_original, tipo_mime, criado_em FROM anexos WHERE veiculo_id = ? ORDER BY id').all(id),
    venda,
    comprador: venda ? pessoa(venda.comprador_id) : null,
    troca: venda?.troca_veiculo_id ? db.prepare('SELECT id, marca_modelo, placa FROM veiculos WHERE id = ?').get(venda.troca_veiculo_id) : null,
    origemTroca,
  };
}

function atualizarVeiculo(id, { veiculo, pessoa, anexos, proprietario_crv } = {}) {
  const atual = obterVeiculo(id).veiculo;
  const v = limpar(CAMPOS_VEICULO, veiculo);
  validarVeiculo({ ...atual, ...v });
  if (atual.tipo_entrada === 'troca' && (('valor_compra' in v && v.valor_compra !== atual.valor_compra) || ('tipo_entrada' in v && v.tipo_entrada !== 'troca'))) throw erro('O tipo e o valor do carro da troca vêm da venda de origem');
  if (v.tipo_entrada === 'troca' && atual.tipo_entrada !== 'troca') throw erro('Um carro só entra como troca ao registrar a venda de outro veículo');
  if ('valor_compra' in v && v.valor_compra == null) throw erro('Informe o valor do carro');
  transacao(() => {
    if (pessoa?.nome) v.fornecedor_id = salvarPessoa(pessoa, { reativar: false });
    if (proprietario_crv?.nome) v.proprietario_crv_id = salvarPessoa(proprietario_crv, { reativar: false });
    atualizar('veiculos', id, v);
    vincularAnexos(anexos, id);
  });
  return { id };
}

function adicionarGasto(veiculoId, dados) {
  obterVeiculo(veiculoId);
  const g = limpar(CAMPOS_GASTO, dados);
  if (!g.valor || g.valor <= 0) throw erro('Informe o valor do gasto');
  if (!CATEGORIAS_GASTO.includes(g.categoria)) throw erro('Escolha a categoria do gasto');
  g.data = g.data || agora().slice(0, 10);
  return { id: inserir('gastos', { ...g, veiculo_id: veiculoId }) };
}

function removerGasto(id) {
  db.prepare('DELETE FROM gastos WHERE id = ?').run(id);
  return { ok: true };
}

// anexos: CNH do comprador fica no carro vendido; CRLV da troca fica no carro da troca
function registrarVenda(id, { pessoa, venda, troca, anexos, anexosTroca } = {}) {
  const { veiculo } = obterVeiculo(id);
  if (veiculo.status !== 'estoque') throw erro('Este carro não está em estoque');
  const vd = limpar(CAMPOS_VENDA, venda);
  if (!vd.valor_venda || vd.valor_venda <= 0) throw erro('Informe o valor da venda');
  if (vd.km_saida == null) throw erro('Informe o km na entrega: é obrigatório para o contrato e para a garantia por km');
  vd.vendido_em = vd.vendido_em || agora();
  if (!troca) vd.valor_troca = null;

  if (venda?.meios_pagamento !== undefined) {
    const meios = venda.meios_pagamento;
    if (!Array.isArray(meios) || meios.some(m => typeof m !== 'string' || !Object.hasOwn(MEIOS_PAGAMENTO, m)) || new Set(meios).size !== meios.length) throw erro('Escolha formas de pagamento válidas');
    for (const [meio, [nome, campo]] of Object.entries(MEIOS_PAGAMENTO)) {
      if (!meios.includes(meio)) vd[campo] = null;
      else if (!(vd[campo] > 0)) throw erro(`Informe o valor de ${nome}`);
    }
    vd.forma_pagamento = meios.includes('financiamento') ? (meios.some(m => m !== 'financiamento') ? 'entrada_financiamento' : 'financiamento') : 'avista';
  }
  if (!FORMAS_PAGAMENTO.includes(vd.forma_pagamento)) throw erro('Escolha a forma de pagamento');
  const financia = vd.forma_pagamento !== 'avista';
  if (financia) {
    if (!vd.banco || vd.banco.toLowerCase() === 'outro') throw erro('Informe o banco do financiamento');
    if (!(vd.parcelas > 0)) throw erro('Informe a quantidade de parcelas do financiamento');
    if (!vd.valor_financiado || vd.valor_financiado <= 0) throw erro('Informe o valor financiado');
  } else {
    vd.valor_financiado = vd.banco = vd.parcelas = null;
  }
  if (vd.forma_pagamento === 'financiamento') vd.valor_pix = vd.valor_deposito = vd.valor_dinheiro = null;
  // Entrada (ou pagamento à vista) = PIX + depósito + dinheiro; o texto resume como foi pago
  const partes = [['PIX', vd.valor_pix], ['Depósito bancário', vd.valor_deposito], ['Dinheiro', vd.valor_dinheiro]].filter(([, v]) => v > 0);
  vd.valor_entrada = partes.length ? partes.reduce((s, [, v]) => s + v, 0) : null;
  vd.forma_entrada = partes.length ? partes.map(([n]) => n).join(' + ') : null;
  if (vd.forma_pagamento === 'entrada_financiamento' && !vd.valor_entrada) throw erro('Informe o valor da entrada (PIX, depósito ou dinheiro)');
  if (vd.valor_saldo > 0 && !vd.saldo_vencimento) throw erro('Informe o vencimento do saldo a receber');
  if (!vd.valor_saldo) vd.valor_saldo = vd.saldo_vencimento = null;
  const pago = (vd.valor_entrada || 0) + (vd.valor_financiado || 0) + (vd.valor_troca || 0) + (vd.valor_saldo || 0);
  if (!Number.isSafeInteger(pago)) throw erro('O total dos pagamentos ultrapassa o limite permitido');
  if (pago !== vd.valor_venda) {
    const dif = (Math.abs(vd.valor_venda - pago) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    throw erro(pago < vd.valor_venda ? `O pagamento não fecha: faltam ${dif} para o valor da venda` : `O pagamento passa ${dif} do valor da venda`);
  }

  return transacao(() => {
    const comprador_id = salvarPessoa(pessoa);
    if (troca) {
      const t = limpar(CAMPOS_VEICULO, troca);
      validarVeiculo(t);
      if (!vd.valor_troca || vd.valor_troca <= 0) throw erro('Informe o valor do carro da troca');
      vd.troca_veiculo_id = inserir('veiculos', {
        ...t,
        tipo_entrada: 'troca',
        status: 'estoque',
        fornecedor_id: comprador_id,
        entrada_em: vd.vendido_em,
        valor_compra: vd.valor_troca,
      });
    }
    inserir('vendas', { ...vd, veiculo_id: id, comprador_id });
    atualizar('veiculos', id, { status: 'vendido' });
    if (vd.troca_veiculo_id) vincularAnexos(anexosTroca, vd.troca_veiculo_id);
    vincularAnexos(anexos, id);
    return { id, troca_veiculo_id: vd.troca_veiculo_id || null };
  });
}

// Completa o km de uma venda já registrada (vendas antigas, de antes do km ser obrigatório)
function atualizarKmVenda(id, dados) {
  const { km_saida } = limpar(['km_saida'], dados);
  if (km_saida == null) throw erro('Informe o km na entrega');
  const r = db.prepare('UPDATE vendas SET km_saida = ? WHERE veiculo_id = ?').run(km_saida, id);
  if (!r.changes) throw erro('Este carro não tem venda registrada', 404);
  return { id };
}

function desfazerVenda(id) {
  const venda = db.prepare('SELECT * FROM vendas WHERE veiculo_id = ?').get(id);
  if (!venda) throw erro('Este carro não tem venda registrada');
  const arquivosTroca = venda.troca_veiculo_id ? db.prepare('SELECT arquivo FROM anexos WHERE veiculo_id = ?').all(venda.troca_veiculo_id) : [];
  transacao(() => {
    if (venda.troca_veiculo_id) {
      const t = db.prepare('SELECT status FROM veiculos WHERE id = ?').get(venda.troca_veiculo_id);
      if (t && t.status !== 'estoque') throw erro('O carro que entrou na troca já foi vendido. Desfaça aquela venda primeiro.');
    }
    db.prepare('DELETE FROM vendas WHERE id = ?').run(venda.id);
    const notaTroca = venda.troca_veiculo_id && notaFiscalDoCarro(venda.troca_veiculo_id);
    if (notaTroca) throw erro(`O carro que entrou na troca tem ${notaTroca}. Não dá para desfazer a venda apagando ele: fale com o contador.`, 409);
    if (venda.troca_veiculo_id) db.prepare('DELETE FROM veiculos WHERE id = ?').run(venda.troca_veiculo_id);
    atualizar('veiculos', id, { status: 'estoque' });
  });
  for (const anexo of arquivosTroca) fs.rmSync(path.join(PASTA_ANEXOS, anexo.arquivo), { force: true });
  return { id };
}

// Nota fiscal autorizada (ou com envio sem resposta) fica guardada por lei: o carro dela não pode ser apagado
function notaFiscalDoCarro(id) {
  const nfe = db.prepare("SELECT numero FROM nfe_notas WHERE veiculo_id = ? AND (xml_autorizado IS NOT NULL OR protocolo IS NOT NULL)").get(id);
  if (nfe) return `a NF-e nº ${nfe.numero}`;
  const envio = db.prepare("SELECT numero FROM nfe_envios WHERE veiculo_id = ? AND ambiente = 'producao' AND situacao IN ('autorizada', 'incerta', 'enviando')").get(id);
  if (envio) return `a NF-e nº ${envio.numero}`;
  const nfse = db.prepare("SELECT numero_nfse FROM nfse_notas WHERE veiculo_id = ? AND ambiente = 'producao' AND status IN ('emitida', 'incerta', 'enviando')").get(id);
  if (nfse) return `a NFS-e nº ${nfse.numero_nfse || '(sem número ainda)'}`;
  return null;
}

// Consignado que voltou para o dono: sai do estoque (e volta, se marcado por engano)
function marcarDevolvido(id, devolvido = true) {
  const { veiculo } = obterVeiculo(id);
  if (!TIPOS_CONSIGNACAO_DEVOLVE.includes(veiculo.tipo_entrada)) throw erro('Só carro em consignação volta para o dono. Carro comprado sai do estoque pela venda.');
  if (devolvido && veiculo.status !== 'estoque') throw erro('Este carro não está em estoque');
  if (!devolvido && veiculo.status !== 'devolvido') throw erro('Este carro não está marcado como devolvido');
  atualizar('veiculos', id, { status: devolvido ? 'devolvido' : 'estoque' });
  return { id, status: devolvido ? 'devolvido' : 'estoque' };
}
const TIPOS_CONSIGNACAO_DEVOLVE = ['consignacao', 'compra_sem_transferir', 'troca'];

// Rascunho do contrato de repasse (carro ainda em estoque): comprador, preço, desconto, km, quem paga a transferência e pagamento
const CAMPOS_COMPRADOR_REPASSE = ['nome', 'cpf', 'rg', 'telefone', 'email', 'cep', 'endereco', 'numero', 'bairro', 'cidade', 'uf'];
function obterRascunhoRepasse(id) {
  const l = db.prepare('SELECT rascunho_repasse FROM veiculos WHERE id = ?').get(Number(id));
  if (!l) throw erro('Carro não encontrado', 404);
  try { return JSON.parse(l.rascunho_repasse || 'null'); } catch { return null; }
}
function salvarRascunhoRepasse(id, dados = {}) {
  obterVeiculo(id);
  const texto = (v, max) => String(v ?? '').trim().slice(0, max);
  const centavos = v => (v == null || v === '' ? null : Number.isSafeInteger(Number(v)) && Number(v) >= 0 ? Number(v) : (() => { throw erro('Valor inválido no repasse'); })());
  const c = dados.comprador || {};
  const comprador = Object.fromEntries(CAMPOS_COMPRADOR_REPASSE.map(k => [k, texto(c[k], k === 'email' ? 120 : 160) || null]));
  if (comprador.cpf) comprador.cpf = comprador.cpf.replace(/\D/g, '');
  if (comprador.cep) comprador.cep = comprador.cep.replace(/\D/g, '');
  if (comprador.uf) comprador.uf = comprador.uf.toUpperCase().slice(0, 2);
  const r = {
    comprador, preco: centavos(dados.preco), desconto: centavos(dados.desconto), km: centavos(dados.km),
    despesas: ['comprador', 'vendedor'].includes(dados.despesas) ? dados.despesas : null,
    pagamento: texto(dados.pagamento, 300) || null, data: texto(dados.data, 16) || null,
  };
  if (r.preco != null && r.desconto != null && r.desconto > r.preco) throw erro('O desconto não pode ser maior que o preço');
  db.prepare('UPDATE veiculos SET rascunho_repasse = ? WHERE id = ?').run(JSON.stringify(r), Number(id));
  return r;
}

// Apaga o carro com gastos e anexos (para cadastros de teste ou feitos por engano)
function excluirVeiculo(id) {
  const { veiculo, origemTroca } = obterVeiculo(id);
  const nota = notaFiscalDoCarro(id);
  if (nota) throw erro(`Este carro tem ${nota}. Carro com nota fiscal não pode ser excluído: a nota e o XML precisam ficar guardados.`, 409);
  if (veiculo.status === 'vendido') throw erro('Este carro está vendido. Desfaça a venda antes de excluir.');
  if (origemTroca) throw erro(`Este carro entrou na troca do ${origemTroca.marca_modelo}. Desfaça aquela venda para tirá-lo do estoque.`);
  const arquivos = db.prepare('SELECT arquivo FROM anexos WHERE veiculo_id = ?').all(id);
  db.prepare('DELETE FROM veiculos WHERE id = ?').run(id);
  for (const a of arquivos) fs.rmSync(path.join(PASTA_ANEXOS, a.arquivo), { force: true });
  return { ok: true };
}

// Cadastro rápido do estoque que já existe: só o carro e o valor, sem vendedor nem contrato
function criarEstoqueRapido(lista = []) {
  if (!Array.isArray(lista)) throw erro('Envie uma lista de carros');
  const carros = lista.map(item => limpar(CAMPOS_VEICULO, item)).filter(v => v.marca_modelo || v.placa);
  if (!carros.length) throw erro('Preencha pelo menos um carro');
  carros.forEach((v, i) => {
    if (!v.marca_modelo) throw erro(`Linha ${i + 1}: informe a marca/modelo`);
    if (v.valor_compra == null) throw erro(`Linha ${i + 1}: informe o valor pago`);
  });
  return transacao(() => ({
    ids: carros.map(v => inserir('veiculos', {
      ...v,
      tipo_entrada: v.tipo_entrada && v.tipo_entrada !== 'troca' ? v.tipo_entrada : 'compra',
      entrada_em: v.entrada_em || agora(),
      status: 'estoque',
    })),
  }));
}

function resumo() {
  const todos = listarVeiculos();
  const mes = agora().slice(0, 7);
  const soma = (lista, campo) => lista.reduce((s, v) => s + (v[campo] || 0), 0);
  const estoque = todos.filter(v => v.status === 'estoque');
  const vendidos = todos.filter(v => v.status === 'vendido').sort((a, b) => b.vendido_em.localeCompare(a.vendido_em));
  const vendidosMes = vendidos.filter(v => v.vendido_em.startsWith(mes));
  const [a, m] = mes.split('-').map(Number);
  const mesAnterior = m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, '0')}`;
  const vendidosAnterior = vendidos.filter(v => v.vendido_em.startsWith(mesAnterior));
  // Nota de venda emitida: NF-e de venda autorizada (arquivo do Emissor ou envio direto em produção)
  const temNotaVenda = id => !!(
    db.prepare("SELECT 1 FROM nfe_notas WHERE veiculo_id = ? AND tipo = 'venda' AND (xml_autorizado IS NOT NULL OR protocolo IS NOT NULL)").get(id) ||
    db.prepare("SELECT 1 FROM nfe_envios WHERE veiculo_id = ? AND tipo = 'venda' AND ambiente = 'producao' AND situacao IN ('autorizada', 'incerta', 'enviando')").get(id));
  const comNota = new Map(vendidos.map(v => [v.id, temNotaVenda(v.id)]));
  const semFicha = estoque.filter(v => !v.ficha_nfe);
  const semNotaEntrada = estoque.filter(v => !notaFiscalDoCarro(v.id));
  const notasRecentes = db.prepare('SELECT numero, tipo, criado_em FROM nfe_notas ORDER BY criado_em DESC, id DESC LIMIT 4').all();
  return {
    mes,
    estoque: {
      qtd: estoque.length, investido: soma(estoque, 'custo_total'),
      consignados: estoque.filter(v => ['consignacao', 'compra_sem_transferir'].includes(v.tipo_entrada)).length,
      diasMedio: estoque.length ? Math.round(estoque.reduce((s, v) => s + (v.dias_estoque || 0), 0) / estoque.length) : 0,
    },
    vendasMes: { qtd: vendidosMes.length, faturamento: soma(vendidosMes, 'valor_venda'), lucro: soma(vendidosMes, 'lucro') },
    vendasMesAnterior: { qtd: vendidosAnterior.length, faturamento: soma(vendidosAnterior, 'valor_venda'), lucro: soma(vendidosAnterior, 'lucro') },
    parados: estoque.filter(v => v.dias_estoque >= 60).sort((a, b) => b.dias_estoque - a.dias_estoque),
    ultimasVendas: vendidos.slice(0, 5).map(v => ({ ...v, nota_emitida: comNota.get(v.id) })),
    atencao: {
      // só as vendas dos últimos 60 dias: as antigas foram emitidas fora do sistema e não devem poluir o aviso
      vendasSemNota: vendidos.filter(v => !comNota.get(v.id) && v.vendido_em >= new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10)).map(v => ({ id: v.id, marca_modelo: v.marca_modelo, placa: v.placa, valor_venda: v.valor_venda })),
      semFicha: semFicha.length,
      semNotaEntrada: semNotaEntrada.map(v => ({ id: v.id, marca_modelo: v.marca_modelo, placa: v.placa })),
    },
    notasRecentes,
  };
}

const CONFIG_PADRAO = {
  razao_social: 'CORRÊA VEÍCULOS LTDA',
  cnpj: '07.793.106/0001-39',
  endereco: 'Avenida Papa João Paulo II, nº 3143 - Jd. Ouro Verde',
  cidade: 'Barra Bonita/SP',
  cep: '17342-450',
  telefone: '(14) 3641-8510',
  whatsapp: '(14) 99887-0734',
  representante: '',
  representante_cpf: '',
  foro: 'Barra Bonita/SP',
  garantia_dias: '90',
  garantia_km: '3000',
  // Última nota emitida no Sebrae (série 1); o sistema sugere a seguinte
  nfe_ultimo_numero: '1079',
};

function obterConfig() {
  const salvos = Object.fromEntries(db.prepare('SELECT chave, valor FROM config').all().map(r => [r.chave, r.valor]));
  return { ...CONFIG_PADRAO, ...salvos };
}

function salvarConfig(dados = {}) {
  const nomes = { garantia_dias: 'dias de garantia', garantia_km: 'km de garantia', nfe_ultimo_numero: 'última nota emitida' };
  for (const chave of Object.keys(nomes)) {
    if (chave in dados) {
      const n = Number(dados[chave]);
      if (!['string', 'number'].includes(typeof dados[chave]) || !Number.isSafeInteger(n) || n <= 0) throw erro(`Informe um número inteiro maior que zero em ${nomes[chave]}`);
    }
  }
  return transacao(() => {
    const sql = db.prepare('INSERT INTO config (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor');
    for (const chave of Object.keys(CONFIG_PADRAO)) {
      if (chave in dados) sql.run(chave, String(dados[chave] ?? '').trim());
    }
    return obterConfig();
  });
}

function listarPessoas({ busca, cpf, arquivadas = false } = {}) {
  if (cpf) return db.prepare('SELECT * FROM pessoas WHERE cpf = ?').get(cpf.replace(/\D/g, '')) || null;
  const texto = (busca || '').trim();
  const termo = '%' + texto + '%';
  const digitos = texto.replace(/\D/g, '');
  const documento = /^[\d.\-/\s]+$/.test(texto) && digitos ? '%' + digitos + '%' : termo;
  return db.prepare('SELECT p.*, ' +
    '(SELECT count(*) FROM veiculos v WHERE v.fornecedor_id = p.id) + ' +
    '(SELECT count(*) FROM vendas vd WHERE vd.comprador_id = p.id) AS total_vinculos ' +
    'FROM pessoas p WHERE (CASE WHEN ? THEN p.arquivado_em IS NOT NULL ELSE p.arquivado_em IS NULL END) ' +
    'AND (p.nome LIKE ? OR p.cpf LIKE ?) ORDER BY p.nome, p.id LIMIT 200').all(arquivadas ? 1 : 0, termo, documento);
}

function obterPessoa(id) {
  const pessoa = db.prepare('SELECT * FROM pessoas WHERE id = ?').get(id);
  if (!pessoa) throw erro('Pessoa não encontrada', 404);
  const vinculos = db.prepare("SELECT v.id, v.marca_modelo, v.placa, v.status, 'Fornecedor / dono anterior' AS papel " +
    'FROM veiculos v WHERE v.fornecedor_id = ? UNION ALL ' +
    "SELECT v.id, v.marca_modelo, v.placa, v.status, 'Comprador' AS papel " +
    'FROM vendas vd JOIN veiculos v ON v.id = vd.veiculo_id WHERE vd.comprador_id = ? ORDER BY id DESC').all(id, id);
  return { pessoa, vinculos };
}

function cpfPessoaConfere(cpf) {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1+$/.test(cpf)) return false;
  for (const tamanho of [9, 10]) {
    let soma = 0;
    for (let i = 0; i < tamanho; i++) soma += Number(cpf[i]) * (tamanho + 1 - i);
    if (((soma * 10) % 11) % 10 !== Number(cpf[tamanho])) return false;
  }
  return true;
}

function atualizarPessoa(id, dados = {}) {
  const atual = obterPessoa(id).pessoa;
  for (const campo of ['cpf', 'cep']) {
    if (dados?.[campo] != null && /[^\d.\-/\s]/.test(String(dados[campo]))) throw erro(campo === 'cpf' ? 'Confira o CPF ou CNPJ informado' : 'Confira o CEP informado');
  }
  const p = limpar(CAMPOS_PESSOA, dados);
  if ('nome' in p && !p.nome) throw erro('Informe o nome da pessoa');
  if ('cpf' in p && p.cpf !== atual.cpf && p.cpf) {
    if (/[^\d.\-/\s]/.test(String(dados.cpf)) || ![11, 14].includes(p.cpf.length)) throw erro('Confira o CPF ou CNPJ informado');
    if (p.cpf.length === 11 && !cpfPessoaConfere(p.cpf)) throw erro('O CPF informado não confere. Confira os números');
  }
  if ('cpf' in p && p.cpf) {
    const outro = db.prepare('SELECT id FROM pessoas WHERE cpf = ? AND id <> ?').get(p.cpf, id);
    if (outro) throw erro('Este CPF ou CNPJ já está em outro cadastro, inclusive na lista de arquivados', 409);
  }
  if (p.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) throw erro('Confira o e-mail informado');
  if (p.cep && p.cep.length !== 8) throw erro('O CEP deve ter 8 números');
  if (p.uf && !/^[A-Z]{2}$/.test(p.uf)) throw erro('Informe a UF com duas letras');
  atualizar('pessoas', id, p);
  return { id: Number(id) };
}

function excluirPessoa(id) {
  return transacao(() => {
    const atual = obterPessoa(id);
    if (atual.vinculos.length) {
      db.prepare('UPDATE pessoas SET arquivado_em = ? WHERE id = ?').run(atual.pessoa.arquivado_em || agora(), id);
      return { id: Number(id), acao: 'arquivado' };
    }
    db.prepare('DELETE FROM pessoas WHERE id = ?').run(id);
    return { id: Number(id), acao: 'excluido' };
  });
}

function restaurarPessoa(id) {
  obterPessoa(id);
  db.prepare('UPDATE pessoas SET arquivado_em = NULL WHERE id = ?').run(id);
  return { id: Number(id) };
}

module.exports = {
  conexao: db, CATEGORIAS_GASTO, erro,
  criarAnexo, definirTipoAnexo, obterAnexo, guardarFichaAnexo, crlvsDoCarro,
  criarCompra, listarVeiculos, obterVeiculo, atualizarVeiculo,
  adicionarGasto, removerGasto, registrarVenda, atualizarKmVenda, desfazerVenda, excluirVeiculo, marcarDevolvido, obterRascunhoRepasse, salvarRascunhoRepasse, criarEstoqueRapido,
  resumo, listarPessoas, obterPessoa, atualizarPessoa, excluirPessoa, restaurarPessoa, obterConfig, salvarConfig, descreverPagamento,
};
