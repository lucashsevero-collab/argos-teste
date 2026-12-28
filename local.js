// O ARGOS inteiro dentro do aplicativo: as mesmas regras do servidor, sem servidor e sem rede.
import { PASTA, createHash, readFile, ultima } from './node.js';
import { aquecer } from './sqlite.js';
import { checkBackup, LIMIT, restoreBackup, tooLarge, withSum } from './server/backup.js';
import { isSealed, unlockKey, unseal } from './server/cifra.js';
import { openVault } from './server/cofre.js';
import { UserError } from './server/commands.js';
import { openDb } from './server/db.js';
import { createHandler } from './server/http.js';

const N = globalThis.ArgosAndroid;
const sha = t => createHash().update(t).digest();
let vault, handler, cookie = '', abertura = 0;
async function montar() { vault = await openVault(PASTA); handler = createHandler(vault); cookie = ''; }

// ---------- pedidos da tela, atendidos pelo mesmo código do servidor ----------
async function pedir(path, { method = 'GET', headers = {}, body } = {}) {
  const bytes = body && new TextEncoder().encode(body), inicio = performance.now();
  const req = {
    method, url: path, socket: { remoteAddress: '127.0.0.1' },
    headers: { host: 'localhost', cookie, ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])) },
    async *[Symbol.asyncIterator]() { if (bytes) yield bytes; },
  };
  let status, head, text = '';
  await handler.handle(req, { headersSent: false, writeHead(s, h) { status = s; head = h; }, end(b) { text = b ?? ''; }, destroy() {} });
  const { 'Set-Cookie': c, ...rest } = head;
  if (c) cookie = c.split(';')[0];
  if (/login|recover|setup/.test(path) && status === 200) abertura = performance.now() - inicio;
  return new Response(text, { status, headers: rest });
}
const rede = window.fetch.bind(window);
window.fetch = (path, init) => (typeof path === 'string' && path.startsWith('/api/') ? (path === '/api/recuperar' ? recuperar(JSON.parse(init.body)) : pedir(path, init)) : rede(path, init));

// ---------- recuperar a partir de uma cópia, sem precisar entrar antes ----------
const NOME = /^(diaria|antes-de-restaurar)-(\d{4}-\d\d-\d\d)(?:T(\d\d)-(\d\d)-\d\d-\d{3}Z)?\.argos$/;
const responder = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
const naoAbre = m => Object.assign(new UserError(m), { wrongSecret: true });
// interna: cópia deste celular, que não passa pelos limites dos arquivos de fora
async function recuperar({ texto, segredo, interna }) {
  try {
    if (!interna && texto.length > LIMIT.file) throw tooLarge();
    let f; try { f = JSON.parse(texto); } catch { throw new UserError('Este arquivo não é uma cópia do ARGOS, ou está incompleto.'); }
    if (!isSealed(f)) throw new UserError(f?.format === 'argos-backup' ? 'Esta é uma cópia antiga, sem criptografia. Crie o acesso e use Ajustes, Exportar e restaurar.' : 'Este arquivo não é uma cópia do ARGOS.');
    let via = 'senha'; const k = await handler.auth.tryCopy(async () => {
      const a = await unlockKey(f, segredo, ['senha']); if (a) return a;
      via = 'codigo'; const b = await unlockKey(f, segredo, ['codigo']); if (b) return b;
      throw naoAbre('A senha ou o código não abre esta cópia. Use os que valiam quando ela foi feita.');
    });
    let c; try { c = await unseal(f, k.key, interna ? undefined : LIMIT.content); if (typeof c.username !== 'string') throw 0; } catch (e) { throw e.tooBig ? tooLarge() : new UserError('A cópia está danificada. Nada foi alterado.'); }
    // Só troca o arquivo atual depois de abrir a cópia inteira em um banco à parte
    const db = await openDb();
    try { const b = withSum(c.backup); checkBackup(db, b); await restoreBackup(db, b); } finally { await db.close(); }
    await vault.lock();
    await trocarCofre(texto);
    await montar();
    return responder({ username: c.username, via });
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e);
    return responder({ error: e instanceof UserError ? e.message : 'Não foi possível recuperar. ' + (e.message ?? '') }, 422);
  }
}
// O cofre atual só sai do lugar na última operação, que é atômica. Antes dela, qualquer falha ou queda deixa tudo como estava
async function trocarCofre(texto) {
  const novo = 'cofre.argos.tmp', antes = `copias/antes-de-restaurar-${new Date().toISOString().replace(/[:.]/g, '-')}.argos`, atual = ler('cofre.argos'); let tirado = false;
  try {
    falhou(await N.gravar(novo, texto)); if (ler(novo) !== texto) throw new UserError('A cópia não foi gravada por inteiro. Nada foi alterado.');
    if (atual !== null) { falhou(await N.gravar(antes + '.tmp', atual)); falhou(await N.renomear(antes + '.tmp', antes)); }
    else if (N.existe('cofre.argos')) { falhou(await N.renomear('cofre.argos', antes)); tirado = true; } // não pôde ser lido: guarda o próprio arquivo
    falhou(await N.renomear(novo, 'cofre.argos'));
  } catch (e) {
    if (tirado) try { await N.renomear(antes, 'cofre.argos'); } catch { /* continua guardado em copias */ }
    for (const n of [novo, antes + '.tmp', ...(atual !== null ? [antes] : [])]) try { if (N.existe(n)) await N.apagar(n); } catch { /* vale o motivo original */ }
    throw e;
  }
}
const falhou = r => { if (r) throw new UserError(r === 'espaco' ? 'Não há espaço livre no celular.' : 'Não foi possível gravar no celular: ' + r); };

// ---------- cópias para fora do celular ----------
// O ARGOS não enxerga o Drive nem a pasta Downloads. Por isso guarda uma lista do que exportou, com três estados:
// gerada (gravada e relida), guardada (confirmação do operador) e verificada (aberta de novo e restaurada em ensaio).
const PRAZO = 7;
const ler = n => { const r = N.ler(n); return r[0] === '1' ? r.slice(1) : null; };
let saidas = []; try { saidas = JSON.parse(ler('exportacoes.json')) ?? []; } catch { /* ainda não houve */ }
const anotar = async lista => { falhou(await N.gravar('exportacoes.json.tmp', JSON.stringify(lista))); falhou(await N.renomear('exportacoes.json.tmp', 'exportacoes.json')); saidas = lista; };
let visto = {}; // evita refazer a conta quando nada mudou
const resumoAtual = () => { const t = vault.file(); if (visto.t !== t) visto = { t, sha: sha(t ?? '') }; return visto.sha; };
// Protege quem está fora do celular e foi aberta depois de guardada: a verificação anterior só provava o arquivo local
const protegida = s => !!s.guardada && !!s.verificada && s.verificada > s.guardada && !vencida(s);
const vencida = s => { const d = new Date(s.em); d.setDate(d.getDate() + PRAZO); return Date.now() >= d; };
let espera = null;
window.argosExportado = (id, resultado, detalhe) => { if (espera?.id === id) { const { ok } = espera; espera = null; ok({ resultado, detalhe }); } };
async function exportar(path) {
  const r = await window.fetch(path);
  if (!r.ok) throw Object.assign(new Error((await r.json()).error), { status: r.status });
  const d = new Date(), hora = String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0');
  const texto = await r.text(), nome = (N.prefixo ?? '') + /filename="(.+)"/.exec(r.headers.get('Content-Disposition'))[1].replace(/(\.\w+)$/, `-${hora}$1`), completa = nome.endsWith('.argos');
  espera?.ok({ resultado: 'cancelado' });
  const id = crypto.randomUUID();
  const { resultado, detalhe } = await new Promise(ok => { espera = { id, ok }; N.exportar(id, nome, completa ? 'application/octet-stream' : 'text/markdown', texto); });
  if (completa && (resultado === 'conferido' || resultado === 'entregue')) { const resumo = sha(texto), igual = saidas.find(s => s.resumo === resumo); if (!igual || !protegida(igual)) await anotar([{ nome, em: d.toISOString(), resumo, conferida: resultado === 'conferido' }, ...saidas.filter(s => s !== igual)]); }
  return { resultado, detalhe, nome, completa };
}
const marcar = (resumo, dados) => anotar(saidas.map(s => (s.resumo === resumo ? { ...s, ...dados } : s)));
// Abre a cópia do zero, com o segredo digitado, e a restaura inteira em uma transação que é desfeita no fim
// Verificar conta como uso, e o cofre não fecha no meio
async function verificar(texto, segredo) {
  if (!handler.auth.session(cookie.split('=')[1], true)) throw Object.assign(new Error('Entre novamente para continuar.'), { status: 401 });
  return handler.auth.during(() => conferir(texto, segredo));
}
async function conferir(texto, segredo) {
  if (texto.length > LIMIT.file) throw tooLarge();
  let f; try { f = JSON.parse(texto); } catch { /* tratado abaixo */ }
  if (!isSealed(f)) throw new UserError('Este arquivo não é uma cópia completa do ARGOS.');
  const k = await handler.auth.tryCopy(async () => { const a = await unlockKey(f, segredo); if (!a) throw naoAbre('A senha ou o código não abre esta cópia.'); return a; });
  let b; try { b = withSum((await unseal(f, k.key, LIMIT.content)).backup); } catch (e) { throw e.tooBig ? tooLarge() : new UserError('A cópia está danificada e não serve para recuperar os dados.'); }
  const fim = Symbol('desfazer');
  const counts = await restoreBackup({ tx: fn => vault.db.tx(async q => { await fn(q); throw fim; }).catch(e => { if (e !== fim) throw e; }) }, b);
  const resumo = sha(texto), conhecida = saidas.some(s => s.resumo === resumo), verificada = new Date().toISOString();
  if (conhecida) await marcar(resumo, { verificada });
  else await anotar([...saidas, { nome: 'Cópia de outro aparelho ou de antes da reinstalação', em: f.saved_at, resumo, conferida: true, verificada }].sort((x, y) => y.em.localeCompare(x.em)));
  return { feita: f.saved_at, counts, atual: resumo === resumoAtual() };
}

window.argosLocal = {
  ondeGuardar: N.ondeGuardar ?? 'O Android pergunta onde guardar. Para começar, escolha Downloads e depois envie o arquivo para fora do celular.', quandoSome: N.quandoSome ?? 'o aplicativo for desinstalado',
  exportar,
  verificar,
  saidas: () => saidas.map(s => ({ ...s, vencida: vencida(s), protegida: protegida(s) })),
  guardei: resumo => marcar(resumo, { guardada: new Date().toISOString() }),
  exclui: resumo => anotar(saidas.filter(s => s.resumo !== resumo)),
  externa: () => { const u = saidas[0], pendente = u?.resumo !== resumoAtual(), boas = saidas.filter(protegida).sort((a, b) => b.em.localeCompare(a.em)), protegidaEm = boas[0]?.em ?? null, mudou = boas.length > 0 && !boas.some(s => s.resumo === resumoAtual()); return { em: u?.em ?? null, pendente, recente: !!u && !vencida(u), vencidas: saidas.filter(vencida).length, temProtegida: saidas.some(protegida), protegidaEm, mudou }; },
  copias: () => JSON.parse(N.listar('copias')).map(n => [n, NOME.exec(n)]).filter(([, m]) => m)
    .map(([nome, m]) => ({ nome, antes: m[1] !== 'diaria', dia: m[2], quando: m[3] ? new Date(`${m[2]}T${m[3]}:${m[4]}Z`).toISOString() : null }))
    .sort((a, b) => (b.quando ?? b.dia + 'T99').localeCompare(a.quando ?? a.dia + 'T99')),
  lerCopia: nome => { if (!NOME.test(nome)) throw new Error('Cópia inválida.'); return ler('copias/' + nome); },
  copiar: t => N.copiar(t),
  info: () => ({ ...JSON.parse(N.info()), navegador: /Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? 'desconhecido', abertura, ultima }),
};

// ---------- funcionamento ----------
const cuidar = () => vault.refreshCopy().then(() => handler.auth.lockIfIdle()).catch(e => console.error('A cópia automática falhou:', e.message));
setInterval(cuidar, 300_000);
setInterval(() => handler.auth.lockIfIdle().catch(e => console.error('O bloqueio falhou:', e.message)), 15_000);
document.addEventListener('visibilitychange', () => { if (document.hidden) cuidar(); });

const aviso = (titulo, texto) => { const g = document.getElementById('gate'); g.innerHTML = '<form class="f"><h1></h1><p></p></form>'; g.querySelector('h1').textContent = titulo; g.querySelector('p').textContent = texto; };
if (!CSS.supports('color', 'light-dark(red,blue)')) aviso('Atualize o componente do Android', 'O ARGOS precisa do Android System WebView 123 ou mais novo. Atualize "Android System WebView" e "Google Chrome" na Play Store e abra o ARGOS de novo. Seus dados não foram alterados.');
else try {
  await montar();
  await import('./app.js');
  setTimeout(() => aquecer().catch(e => console.error(e)), 300); // adianta a preparação do banco enquanto a senha é digitada
} catch (e) { console.error(e); aviso('O ARGOS não abriu', `${e.message} Nada foi alterado. Feche e abra o aplicativo de novo.`); }
