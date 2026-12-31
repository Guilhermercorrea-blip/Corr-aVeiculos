'use strict';
// Preenche o formulário de veículo do Marketplace. NUNCA clica em Avançar, Publicar ou Salvar rascunho: isso é com a pessoa.
(async () => {
  const pedir = async m => { const r = await chrome.runtime.sendMessage(m); if (!r || r.erro) throw new Error(r?.erro || 'A extensão não respondeu.'); return r.ok; };
  const carro = await pedir({ acao: 'pegar' }).catch(() => null);
  if (!carro) return;
  const d = carro.dados, fotos = [];
  const espera = ms => new Promise(r => setTimeout(r, ms));
  const normal = t => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const digitos = t => String(t ?? '').replace(/\D/g, '');
  async function ate(teste, ms = 6000) { const fim = Date.now() + ms; for (;;) { const r = teste(); if (r) return r; if (Date.now() > fim) return null; await espera(120); } }

  // ---------- achar os campos pelo nome que aparece na tela ----------
  const nome = l => normal(l.innerText.split('\n')[0]);
  const rotulo = (n, combo) => [...document.querySelectorAll('label')].find(l => (l.getAttribute('role') === 'combobox') === combo && nome(l) === normal(n));
  const valorCombo = n => normal(rotulo(n, true)?.innerText.split('\n').slice(1).join(' '));
  async function escolher(campo, aceitos) {
    const c = await ate(() => rotulo(campo, true), 4000); if (!c) return false;
    const quer = aceitos.map(normal);
    if (quer.includes(valorCombo(campo))) return true;
    c.scrollIntoView({ block: 'center' });
    if (c.getAttribute('aria-expanded') !== 'true') c.click();
    const opcoes = await ate(() => { const l = document.getElementById(c.getAttribute('aria-controls')); const o = l ? [...l.querySelectorAll('[role=option]')] : []; return o.length ? o : null; }, 4000);
    const alvo = opcoes && quer.map(q => opcoes.find(o => normal(o.innerText) === q)).find(Boolean);
    if (!alvo) { c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true })); return false; }
    alvo.click();
    return Boolean(await ate(() => quer.includes(valorCombo(campo)), 3000));
  }
  async function escrever(campo, valor, confere = normal) {
    const c = await ate(() => rotulo(campo, false)?.querySelector('input:not([type=checkbox]):not([type=file]), textarea'), 4000); if (!c) return false;
    c.scrollIntoView({ block: 'center' }); c.focus();
    const tipo = c.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(tipo.prototype, 'value').set.call(c, valor);
    c.dispatchEvent(new Event('input', { bubbles: true })); c.dispatchEvent(new Event('change', { bubbles: true })); c.blur();
    await espera(350);
    const agora = rotulo(campo, false)?.querySelector('input:not([type=checkbox]):not([type=file]), textarea');
    return Boolean(agora) && confere(agora.value) === confere(valor);
  }
  const contagem = () => { const m = document.body.innerText.match(/Fotos\s*·\s*(\d+)\s*\/\s*\d+/); return m ? Number(m[1]) : null; };
  async function enviarFotos() {
    if (contagem() >= fotos.length) return true;
    if (contagem()) return false; // entrou só uma parte: reenviar tudo repetiria fotos
    const c = await ate(() => [...document.querySelectorAll('input[type=file][multiple]')].find(i => i.accept.includes('image')), 4000); if (!c) return false;
    const t = new DataTransfer(); fotos.forEach(f => t.items.add(f)); c.files = t.files;
    c.dispatchEvent(new Event('change', { bubbles: true }));
    return Boolean(await ate(() => contagem() >= fotos.length, 60000));
  }

  // ---------- nomes do site -> nomes do Facebook ----------
  const FABRICANTE = { 'caoa chery': ['Chery'], vw: ['Volkswagen'], gm: ['Chevrolet'] };
  const COR = { prata: 'Prateado', preta: 'Preto', branca: 'Branco', vermelha: 'Vermelho', amarela: 'Amarelo', dourada: 'Dourado', roxa: 'Roxo', grafite: 'Carvão', vinho: 'Bordô' };
  const CAMBIO = { manual: 'Transmissão manual', automatico: 'Transmissão automática', automatizado: 'Transmissão automática', cvt: 'Transmissão automática' };
  const passos = [
    ['Tipo de veículo', d.tipo, () => escolher('Tipo de veículo', [d.tipo])],
    ['Fotos', carro.fotos, enviarFotos],
    ['Ano', d.ano, () => escolher('Ano', [String(d.ano)])],
    ['Fabricante', d.fabricante, async () => await escolher('Fabricante', FABRICANTE[normal(d.fabricante)] || [d.fabricante]) || (rotulo('Fabricante', false) ? escrever('Fabricante', d.fabricante) : false)],
    ['Modelo', d.modelo, async () => { await espera(500); return rotulo('Modelo', true) ? escolher('Modelo', [d.modelo]) : escrever('Modelo', d.modelo); }],
    ['Quilometragem', d.km, () => escrever('Quilometragem', String(d.km), digitos)],
    ['Preço', d.preco, () => escrever('Preço', String(d.preco), digitos)],
    ['Cor externa', d.cor, () => escolher('Cor externa', [COR[normal(d.cor)] || d.cor, 'Outra'])],
    ['Combustível', d.combustivel, () => escolher('Tipo de combustível', [d.combustivel, 'Outro'])],
    ['Câmbio', d.cambio, () => CAMBIO[normal(d.cambio)] ? escolher('Câmbio', [CAMBIO[normal(d.cambio)]]) : false],
    ['Descrição', d.descricao, () => escrever('Descrição', d.descricao, t => normal(t).replace(/\s+/g, ' '))],
  ].map(([titulo, valor, fazer]) => ({ titulo, tem: valor !== null && valor !== undefined && valor !== '' && valor !== 0 || titulo === 'Quilometragem' && valor === 0, fazer, estado: 'espera' }));

  // ---------- painel ----------
  const caixa = document.createElement('div'); caixa.id = 'correa-preencher';
  caixa.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483000';
  const raiz = caixa.attachShadow({ mode: 'open' });
  raiz.innerHTML = `<style>
    section{width:300px;max-height:80vh;overflow:auto;background:#fff;color:#1c1f24;border-radius:12px;box-shadow:0 8px 40px #0005;font:14px system-ui,"Segoe UI",sans-serif;padding:16px}
    h2{font-size:16px;margin:0 0 4px;color:#1f3a5f}p{margin:0 0 10px;line-height:1.45}ul{list-style:none;margin:0 0 10px;padding:0}li{padding:3px 0}
    .ok{color:#1d7a46}.falta{color:#b42318;font-weight:600}.espera{color:#5f6670}.aviso{background:#fff6dd;border-radius:8px;padding:9px}
    button{font:600 14px system-ui;padding:9px 13px;border-radius:8px;border:1px solid #1f3a5f;background:#fff;color:#1f3a5f;cursor:pointer;margin-right:6px}button:disabled{opacity:.5}
  </style><section role="status"><h2></h2><p id="msg"></p><ul></ul><p class="aviso" id="aviso" hidden></p><button id="de-novo" hidden>Tentar o que faltou</button><button id="fechar">Fechar</button></section>`;
  const $ = s => raiz.querySelector(s);
  $('h2').textContent = d.titulo;
  function painel(msg) {
    $('#msg').textContent = msg;
    $('ul').replaceChildren(...passos.map(p => { const li = document.createElement('li'); li.className = p.estado; li.textContent = { ok: '✓ ', falta: '✗ ', espera: '… ' }[p.estado] + p.titulo + (p.estado === 'falta' ? (p.titulo === 'Fotos' && contagem() ? `: entraram ${contagem()} de ${fotos.length}, complete à mão` : p.tem ? ': preencha à mão' : ': não está no anúncio') : ''); return li; }));
  }
  let parar = false;
  $('#fechar').onclick = () => { parar = true; caixa.remove(); };
  $('#de-novo').onclick = () => preencher();
  document.body.append(caixa);

  async function preencher() {
    $('#de-novo').hidden = true; $('#aviso').hidden = true;
    for (const p of passos.filter(x => x.estado !== 'ok')) {
      if (parar) return;
      p.estado = 'espera'; painel(`Preenchendo: ${p.titulo}…`);
      try { p.estado = p.tem && await p.fazer() ? 'ok' : 'falta'; } catch { p.estado = 'falta'; }
      painel(`Preenchendo: ${p.titulo}…`); await espera(250);
    }
    const faltou = passos.filter(p => p.estado === 'falta');
    painel(faltou.length ? 'Quase tudo pronto. Veja o que ficou em vermelho.' : 'Tudo preenchido.');
    $('#de-novo').hidden = !faltou.some(p => p.tem);
    $('#aviso').textContent = 'Agora é com você: confira tudo, escolha carroceria e condição se o Facebook pedir, e publique.' + (faltou.some(p => p.titulo === 'Câmbio') ? ' Atenção: o Facebook já deixa o câmbio como automático.' : '') + ([...document.querySelectorAll('label[role=combobox]')].some(l => l.getAttribute('aria-expanded') === 'true') ? ' Se uma lista ficou aberta, escolha a opção mais próxima nela.' : '');
    $('#aviso').hidden = false;
  }

  painel('Recebendo as fotos do kit…');
  try {
    for (let n = 0; n < carro.fotos; n++) {
      const f = await pedir({ acao: 'pegarFoto', n }); if (!f) throw new Error('foto');
      const [cabecalho, base64] = f.url.split(','), tipo = cabecalho.slice(5, cabecalho.indexOf(';'));
      fotos.push(new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], f.nome, { type: tipo }));
    }
    await pedir({ acao: 'recebido' });
  } catch { painel('Não consegui receber as fotos. Feche esta aba e clique de novo em Preencher no Marketplace.'); return; }
  if (!await ate(() => rotulo('Tipo de veículo', true), 25000)) { painel('Não achei o formulário. Se o Facebook pediu login, entre e clique de novo em Preencher no Marketplace.'); return; }
  await preencher();
})();
