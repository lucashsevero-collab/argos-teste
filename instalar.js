// Guarda o programa para abrir sem internet e só então mostra o ARGOS. Avisa se não conseguir.
// Dentro da página de outro site, os toques podem ser induzidos: recusa e para aqui, sem carregar mais nada.
// O endereço de teste não permite a proteção equivalente por cabeçalho (frame-ancestors)
if (window.top !== window.self) {
  document.getElementById('gate').innerHTML = '<div class="f"><h1>O ARGOS não abre dentro de outro site</h1><p>Feche esta página e abra o ARGOS pelo ícone da tela inicial ou pelo endereço dele. Não digite sua senha aqui.</p></div>';
  await new Promise(() => {});
}
const nota = (t, acao) => { const p = document.createElement('p'); p.className = 'nota-rede'; p.setAttribute('role', 'status'); p.textContent = t; p.onclick = () => { p.remove(); acao?.(); }; document.querySelector('.nota-rede')?.remove(); document.body.append(p); };
let pronto = false, convite = null;
const convidar = () => { if (convite && pronto) { const c = convite; convite = null; nota('Pronto para abrir sem internet. Toque aqui para pôr o ARGOS na tela inicial.', () => c.prompt()); } };
addEventListener('beforeinstallprompt', e => { e.preventDefault(); convite = e; convidar(); });
try {
  const nova = !navigator.serviceWorker.controller, r = await navigator.serviceWorker.register('sw.js', { type: 'classic', updateViaCache: 'none' });
  const sw = r.installing;
  if (sw && !r.active) await new Promise((ok, no) => { const ver = () => (sw.state === 'activated' ? ok() : sw.state === 'redundant' && no(new Error('download incompleto'))); sw.addEventListener('statechange', ver); ver(); });
  pronto = !!r.active;
  if (nova && pronto) nota('Pronto para abrir sem internet. Toque para fechar.');
  convidar();
} catch (e) { console.error(e); }
if (!pronto && !navigator.serviceWorker?.controller) nota('Este celular ainda não guardou o programa. Sem internet, ele não abrirá. Recarregue com o Wi-Fi ligado.');
await import('./pagina.js');
