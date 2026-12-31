'use strict';
// Na tela de Anúncios: avisa que a extensão está instalada e recebe o carro quando a pessoa clica em Preencher no Marketplace.
document.documentElement.dataset.extensaoMarketplace = chrome.runtime.getManifest().version;
async function pedir(m) {
  const r = await chrome.runtime.sendMessage(m);
  if (!r || r.erro) throw new Error(r?.erro || 'A extensão não respondeu.');
  return r.ok;
}
const lerFoto = f => new Promise((ok, falha) => { const l = new FileReader(); l.onload = () => ok({ nome: f.name, url: l.result }); l.onerror = () => falha(new Error('Uma das fotos não pôde ser lida.')); l.readAsDataURL(f); });
addEventListener('message', async e => {
  if (e.source !== window || e.origin !== location.origin || e.data?.tipo !== 'correa-kit-preencher') return;
  const responder = erro => postMessage({ tipo: 'correa-kit-resposta', pedido: e.data.pedido, erro }, location.origin);
  try {
    const { id } = await pedir({ acao: 'comecar', dados: e.data.dados });
    for (const f of e.data.fotos) await pedir({ acao: 'foto', id, foto: await lerFoto(f) });
    await pedir({ acao: 'abrir', id });
    responder(null);
  } catch (falha) {
    responder(/context invalidated|undefined/i.test(falha.message) ? 'A extensão foi atualizada. Recarregue esta página (F5) e tente de novo.' : falha.message);
  }
});
