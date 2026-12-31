'use strict';
// Leva os dados do kit (aba da loja) até a aba do Marketplace que esta extensão abriu. Tudo fica só neste computador
// e é apagado assim que a aba do Facebook recebe.
const LOJAS = ['https://www.correaveiculosbb.com.br', 'http://localhost:4322'];
const FORMULARIO = 'https://www.facebook.com/marketplace/create/vehicle';
const VALIDADE = 10 * 60000, MAX_FOTOS = 20;
const guarda = chrome.storage.local;

async function apagar(id) {
  const tudo = await guarda.get(null);
  await guarda.remove(Object.keys(tudo).filter(k => !id || k === 'carro:' + id || k.startsWith(`foto:${id}:`) || tudo[k] === id));
}
const daLoja = {
  async comecar({ dados }) {
    await apagar(); // sobra de um envio anterior que não terminou
    const id = crypto.randomUUID();
    await guarda.set({ ['carro:' + id]: { dados, fotos: 0, criado: Date.now() } });
    return { id };
  },
  async foto({ id, foto }) {
    const chave = 'carro:' + id, carro = (await guarda.get(chave))[chave];
    if (!carro) throw new Error('O envio foi interrompido. Tente de novo.');
    if (carro.fotos >= MAX_FOTOS) return {};
    if (!/^data:image\/(jpeg|png|webp);base64,/.test(foto?.url)) throw new Error('Uma das fotos não pôde ser lida.');
    await guarda.set({ [`foto:${id}:${carro.fotos}`]: { nome: String(foto.nome), url: foto.url }, [chave]: { ...carro, fotos: carro.fotos + 1 } });
    return {};
  },
  async abrir({ id }) {
    const aba = await chrome.tabs.create({ url: 'about:blank' });
    await guarda.set({ ['aba:' + aba.id]: id });
    await chrome.tabs.update(aba.id, { url: FORMULARIO });
    return {};
  },
};
const doFacebook = {
  // Só a aba aberta pela extensão recebe o carro: abrir o Marketplace na mão não preenche nada
  async pegar(_, aba) {
    const id = (await guarda.get('aba:' + aba))['aba:' + aba]; if (!id) return null;
    const carro = (await guarda.get('carro:' + id))['carro:' + id];
    if (!carro || Date.now() - carro.criado > VALIDADE) { await apagar(id); return null; }
    return { dados: carro.dados, fotos: carro.fotos };
  },
  async pegarFoto({ n }, aba) {
    const id = (await guarda.get('aba:' + aba))['aba:' + aba], k = `foto:${id}:${Number(n)}`;
    return (await guarda.get(k))[k] || null;
  },
  async recebido(_, aba) { const id = (await guarda.get('aba:' + aba))['aba:' + aba]; if (id) await apagar(id); return {}; },
};
chrome.runtime.onMessage.addListener((m, de, responder) => {
  const origem = de.url ? new URL(de.url).origin : '';
  const acoes = LOJAS.includes(origem) ? daLoja : origem === 'https://www.facebook.com' ? doFacebook : {};
  if (!Object.hasOwn(acoes, m?.acao) || !de.tab) return false;
  acoes[m.acao](m, de.tab.id).then(r => responder({ ok: r }), e => responder({ erro: e.message }));
  return true;
});
