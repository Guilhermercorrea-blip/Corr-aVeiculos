'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
process.env.PASTA_DADOS = fs.mkdtempSync(path.join(os.tmpdir(), 'correa-ficha-crlv-test-'));
const db = require('../db');
const nfe = require('../nfe');

const dono = { nome: 'Fulana de Teste', cpf: '11144477735', endereco: 'Rua das Flores', numero: '10', bairro: 'Centro', cidade: 'Barra Bonita', uf: 'SP', cep: '17340000' };
const carro = { marca_modelo: 'HONDA/CITY LX FLEX', ano_fab: 2013, ano_mod: 2013, cor: 'Prata', placa: 'FGF4481', renavam: '00528445405', chassi: '93HGM2520DZ126373', tipo_entrada: 'consignacao', valor_compra: 5100000, combustivel: 'Flex' };

test('motor, potência, cilindradas, peso e lotação lidos do CRLV já vêm na tela da nota', () => {
  const anexo = db.criarAnexo({ conteudo: Buffer.from('%PDF-1.4'), tipoMime: 'application/pdf', nomeOriginal: 'CITY.pdf' });
  db.definirTipoAnexo(anexo, 'crlv');
  db.guardarFichaAnexo(anexo, { motor: 'L15A8-3226385', potencia: '115', cilindrada: '1496', peso: '1,54', lotacao: '5' });
  const { id } = db.criarCompra({ pessoa: dono, veiculo: carro, anexos: [anexo] });
  const s = nfe.sugestao(id, 'entrada_consignacao');
  assert.equal(s.ficha.motor, 'L15A8-3226385');
  assert.equal(s.ficha.potencia, '115');
  assert.equal(s.ficha.cilindrada, '1496');
  assert.equal(s.ficha.peso, '1,54');
  assert.equal(s.ficha.lotacao, '5');
  assert.equal(s.ficha.eixos, '2');
  assert.equal(s.fichaLidaDoCrlv, true);
});

test('o que já foi salvo numa nota vale mais que o lido do CRLV', async () => {
  const anexo = db.criarAnexo({ conteudo: Buffer.from('%PDF-1.4'), tipoMime: 'application/pdf', nomeOriginal: 'crlv.pdf' });
  db.definirTipoAnexo(anexo, 'crlv');
  db.guardarFichaAnexo(anexo, { motor: 'LIDO123', potencia: '115', cilindrada: '1496', peso: '1,54', lotacao: '5' });
  const { id } = db.criarCompra({ pessoa: { ...dono, cpf: '39053344705' }, veiculo: { ...carro, placa: 'FGF4482', chassi: '93HGM2520DZ126374' }, anexos: [anexo] });
  await nfe.gerarNota(id, 'entrada_consignacao', { ficha: { ...nfe.sugestao(id, 'entrada_consignacao').ficha, motor: 'CORRIGIDO99' }, numero: 1400, ncm: '87032100', valor: 5100000, data: '2026-12-04T16:00' });
  const s = nfe.sugestao(id, 'devolucao_consignacao');
  assert.equal(s.ficha.motor, 'CORRIGIDO99');
  assert.equal(s.fichaLidaDoCrlv, false);
});

test('sem CRLV lido, continua o palpite de antes', () => {
  const { id } = db.criarCompra({ pessoa: { ...dono, cpf: '52998224725' }, veiculo: { ...carro, placa: 'FGF4483', chassi: '93HGM2520DZ126375', marca_modelo: 'VW/GOL 1.0' } });
  const s = nfe.sugestao(id, 'entrada_consignacao');
  assert.equal(s.ficha.motor, '');
  assert.equal(s.ficha.cilindrada, '999');
  assert.equal(s.fichaLidaDoCrlv, false);
});
