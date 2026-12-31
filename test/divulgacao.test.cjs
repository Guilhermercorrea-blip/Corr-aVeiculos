'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dados = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'correa-divulgacao-test-'));
process.env.PASTA_DADOS = dados;
process.env.ENDERECO_PUBLICO = 'https://www.exemplo-loja.test';
const sql = require('../db').conexao, p = require('../publicacoes'), d = require('../divulgacao');
process.on('exit', () => { try { sql.close(); } catch {} fs.rmSync(dados, { recursive: true, force: true }); });
const status = s => e => e.status === s;
const novo = extra => p.criar({ fabricante: 'Fiat', modelo: 'Uno', descricao: 'Carro $& inteiro.', preco: 2399900, situacao: 'publicado', ...extra });

test('grupos: aceita link do navegador e do aplicativo, sem repetir nem aceitar outro site', () => {
  assert.equal(d.criarGrupo({ nome: ' Carros ', link: 'https://m.facebook.com/groups/123/?ref=share' })[0].link, 'https://www.facebook.com/groups/123/');
  assert.equal(d.criarGrupo({ nome: 'Rolo', link: 'https://www.facebook.com/share/g/AbC12/' }).length, 2);
  assert.throws(() => d.criarGrupo({ nome: 'De novo', link: 'https://www.facebook.com/groups/123' }), status(409));
  for (const link of ['', 'javascript:alert(1)', 'http://www.facebook.com/groups/1', 'https://facebook.com.golpe.test/groups/1', 'https://golpefacebook.com/groups/1', 'https://www.facebook.com/marketplace/', 'https://www.facebook.com/groups/']) assert.throws(() => d.criarGrupo({ nome: 'x', link }), status(400), link);
  assert.throws(() => d.criarGrupo({ nome: '', link: 'https://www.facebook.com/groups/9' }), status(400));
  assert.throws(() => d.removerGrupo(999), status(404));
});
test('textos: o do grupo leva valor e link do carro; o do Marketplace não repete o valor', () => {
  const a = novo(), t = d.textos(a.id);
  assert.match(t.grupo, /^Fiat Uno\n\nCarro \$& inteiro\.\n\n💰 Valor: R\$ 23\.999,00/);
  assert.ok(t.grupo.includes(`https://www.exemplo-loja.test/carro/${a.id}`) && !t.grupo.includes('todos os nossos carros'));
  assert.ok(t.marketplace.startsWith('Carro $& inteiro.') && t.marketplace.includes('WhatsApp') && !t.marketplace.includes('💰'));
  assert.throws(() => d.textos(novo({ situacao: 'rascunho' }).id), status(404));
});
test('marcar, desmarcar e lembrar depois de vendido, mesmo se o grupo saiu da lista', () => {
  const a = novo(), g = d.resumo().grupos[0];
  d.marcar(a.id, { destino: 'marketplace', feito: true }); d.marcar(a.id, { destino: 'marketplace', feito: true });
  assert.equal(d.marcar(a.id, { destino: 'grupo:' + g.id, feito: true }).length, 2);
  assert.throws(() => d.marcar(a.id, { destino: 'grupo:999', feito: true }), status(404));
  assert.throws(() => d.marcar(a.id, { destino: 'outro', feito: true }), status(404));
  assert.throws(() => d.marcar(a.id, { destino: 'marketplace' }), status(400));
  assert.throws(() => d.marcar(novo({ situacao: 'rascunho' }).id, { destino: 'marketplace', feito: true }), status(400));
  d.removerGrupo(g.id);
  p.salvar(a.id, { revisao: a.revisao, situacao: 'vendido' });
  assert.deepEqual(d.resumo().feitos[a.id].map(x => x.nome).sort(), ['Carros', 'Marketplace']);
  assert.throws(() => d.marcar(a.id, { destino: 'marketplace', feito: true }), status(400));
  assert.equal(d.marcar(a.id, { destino: 'grupo:' + g.id, feito: false }).length, 1);
});
test('excluir o anúncio apaga o registro da divulgação', () => {
  const a = novo(); d.marcar(a.id, { destino: 'marketplace', feito: true });
  p.excluir(a.id, a.revisao);
  assert.equal(d.resumo().feitos[a.id], undefined);
});
