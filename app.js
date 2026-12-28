// Interface do ARGOS v0.1. Não grava nada por conta própria: envia comandos ao servidor e mostra o estado devolvido.
const $ = i => document.getElementById(i);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const PATHS = {
  capture: '<path d="M2 10C5 4 15 4 18 10 15 16 5 16 2 10Z"/><circle cx="10" cy="10" r="2.6"/>', action: '<circle cx="10" cy="10" r="7.5"/><path d="m6.5 10 2.5 2.5L13.5 8"/>',
  project: '<path d="M10 2 17 6v8l-7 4-7-4V6Z"/>', note: '<path d="M4 2.5h12v15H4ZM7 7h6M7 10.5h6M7 14h3"/>', resource: '<path d="M5 2.5h10v15l-5-4-5 4Z"/>',
  area: '<circle cx="10" cy="10" r="7.5"/><circle cx="10" cy="10" r="3"/>', ring: '<circle cx="10" cy="10" r="7.5"/>',
  time: '<circle cx="10" cy="10" r="7.5"/><path d="M10 5.5V10l3 2"/>', place: '<path d="M10 18c4-5 6-7.5 6-10a6 6 0 0 0-12 0c0 2.5 2 5 6 10Z"/><circle cx="10" cy="8" r="2"/>',
  date: '<path d="M3 4.5h14v13H3ZM3 8.5h14M7 2.5v3M13 2.5v3"/>', prio: '<path d="M5 18V3h10l-2.5 3.5L15 10H5"/>', wait: '<path d="M5 2.5h10M5 17.5h10M6 2.5c0 5 8 10 8 15M14 2.5c0 5-8 10-8 15"/>', tie: '<circle cx="5" cy="10" r="2.7"/><circle cx="15" cy="5" r="2.7"/><circle cx="15" cy="15" r="2.7"/><path d="m7.5 8.8 5-2.6M7.5 11.2l5 2.6"/>', bolt: '<path d="M11 2 4 11.5h5L8 18l8-10h-5Z"/>',
};
const icon = (t, s = 20) => `<svg width="${s}" height="${s}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[t]}</svg>`;
const NAME = { capture: 'Captura', action: 'Ação', project: 'Projeto', note: 'Nota', resource: 'Recurso', area: 'Área' };
const STATUS = { proxima: 'Próxima ação', planejada: 'Planejada', aguardando: 'Aguardando', algum_dia: 'Algum dia', feita: 'Feita' };
const PSTATUS = { ativo: 'Ativo', pausado: 'Pausado', algum_dia: 'Algum dia', concluido: 'Concluído' };
const REL = { relacionado: ['Relacionado a', 'Relacionado a'], originou: ['Deu origem a', 'Veio de'], apoia: ['Apoia', 'Apoiado por'], aprendizado_de: ['Aprendizado de', 'Gerou o aprendizado'], contradiz: ['Contradiz', 'Contradiz'] };
const PRIO = { alta: 'Alta', media: 'Média', baixa: 'Baixa' }, SPHERE = { pessoal: 'Pessoal', profissional: 'Profissional' };
const CONTEXTS = ['Casa', 'Rua', 'Celular', 'Computador', 'Pessoas', 'Qualquer lugar'];
const TABS = [['entrada', 'capture', 'Entrada'], ['acoes', 'action', 'Ações'], ['projetos', 'project', 'Projetos'], ['saber', 'note', 'Conhecimento']];

let D = { items: [], links: [] }, byId = new Map();
let view = { tab: 'entrada', id: null, sub: null }, clar = { step: 'start' };
const filter = { sphere: '', minutes: '', energy: '', context: '' };
let query = '', found = null, undo = null, toastTimer, searchTimer, searchRun = 0;
const drafts = new Map(); // o que foi digitado e ainda não foi gravado, por formulário

// ---------- comunicação ----------
class ApiError extends Error { constructor(m, status) { super(m); this.status = status; } }
async function api(method, path, body) {
  let r;
  try { r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) }); }
  catch { throw new ApiError('O ARGOS não respondeu. O que você escreveu continua na tela. Tente de novo.', 0); }
  const v = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(v.error ?? 'Não foi possível concluir.', r.status);
  return v;
}
function setState(s) { D = s; byId = new Map(D.items.map(i => [i.id, i])); }
// Tira da página tudo o que veio dos registros. O que foi digitado e não gravado fica só na memória, para voltar depois da senha
let typed = '', turn = 0;
function wipe() {
  turn++; $('app').hidden = true; clearTimeout(toastTimer); clearTimeout(searchTimer); searchRun++;
  typed = $('capt').value || typed; $('capt').value = '';
  setState({ items: [], links: [] }); undo = null; query = ''; found = null; filter.context = '';
  for (const k of ['list', 'side', 'nav', 'toast']) $(k).innerHTML = '';
}
// Cada pedido guarda a vez em que foi feito. Se a tela foi limpa enquanto ele corria, a resposta não é mais dela:
// não repovoa a página, não avisa nada sobre a tela da senha e não derruba quem já entrou de novo
const stale = t => t !== turn || $('app').hidden;
const KEPT = ' O que você escreveu e não gravou volta depois da senha.';
async function signedOut(note = '', t = turn) {
  if (stale(t)) return;
  wipe(); await gate();
  const kept = drafts.size || typed.trim() ? KEPT : '', m = $('gate').querySelector('[data-form=login] .msg');
  if (m && (note || kept)) { m.textContent = (note || 'Entre novamente para continuar.') + kept; m.classList.add('calma'); }
}
function problem(e, t = turn) { if (e.status === 401) return signedOut('', t); toast(e.message, { error: true }); }
// O que mudou fora desta tela: em outro aparelho, ou por um pedido que terminou depois de ela ser limpa
async function reload() {
  const t = turn; if (stale(t)) return;
  try { const s = await api('GET', '/api/state'); if (stale(t)) return; setState(s); if (!document.activeElement?.closest('form')) refresh(); } catch (e) { problem(e, t); }
}
async function command(name, input, after) {
  const t = turn;
  try {
    const r = await api('POST', '/api/command', { name, input });
    if (stale(t)) { await reload(); return r; } // gravado: quem chamou precisa saber, mesmo sem tela
    setState(r.state); undo = r.undo ?? null; toast(r.message, { undo: !!undo });
    if (after) await after(r); return r;
  } catch (e) { problem(e, t); return null; }
}
// Resultado de um pedido demorado: se a tela foi limpa enquanto ele corria, espera a senha e diz de quando é
let held = [];
function report(m, o = {}, t = turn) {
  if (t === turn) return toast(m, o);
  held.push({ m, error: !!o.error }); if (!$('app').hidden) tellHeld();
}
function tellHeld() {
  if (held.length) toast('Iniciado antes de a tela fechar: ' + held.map(h => h.m).join(' '), { error: held.some(h => h.error) });
  held = [];
}
// Descarta os rascunhos que já existiam quando o conteúdo foi trocado. O que foi digitado depois é outro objeto, e fica
const dropDrafts = old => { for (const [k, v] of old) if (drafts.get(k) === v) drafts.delete(k); };
function toast(m, { undo: u = false, error = false } = {}) {
  if ($('app').hidden) return;
  const t = $('toast'); t.className = error ? 'err' : ''; t.hidden = false;
  t.innerHTML = `<span>${esc(m)}</span>` + (u ? '<button data-a="undo">Desfazer</button>' : error ? '<button data-a="hush">Fechar</button>' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, error ? 12000 : 7000);
}

// ---------- consultas ao estado ----------
const today = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(x => String(x).padStart(2, '0')).join('-'); };
const shift = n => { const d = new Date(); d.setDate(d.getDate() + n); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(x => String(x).padStart(2, '0')).join('-'); };
const fmt = s => s === today() ? 'hoje' : s === shift(1) ? 'amanhã' : s.slice(0, 4) === today().slice(0, 4) ? s.split('-').reverse().slice(0, 2).join('/') : s.split('-').reverse().join('/');
const live = type => D.items.filter(i => i.type === type && !i.archived_at);
const seen = i => !filter.sphere || i.sphere === filter.sphere;
const inbox = () => live('capture').filter(c => !c.processed_at);
const actionsOf = p => live('action').filter(a => a.project_id === p);
function nextFact(p) {
  const A = actionsOf(p), n = A.find(a => a.status === 'proxima'), w = A.find(a => a.status === 'aguardando'), d = A.find(a => a.status === 'planejada');
  return n ? meta('action', n.title, 'hi') : w ? meta('wait', 'Aguardando ' + w.waiting_for) : d ? meta('date', `${d.title}, ${fmt(d.do_on)}`) : '<span class="m flag tag">Sem próxima ação</span>';
}
function ties(x) {
  const r = [];
  if (x.type === 'action' && x.project_id) r.push(['Parte do projeto', x.project_id]);
  if (x.area_id) r.push(['Área', x.area_id]);
  if (x.type === 'area') for (const y of D.items) if (y.area_id === x.id) r.push([y.type === 'project' ? 'Projeto desta área' : 'Ação desta área', y.id]);
  for (const l of D.links) {
    if (l.from_id === x.id) r.push([REL[l.relation][0], l.to_id, l]);
    else if (l.to_id === x.id) r.push([REL[l.relation][1], l.from_id, l]);
  }
  return r.map(([label, i, link]) => [label, byId.get(i), link]).filter(([, y]) => y && (!y.archived_at || y.type === 'capture'));
}

// ---------- peças ----------
const opt = (v, l, c) => `<option value="${esc(v)}"${String(v) === String(c ?? '') ? ' selected' : ''}>${esc(l)}</option>`;
const opts = (o, c) => Object.entries(o).map(([v, l]) => opt(v, l, c)).join('');
const pick = (type, c, none = 'Nenhum') => { const l = live(type).filter(p => p.status !== 'concluido'), cur = byId.get(c); if (cur && !l.includes(cur)) l.push(cur); return opt('', none, c) + l.map(p => opt(p.id, p.title, c)).join(''); };
const row = (x, sub, pre) => `<div class="row${view.id === x.id ? ' on' : ''}${x.status === 'feita' || x.status === 'concluido' ? ' done' : ''}">${pre ?? icon(x.type)}<button class="open" data-a="open" data-id="${x.id}">${esc(x.title)}${sub ? `<small>${sub}</small>` : ''}</button></div>`;
const check = a => `<button class="chk" data-a="done" data-id="${a.id}" aria-label="${a.status === 'feita' ? 'Reabrir' : 'Concluir'}: ${esc(a.title)}">${icon(a.status === 'feita' ? 'action' : 'ring', 24)}</button>`;
const meta = (i, text, cls = '') => `<span class="m ${cls}">${icon(i, 14)}<span>${esc(text)}</span></span>`;
const metas = l => l.filter(Boolean).length ? `<span class="ms">${l.filter(Boolean).join('')}</span>` : '';
const late = d => d && d < today();
const facts = (a, project = true) => metas([
  a.due_on && meta('date', 'Prazo ' + fmt(a.due_on), a.status !== 'feita' && late(a.due_on) ? 'flag' : ''), a.priority && meta('prio', { alta: 'Prioridade alta', media: 'Prioridade média', baixa: 'Prioridade baixa' }[a.priority], a.priority === 'alta' ? 'hi' : ''),
  a.waiting_for && meta('wait', a.waiting_for), a.do_on && meta('date', 'Fazer ' + fmt(a.do_on)), a.minutes && meta('time', a.minutes === 60 ? '60 min ou mais' : a.minutes + ' min'), a.contexts?.length && meta('place', a.contexts.join(', ')),
  a.energy && meta('bolt', 'Energia ' + a.energy), project && byId.has(a.project_id) && meta('project', byId.get(a.project_id).title)]);
// Mostra na própria lista a que cada nota está ligada
const tieFacts = x => { const t = ties(x).filter(([, y]) => y.type !== 'capture'); return metas([...t.slice(0, 2).map(([l, y]) => meta(y.type, `${l} ${y.title}`)), t.length > 2 && meta('tie', `mais ${t.length - 2}`), !t.length && meta('tie', 'Sem ligações')]); };
const actionRow = a => row(a, facts(a), check(a));
const sphereSelect = () => `<select data-f="sphere" aria-label="Esfera">${opt('', 'Tudo', filter.sphere)}${opts(SPHERE, filter.sphere)}</select>`;
// Concluídos ficam à vista até serem levados ao arquivo, todos de uma vez
const storeDone = (l, word) => `<div class="acts"><button class="alt" data-a="archiveDone" data-ids="${l.map(x => x.id).join(' ')}">${l.length === 1 ? 'Arquivar' : `Arquivar ${word === 'feitas' ? 'as' : 'os'} ${l.length} ${word}`}</button></div>`;
const back = '<button id="back" class="txt" data-a="close">Voltar à lista</button>';
const sphereField = c => `<label>Esfera<select name="sphere">${opts(SPHERE, c)}</select></label>`;

function actionFields(a = {}, { project = true } = {}) {
  const known = [...new Set([...CONTEXTS, ...live('action').flatMap(x => x.contexts ?? []), ...(a.contexts ?? [])])], on = new Set(a.contexts ?? []);
  const s = a.status ?? 'proxima';
  return `<div class="two"><label>Situação<select name="status" data-status>${opts(STATUS, s)}</select></label>
<label data-when="aguardando"${s === 'aguardando' ? '' : ' hidden'}>Aguardando quem ou o quê<input name="waiting_for" maxlength="300" value="${esc(a.waiting_for)}"></label>
<label>Fazer em<input type="date" name="do_on" value="${esc(a.do_on)}"></label><label>Prazo<input type="date" name="due_on" value="${esc(a.due_on)}"></label>
<label>Tempo<select name="minutes">${opt('', 'Não sei', a.minutes) + [5, 15, 30, 60].map(m => opt(m, m === 60 ? '60 min ou mais' : m + ' min', a.minutes)).join('')}</select></label>
<label>Energia<select name="energy">${opt('', 'Tanto faz', a.energy) + opts({ baixa: 'Baixa', alta: 'Alta' }, a.energy)}</select></label>
<label>Prioridade<select name="priority">${opt('', 'Sem prioridade', a.priority) + opts(PRIO, a.priority)}</select></label>
${project ? `<label>Projeto<select name="project_id">${pick('project', a.project_id)}</select></label><label>Área<select name="area_id">${pick('area', a.area_id, 'Nenhuma')}</select></label>` : ''}</div>
<fieldset><legend>Contextos</legend><div class="cks">${known.map(k => `<label class="ck"><input type="checkbox" name="contexts" value="${esc(k)}"${on.has(k) ? ' checked' : ''}>${esc(k)}</label>`).join('')}</div><label class="mt">Outro contexto<input name="context_new" maxlength="40"></label></fieldset>`;
}
const PROJECT_OUTCOME = v => `<label>Resultado desejado<textarea name="outcome" required maxlength="2000" placeholder="Como saberei que terminou?">${esc(v)}</textarea></label>`;

// ---------- listas ----------
const LIST = {
  entrada() {
    const c = inbox();
    return `<h1>Entrada</h1><p class="sub">Esclareça um item por vez. Não é preciso esvaziar.</p>${avisoCopia()}${c.map(x => row(x)).join('') || '<p class="empty">Nada para esclarecer. Capture algo no campo do topo quando surgir.</p>'}`;
  },
  acoes() {
    const f = filter, t = today();
    // Só projetos pausados ou de algum dia ocultam suas ações, com aviso. Em projeto encerrado, uma ação aberta continua à vista.
    const paused = a => { const p = byId.get(a.project_id); return a.status !== 'feita' && !!p && !p.archived_at && ['pausado', 'algum_dia'].includes(p.status); };
    const base = live('action').filter(seen), hidden = base.filter(paused).length;
    const A = base.filter(a => !paused(a) && (!f.minutes || (a.minutes && a.minutes <= +f.minutes)) && (!f.energy || !a.energy || a.energy === f.energy) && (!f.context || !a.contexts?.length || a.contexts.includes(f.context) || a.contexts.includes('Qualquer lugar')));
    const due = a => !['feita', 'algum_dia'].includes(a.status) && ((a.do_on && a.do_on <= t) || (a.due_on && a.due_on <= t));
    const w = { alta: 0, media: 1, baixa: 3 }, order = (a, b) => (a.due_on ?? '9').localeCompare(b.due_on ?? '9') || (w[a.priority] ?? 2) - (w[b.priority] ?? 2);
    const by = s => A.filter(a => a.status === s && !due(a)).sort(order);
    const done = A.filter(a => a.status === 'feita').sort((a, b) => b.done_at.localeCompare(a.done_at));
    const groups = [['Hoje', A.filter(due).sort(order)], ['Próximas ações', by('proxima')], ['Planejadas', by('planejada').sort((a, b) => a.do_on.localeCompare(b.do_on))], ['Aguardando', by('aguardando')]].filter(g => g[1].length);
    const ctx = [...new Set([...CONTEXTS.slice(0, 5), ...base.flatMap(a => a.contexts ?? [])])].filter(c => c !== 'Qualquer lugar');
    return `<div class="head"><h1>Ações</h1>${sphereSelect()}</div><p class="sub">Quanto tempo e energia você tem agora?</p>
<div class="chips"><select data-f="minutes" aria-label="Tempo">${opt('', 'Tempo', f.minutes) + opts({ 5: 'Até 5 min', 15: 'Até 15 min', 30: 'Até 30 min' }, f.minutes)}</select><select data-f="energy" aria-label="Energia">${opt('', 'Energia', f.energy) + opts({ baixa: 'Energia baixa', alta: 'Energia alta' }, f.energy)}</select><select data-f="context" aria-label="Contexto">${opt('', 'Contexto', f.context) + ctx.map(c => opt(c, c, f.context)).join('')}</select></div>
${groups.map(([n, l]) => `<h3 class="grp">${n}</h3>${l.map(actionRow).join('')}`).join('') || '<p class="empty">Nenhuma ação aqui. Descansar também é uma boa escolha.</p>'}
${f.minutes || f.energy || f.context ? '<div class="acts"><button class="alt" data-a="clear">Limpar filtros</button></div>' : ''}
${hidden ? `<p class="sub mt">${hidden === 1 ? '1 ação está' : hidden + ' ações estão'} em projetos pausados ou deixados para algum dia.</p>` : ''}
${by('algum_dia').length ? `<details${view.id && byId.get(view.id)?.status === 'algum_dia' ? ' open' : ''}><summary>Algum dia (${by('algum_dia').length})</summary>${by('algum_dia').map(actionRow).join('')}</details>` : ''}
${done.length ? `<details><summary>Feitas (${done.length})</summary>${done.slice(0, 50).map(actionRow).join('')}${storeDone(done, 'feitas')}</details>` : ''}
<div class="acts"><button class="alt" data-a="go" data-to="acoes/nova">Nova ação</button></div>`;
  },
  projetos() {
    const L = live('project').filter(seen), areas = live('area');
    const line = p => row(p, metas([p.status === 'ativo' && nextFact(p.id), p.due_on && meta('date', 'Prazo ' + fmt(p.due_on), p.status !== 'concluido' && late(p.due_on) ? 'flag' : ''), p.status !== 'ativo' && byId.has(p.area_id) && meta('area', byId.get(p.area_id).title)]));
    const active = L.filter(p => p.status === 'ativo');
    const groups = [...areas.map(a => [a.title, active.filter(p => p.area_id === a.id)]), ['Sem área', active.filter(p => !areas.some(a => a.id === p.area_id))]].filter(g => g[1].length);
    const rest = ['pausado', 'algum_dia', 'concluido'].map(s => [PSTATUS[s], L.filter(p => p.status === s)]).filter(g => g[1].length);
    return `<div class="head"><h1>Projetos</h1>${sphereSelect()}</div><p class="sub">Cada projeto tem um resultado e um próximo passo.</p>
${groups.map(([n, l]) => `<h3 class="grp">${esc(n)}</h3>${l.map(line).join('')}`).join('') || '<p class="empty">Nenhum projeto ativo.</p>'}
${rest.map(([n, l]) => `<details><summary>${n} (${l.length})</summary>${l.map(line).join('')}${n === PSTATUS.concluido ? storeDone(l, 'concluídos') : ''}</details>`).join('')}
<details><summary>Áreas (${areas.length})</summary>${areas.map(a => row(a, esc(a.standard))).join('')}<div class="acts"><button class="alt" data-a="go" data-to="projetos/area">Nova área</button></div></details>
<div class="acts"><button class="alt" data-a="go" data-to="projetos/novo">Novo projeto</button></div>`;
  },
  saber() {
    return `<div class="head"><h1>Conhecimento</h1>${sphereSelect()}</div><p class="sub">Busque em notas, projetos, ações e capturas.</p><label class="vh" for="q">Buscar</label><input id="q" type="search" autocomplete="off" maxlength="200" placeholder="Buscar uma palavra" value="${esc(query)}"><div id="res">${results()}</div><div class="acts"><button class="alt" data-a="go" data-to="saber/nova">Escrever uma nota</button></div>`;
  },
  ajustes() {
    const link = (to, t, s) => `<button data-a="go" data-to="ajustes/${to}">${t}<small>${s}</small></button>`;
    let theme = ''; try { theme = localStorage.getItem('argos-tema') ?? ''; } catch { /* sem armazenamento local */ }
    return `<h1>Ajustes</h1><p class="sub">Versão 0.1, para dados fictícios.</p><div id="copies"></div><div class="big">${link('copia', 'Exportar e restaurar', 'Guardar uma cópia ou voltar a uma anterior')}${link('arquivo', 'Arquivo', `${D.items.filter(i => i.archived_at).length} itens guardados fora das listas`)}${link('senha', 'Trocar a senha', 'Também gera um novo código de recuperação')}${link('teste', 'Informações do teste', 'Tempo de abertura, gravação e versão')}</div>
<div class="f"><label>Aparência<select id="theme">${opt('', 'Igual ao aparelho', theme) + opts({ light: 'Clara', dark: 'Escura' }, theme)}</select></label></div><div class="acts"><button class="alt" data-a="logout">Sair</button></div>`;
  },
};
const excerpt = s => { const l = (s || '').split('\n')[0]; return l.length > 90 ? l.slice(0, 90).replace(/\s+\S*$/, '') + '…' : l; };
function results() {
  if (!query.trim()) {
    const l = [...live('note'), ...live('resource')].filter(seen).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return '<h3 class="grp">Notas e recursos</h3>' + (l.map(x => row(x, esc(excerpt(x.body)) + tieFacts(x))).join('') || '<p class="empty">Nenhuma nota ainda. Escreva a primeira ou esclareça uma captura.</p>');
  }
  if (!found) return '<p class="empty">Buscando.</p>';
  const l = found.map(i => byId.get(i)).filter(x => x && !x.archived_at && seen(x));
  return `<h3 class="grp">${l.length === 1 ? '1 resultado' : l.length + ' resultados'}</h3>` + (l.map(x => row(x, NAME[x.type] + tieFacts(x))).join('') || '<p class="empty">Nada encontrado. Tente uma palavra mais curta.</p>');
}

// ---------- detalhes ----------
function clarify(x) {
  const s = clar.step, b = (k, t, d) => `<button data-a="step" data-k="${k}">${t}<small>${d}</small></button>`;
  const as = (k, t, d) => `<button data-a="quick" data-k="${k}">${t}<small>${d}</small></button>`;
  const ask = { start: 'Isto pede alguma ação?', no: 'O que fazer com isto?', yes: 'Basta uma ação?', action: 'Qual é a próxima ação?', project: 'Que resultado você quer?', note: 'O que vale guardar?', resource: 'O que vale guardar?' }[s];
  const prev = { yes: 'start', no: 'start', action: 'yes', project: 'yes', note: 'no', resource: 'no' }[s];
  const undoStep = prev ? `<button type="button" class="txt" data-a="step" data-k="${prev}">Voltar uma etapa</button>` : '';
  const head = `${back}<div class="kind">${icon('capture')} Esclarecer captura</div><h2>${ask}</h2><blockquote><small>Você capturou</small>${esc(x.original_text)}</blockquote>`;
  if (s === 'start') return head + `<div class="big">${b('yes', 'Sim', 'Há algo que posso fazer')}${b('no', 'Não', 'É ideia, referência ou algo para depois')}</div>`;
  if (s === 'yes') return head + `<div class="big">${as('done', 'Leva até dois minutos, e já fiz', 'Registra como ação feita')}${b('action', 'Sim, uma ação resolve', 'Vira uma ação, dentro ou fora de um projeto')}${b('project', 'Não, exige várias', 'Vira um projeto com a primeira ação')}</div><div class="acts">${undoStep}</div>`;
  if (s === 'no') return head + `<div class="big">${b('note', 'Guardar como nota', 'Um pensamento ou aprendizado meu')}${b('resource', 'Guardar como recurso', 'Uma referência para consultar')}${as('someday', 'Deixar para algum dia', 'Sem compromisso agora')}${as('discard', 'Arquivar', 'Sai da Entrada sem ser apagado')}</div><div class="acts">${undoStep}</div>`;
  const title = x.title.charAt(0).toUpperCase() + x.title.slice(1);
  return head + `<form class="f" data-form="clarify" data-key="clarify:${x.id}:${s}"><label>${{ action: 'Ação, começando por um verbo', project: 'Nome do projeto' }[s] ?? 'Título'}<input name="title" required maxlength="300" value="${esc(title)}"></label>
${s === 'project' ? `${PROJECT_OUTCOME('')}<div class="two"><label>Área<select name="p_area">${pick('area', '', 'Nenhuma')}</select></label>${sphereField(x.sphere)}</div><label>Primeira ação<input name="first_title" required maxlength="300"></label>${actionFields({}, { project: false })}`
    : s === 'action' ? actionFields() + sphereField(x.sphere)
    : `<label>Texto<textarea name="body" maxlength="50000" placeholder="Escreva com suas palavras"></textarea></label><div class="two"><label>Apoia qual projeto?<select name="supports">${pick('project', '')}</select></label>${sphereField(x.sphere)}</div>`}
<div class="acts"><button class="go">${{ action: 'Criar ação', project: 'Criar projeto', note: 'Guardar nota', resource: 'Guardar recurso' }[s]}</button>${undoStep}</div></form>`;
}
// Relações vistas a partir do item aberto; o sinal "<" indica que a ligação parte do outro item
const REL_CHOICES = { relacionado: 'Relacionado a', apoia: 'Apoia', '<apoia': 'Apoiado por', aprendizado_de: 'Aprendizado de', '<aprendizado_de': 'Gerou o aprendizado', contradiz: 'Contradiz' };
const relOptions = c => opts(REL_CHOICES, c);
const relValue = (x, l) => l.to_id === x.id && ['apoia', 'aprendizado_de'].includes(l.relation) ? '<' + l.relation : l.relation;
const relInput = (v, me, other) => v[0] === '<' ? { from_id: other, to_id: me, relation: v.slice(1) } : { from_id: me, to_id: other, relation: v };
function linksBlock(x) {
  const t = ties(x);
  return `<div class="sec"><h3>Ligações</h3>${t.length ? `<ul class="thread">${t.map(([label, y, l]) => `<li><span class="dot">${icon(y.type)}</span><div class="t">${l && l.relation !== 'originou' && !x.archived_at ? `<select data-relink="${l.id}" aria-label="Tipo da ligação com ${esc(y.title)}">${relOptions(relValue(x, l))}</select>` : `<small>${label}</small>`}<button data-a="open" data-id="${y.id}">${esc(y.title)}</button></div>${l && l.relation !== 'originou' && !x.archived_at ? `<button class="x" data-a="unlink" data-id="${l.id}" aria-label="Remover ligação com ${esc(y.title)}">Remover</button>` : ''}</li>`).join('')}</ul>` : '<p class="sub">Ainda sem ligações.</p>'}
${x.archived_at || x.type === 'capture' ? '' : `<details id="linker"><summary>Ligar a outro item</summary><div class="two"><label>Tipo de ligação<select id="lrel">${relOptions('relacionado')}</select></label><label>Encontrar item<input id="lq" autocomplete="off" placeholder="Parte do título"></label></div><div id="lres">${linkOptions(x, '')}</div></details>
<details><summary>Escrever uma nota ligada a este item</summary><form class="f" data-form="linkednote" data-key="linkednote:${x.id}"><label>Título<input name="title" required maxlength="300"></label><label>Texto<textarea name="body" maxlength="50000"></textarea></label><div><button class="alt">Guardar nota ligada</button></div></form></details>`}</div>`;
}
const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function linkOptions(x, q) {
  const l = D.items.filter(y => y.id !== x.id && !y.archived_at && y.type !== 'capture' && norm(y.title).includes(norm(q).trim())).sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 6);
  return l.map(y => `<div class="row">${icon(y.type)}<button class="open" data-a="link" data-id="${y.id}">${esc(y.title)}<small>${NAME[y.type]}</small></button></div>`).join('') || '<p class="sub mt">Nenhum item com esse título.</p>';
}
function detail(x) {
  const p = x.type === 'project', a = x.type === 'action', ar = x.type === 'area', A = p ? actionsOf(x.id) : [];
  const state = a ? STATUS[x.status] : '';
  let h = `${back}<div class="kind">${icon(x.type)} ${NAME[x.type]}${state ? ', ' + state.toLowerCase() : ''}${x.sphere === 'profissional' ? ', profissional' : ''}${x.archived_at ? ', no arquivo' : ''}</div><h2>${esc(x.title)}</h2>`;
  if (p || ar) h += `<p class="sub">${esc(p ? x.outcome : x.standard)}</p>`;
  if (p) h += metas([meta('ring', PSTATUS[x.status]), byId.has(x.area_id) && meta('area', byId.get(x.area_id).title), x.due_on && meta('date', 'Prazo ' + fmt(x.due_on), x.status !== 'concluido' && late(x.due_on) ? 'flag' : '')]);
  if (a) h += facts(x);
  if (x.body) h += `<p class="body">${esc(x.body)}</p>`;
  if (x.archived_at) {
    return h + (x.original_text ? `<blockquote><small>Captura original</small>${esc(x.original_text)}</blockquote>` : '') + `<div class="acts"><button class="go" data-a="unarchive" data-id="${x.id}">Restaurar</button></div>${linksBlock(x)}${historyBlock(x)}
<details class="sec"><summary class="danger">Excluir definitivamente</summary><p class="mt">O item, suas ligações e seu histórico saem do ARGOS e não podem ser recuperados pela tela. As cópias automáticas dos dias anteriores ainda guardam o conteúdo por até sete dias. Os arquivos que você exportou guardam até você apagá-los.</p><form class="f" data-form="destroy" data-key="destroy:${x.id}"><label>Para confirmar, digite o título do item<input name="confirm" required autocomplete="off"></label><div><button class="alt danger">Excluir definitivamente</button></div></form></details>`;
  }
  if (a) h += `<div class="acts"><button class="${x.status === 'feita' ? 'alt' : 'go'}" data-a="done" data-id="${x.id}">${x.status === 'feita' ? 'Reabrir' : 'Concluir'}</button></div>`;
  if (p) h += `<h3 class="grp">Ações</h3>${A.filter(q => q.status !== 'feita').map(q => row(q, STATUS[q.status] + facts(q, false), check(q))).join('')}${x.status === 'ativo' && !A.some(q => ['proxima', 'aguardando', 'planejada'].includes(q.status)) ? '<p class="flag mt">Sem próxima ação. Qual é o próximo passo possível?</p>' : ''}${A.some(q => q.status === 'feita') ? `<details><summary>Feitas (${A.filter(q => q.status === 'feita').length})</summary>${A.filter(q => q.status === 'feita').map(q => row(q, '', check(q))).join('')}</details>` : ''}
${x.status === 'concluido' ? '' : `<form class="f" data-form="next" data-key="next:${x.id}"><label>Nova próxima ação<input name="title" required maxlength="300" autocomplete="off"></label><div><button class="alt">Adicionar ação</button></div></form>`}`;
  if (x.type === 'capture') return h + `<blockquote><small>Captura original, preservada</small>${esc(x.original_text)}</blockquote>${linksBlock(x)}`;
  h += linksBlock(x);
  const body = `<label>${a || p || ar ? 'Observações' : 'Texto'}<textarea name="body" maxlength="50000">${esc(x.body)}</textarea></label>`;
  return h + `<details class="sec"${['note', 'resource'].includes(x.type) || drafts.has('edit:' + x.id) ? ' open' : ''}><summary>Editar</summary><form class="f" data-form="edit" data-key="edit:${x.id}" data-seen="${x.updated_at}"><label>Título<input name="title" required maxlength="300" value="${esc(x.title)}"></label>
${p ? `${PROJECT_OUTCOME(x.outcome)}<div class="two"><label>Situação<select name="status">${opts(PSTATUS, x.status)}</select></label><label>Prazo<input type="date" name="due_on" value="${esc(x.due_on)}"></label><label>Área<select name="area_id">${pick('area', x.area_id, 'Nenhuma')}</select></label></div>` : a ? actionFields(x) : ar ? `<label>Padrão a manter<textarea name="standard" maxlength="2000">${esc(x.standard)}</textarea></label>` : ''}${body}${sphereField(x.sphere)}
<div class="acts"><button class="go">Salvar</button></div></form></details>${historyBlock(x)}<div class="acts"><button class="txt" data-a="archive" data-id="${x.id}">Arquivar</button></div>`;
}
// ---------- histórico ----------
const FIELD = { title: 'Título', body: 'Texto', sphere: 'Esfera', standard: 'Padrão a manter', outcome: 'Resultado desejado', status: 'Situação', due_on: 'Prazo', do_on: 'Fazer em', area_id: 'Área', project_id: 'Projeto', waiting_for: 'Aguardando', minutes: 'Tempo', energy: 'Energia', priority: 'Prioridade', contexts: 'Contextos' };
const historyBlock = x => x.type === 'capture' ? '' : `<details class="sec" data-history="${x.id}"><summary>Histórico</summary><div aria-live="polite"></div></details>`;
function fieldValue(k, v) {
  if (v == null || v === '' || (Array.isArray(v) && !v.length)) return '<i>vazio</i>';
  const s = k === 'status' ? STATUS[v] ?? PSTATUS[v] : k === 'sphere' ? SPHERE[v] : k === 'priority' ? PRIO[v] : k === 'minutes' ? (v === 60 ? '60 min ou mais' : v + ' min')
    : k === 'due_on' || k === 'do_on' ? fmt(v) : k === 'project_id' || k === 'area_id' ? byId.get(v)?.title ?? 'item excluído' : Array.isArray(v) ? v.join(', ') : String(v);
  return esc(s.length > 600 ? s.slice(0, 600).replace(/\s+\S*$/, '') + '…' : s);
}
function linkChange(id, { before: b, after: a }) {
  const view1 = l => { const out = l.from_id === id, y = byId.get(out ? l.to_id : l.from_id); return `${REL[l.relation][out ? 0 : 1]} ${esc(y?.title ?? 'item excluído')}`; };
  return a ? `<dt>Ligação alterada</dt><dd><del>${view1(b)}</del><ins>${view1(a)}</ins></dd>` : `<dt>Ligação removida</dt><dd><del>${view1(b)}</del></dd>`;
}
// Cópias internas que não estão íntegras com a senha em vigor
const copiesNote = r => [
  r.unlisted && 'A pasta das cópias internas não pôde ser lida agora. Por isso, o ARGOS não sabe se alguma ainda está com uma senha anterior.',
  r.pending && `${plural(r.pending, 'cópia interna ainda está', 'cópias internas ainda estão')} com uma senha anterior. O ARGOS tentará concluir a troca sozinho.`,
  r.blocked && `${plural(r.blocked, 'cópia interna continua', 'cópias internas continuam')} com uma senha anterior, porque a versão recifrada não serve. O ARGOS não conferiu se ${r.blocked === 1 ? 'ela ainda abre' : 'elas ainda abrem'}. ${r.blocked === 1 ? 'Sai' : 'Saem'} em até sete dias.`,
  r.foreign && `${plural(r.foreign, 'cópia interna foi feita', 'cópias internas foram feitas')} com outra senha. O ARGOS não conferiu se ${r.foreign === 1 ? 'ela ainda abre' : 'elas ainda abrem'}. ${r.foreign === 1 ? 'Sai' : 'Saem'} em até sete dias.`,
  r.damaged && `${plural(r.damaged, 'cópia interna está danificada e não serve', 'cópias internas estão danificadas e não servem')} para recuperar os dados. ${r.damaged === 1 ? 'Sai' : 'Saem'} em até sete dias.`,
  r.unread && `${plural(r.unread, 'cópia interna não pôde ser lida', 'cópias internas não puderam ser lidas')} agora. O ARGOS tentará de novo.`,
  r.large && 'O ARGOS passou da metade do tamanho que uma cópia pode ter para ser recuperada. Peça uma revisão desse limite antes que ele seja alcançado.',
].filter(Boolean).map(t => `<p class="flag">${t}</p>`).join('');
async function loadCopies() {
  const t = turn;
  try { const r = await api('GET', '/api/copies'), box = $('copies'); if (box) box.innerHTML = copiesNote(r); } catch (e) { if (e.status === 401) signedOut('', t); }
}
const when = s => new Date(s).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
function historyEntries(x, entries) {
  return `<ol class="hist">${entries.map(g => `<li><time datetime="${esc(g.at)}">${when(g.at)}</time><dl>${g.fields.map(f => f.field === 'archived_at' ? `<dt>${f.after ? 'Arquivado' : 'Restaurado do arquivo'}</dt>` : `<dt>${FIELD[f.field]}</dt><dd><del>${fieldValue(f.field, f.before)}</del><ins>${fieldValue(f.field, f.after)}</ins></dd>`).join('')}${g.links.map(l => linkChange(x.id, l)).join('')}</dl>${g.revertible && !x.archived_at ? `<button class="alt" data-a="revert" data-change="${g.change}">Voltar a como estava antes</button>` : ''}</li>`).join('')}<li><time datetime="${esc(x.created_at)}">${when(x.created_at)}</time><dl><dt>Criado</dt></dl></li></ol>`;
}
async function loadHistory(d) {
  const x = byId.get(d.dataset.history), box = d.querySelector('div'), t = turn;
  try { const r = await api('GET', '/api/history?id=' + x.id); if (box.isConnected) box.innerHTML = historyEntries(x, r.entries); }
  catch (e) { if (e.status === 401) return signedOut('', t); box.innerHTML = `<p class="msg">${esc(e.message)}</p>`; }
}

const SUB = {
  'acoes/nova': () => `${back}<h2>Nova ação</h2><form class="f" data-form="createAction" data-key="new:action"><label>Ação, começando por um verbo<input name="title" required maxlength="300"></label>${actionFields()}${sphereField('pessoal')}<div class="acts"><button class="go">Criar ação</button></div></form>`,
  'projetos/novo': () => `${back}<h2>Novo projeto</h2><form class="f" data-form="createProject" data-key="new:project"><label>Nome do projeto<input name="title" required maxlength="300"></label>${PROJECT_OUTCOME('')}<div class="two"><label>Área<select name="area_id">${pick('area', '', 'Nenhuma')}</select></label>${sphereField('pessoal')}</div><div class="acts"><button class="go">Criar projeto</button></div></form>`,
  'projetos/area': () => `${back}<h2>Nova área</h2><p class="sub">Uma responsabilidade contínua, sem data para terminar.</p><form class="f" data-form="createArea" data-key="new:area"><label>Nome da área<input name="title" required maxlength="300"></label><label>Padrão a manter<textarea name="standard" maxlength="2000"></textarea></label>${sphereField('pessoal')}<div class="acts"><button class="go">Criar área</button></div></form>`,
  'saber/nova': () => `${back}<h2>Nova nota</h2><form class="f" data-form="createNote" data-key="new:note"><label>Título<input name="title" required maxlength="300"></label><label>Texto<textarea name="body" maxlength="50000"></textarea></label><div class="two"><label>Tipo<select name="type">${opts({ note: 'Nota', resource: 'Recurso' }, 'note')}</select></label>${sphereField('pessoal')}</div><div class="acts"><button class="go">Guardar nota</button></div></form>`,
  'ajustes/copia': () => `${back}<h2>Exportar e restaurar</h2><p class="sub">A cópia completa é criptografada: só abre com a sua senha ou com o código de recuperação que valem hoje.</p><p id="externa">${externaTexto()}</p><div class="acts"><a class="btn go" href="/api/export.argos" download>Exportar cópia completa</a></div><p class="sub mt">${argosLocal.ondeGuardar} O ARGOS também mantém uma cópia criptografada por dia dentro do celular, por sete dias corridos, mas ela some se ${argosLocal.quandoSome}.</p>${persistenciaHtml()}<div id="saidas">${saidasHtml()}</div>${verificarHtml()}
<details><summary>Exportar em texto, para leitura</summary><p class="mt">Este arquivo abre em qualquer editor e <b>não é criptografado</b>. Quem tiver acesso a ele lê tudo o que você escreveu. Não serve para restaurar.</p><div class="acts"><a class="btn alt" href="/api/export.md" download>Exportar texto sem criptografia</a></div></details>
<h3 class="sec">Restaurar uma cópia</h3><p>O conteúdo atual será substituído pelo da cópia. Antes disso, o ARGOS guarda, por sete dias, uma cópia do que existe agora. Uma cópia antiga traz de volta itens que você excluiu depois dela.</p><form class="f" data-form="restore"><label>Cópia<select name="auto">${copiasOpts('Escolher um arquivo')}</select></label><label>Arquivo da cópia<input type="file" name="file" required></label><div class="f" id="secret" hidden><label>Senha ou código de recuperação que valia quando a cópia foi feita<input type="password" name="secret" autocomplete="off" maxlength="200"></label><div><button type="button" class="alt" data-a="openCopy">Abrir cópia</button></div></div><p class="msg" role="alert"></p><div class="f" id="checked" hidden><p id="chk"></p><label>Sua senha atual<input type="password" name="password" autocomplete="current-password" required></label><div><button class="alt danger">Substituir pelo conteúdo da cópia</button></div></div></form>`,
  'ajustes/arquivo': () => { const l = D.items.filter(i => i.archived_at).sort((a, b) => b.archived_at.localeCompare(a.archived_at)); return `${back}<h2>Arquivo</h2><p class="sub">Itens arquivados não aparecem nas listas nem na busca.</p>${l.map(x => row(x, NAME[x.type])).join('') || '<p class="empty">O arquivo está vazio.</p>'}`; },
  'ajustes/senha': () => `${back}<h2>Trocar a senha</h2><p class="sub">Você receberá um novo código de recuperação. O atual deixa de valer, menos para os arquivos que você já exportou.</p><form class="f" data-form="password"><label>Senha atual<input type="password" name="current" autocomplete="current-password" required></label><label>Nova senha, com pelo menos 10 caracteres<input type="password" name="next" autocomplete="new-password" minlength="10" maxlength="200" required></label><p class="msg" role="alert"></p><div><button class="go">Trocar senha</button></div></form>`,
};

// ---------- rascunhos ----------
const formData = f => { const o = {}; for (const e of f.elements) if (e.name) { if (e.type === 'checkbox') { o[e.name] ??= []; if (e.checked) o[e.name].push(e.value); } else o[e.name] = e.value; } return o; };
function applyDrafts() {
  for (const f of document.querySelectorAll('form[data-key]')) {
    const d = drafts.get(f.dataset.key); if (!d) continue;
    if (f.dataset.seen) f.dataset.seen = d.seen;
    for (const e of f.elements) if (e.name && e.name in d.values) { if (e.type === 'checkbox') e.checked = d.values[e.name].includes(e.value); else e.value = d.values[e.name]; }
    syncStatus(f); f.closest('details')?.setAttribute('open', '');
  }
}
function syncStatus(f) {
  const s = f.querySelector('[data-status]'); if (!s) return;
  for (const w of f.querySelectorAll('[data-when]')) { w.hidden = w.dataset.when !== s.value; w.querySelector('input').required = !w.hidden; }
  f.elements.do_on.required = s.value === 'planejada';
}

// ---------- desenho ----------
function drawNav() {
  const n = inbox().length;
  $('nav').innerHTML = TABS.map(([k, i, l]) => `<button data-a="go" data-to="${k}"${view.tab === k ? ' aria-current="page"' : ''}>${icon(i, 22)}${l}${k === 'entrada' && n ? `<b aria-label="${n} para esclarecer">${n}</b>` : ''}</button>`).join('') + '<p>Versão 0.1 de avaliação. Use somente dados fictícios.</p>';
}
function drawList() {
  const open = [...$('list').querySelectorAll('details[open]>summary')].map(s => s.textContent.replace(/ \(.*/, '')), top = $('list').scrollTop, same = $('list').dataset.tab === view.tab;
  $('list').innerHTML = LIST[view.tab](); $('list').dataset.tab = view.tab;
  if (view.tab === 'ajustes') loadCopies();
  if (same) { for (const s of $('list').querySelectorAll('summary')) if (open.includes(s.textContent.replace(/ \(.*/, ''))) s.parentElement.open = true; $('list').scrollTop = top; } else $('list').scrollTop = 0;
}
function drawSide() {
  const x = byId.get(view.id);
  $('side').innerHTML = x ? (x.type === 'capture' && !x.archived_at && !x.processed_at ? clarify(x) : detail(x)) : view.sub ? SUB[view.sub]() : `<h2>${{ entrada: 'Escolha uma captura para esclarecer', acoes: 'Escolha uma ação para ver detalhes', projetos: 'Escolha um projeto', saber: 'Abra uma nota e siga suas ligações', ajustes: 'Escolha um ajuste' }[view.tab]}</h2><p class="sub">Os detalhes aparecem aqui.</p>`;
  document.body.classList.toggle('det', !!(x || view.sub));
  applyDrafts();
}
const draw = () => { drawNav(); drawList(); drawSide(); };

// O endereço guarda a tela, para o botão voltar do aparelho funcionar
function route() {
  const [tab, rest] = decodeURIComponent(location.hash.slice(1)).split('/'), was = view.id + '|' + view.sub;
  view = { tab: LIST[tab] ? tab : 'entrada', id: null, sub: null };
  if (rest && byId.has(rest)) view.id = rest; else if (SUB[`${tab}/${rest}`]) view.sub = `${tab}/${rest}`;
  if (was !== view.id + '|' + view.sub) { clar = { step: 'start' }; if ($('toast').className === 'err') $('toast').hidden = true; }
  draw();
  if (was !== view.id + '|' + view.sub) { $('side').scrollTop = 0; if (innerWidth <= 820 && (view.id || view.sub)) $('side').focus({ preventScroll: true }); }
}
const go = to => { if (location.hash === '#' + to) route(); else location.hash = to; };
const openItem = id => go(`${view.tab}/${id}`);
const refresh = () => { if ($('app').hidden) return; if (view.id && !byId.has(view.id)) go(view.tab); else draw(); };

// ---------- entrada no sistema ----------
const ORBITS = `<svg viewBox="0 0 400 400" preserveAspectRatio="xMidYMid slice" fill="none" stroke="currentColor" aria-hidden="true"><g class="orb" opacity=".55"><circle cx="200" cy="200" r="180" stroke-width=".7"/><circle cx="200" cy="20" r="4" fill="#c2cbd5" stroke="none"/><circle cx="44" cy="290" r="2.5" fill="currentColor" stroke="none"/></g><g class="orb r" opacity=".75"><circle cx="200" cy="200" r="138" stroke-width=".8" stroke-dasharray="1 5"/><circle cx="338" cy="200" r="5" fill="currentColor" stroke="none"/></g><g class="orb" opacity=".9"><circle cx="200" cy="200" r="98" stroke-width=".8"/><circle cx="131" cy="131" r="3.5" fill="#c2cbd5" stroke="none"/></g><path d="M112 200C144 142 256 142 288 200 256 258 144 258 112 200Z" stroke-width="3" fill="#101827"/><circle cx="200" cy="200" r="34" stroke="#c2cbd5" stroke-width="1"/><circle cx="200" cy="200" r="17" fill="currentColor" stroke="none"/></svg>`;
async function gate() {
  const s = await api('GET', '/api/session').catch(e => ({ error: e.message }));
  if (s.signedIn) return start();
  $('app').hidden = $('toast').hidden = true;
  const f = s.error ? `<div class="f"><h1>ARGOS</h1><p>${esc(s.error)}</p><div><button class="go" data-a="retry">Tentar de novo</button></div></div>`
    : !s.configured && !s.canSetup ? '<h1>ARGOS</h1><p>Primeiro, crie a conta no computador em que o ARGOS está instalado. Depois, volte aqui.</p><div><button type="button" class="go" data-a="retry">Já criei</button></div>'
    : `<h1>${s.configured ? 'Entrar no ARGOS' : 'Criar seu acesso'}</h1>${s.configured ? '' : '<p>O ARGOS tem uma única conta, e os dados ficam somente no Chrome deste celular. Eles são criptografados com a sua senha: prefira uma frase longa. Nesta versão, use somente informações fictícias.</p>'}${s.configured ? '' : semCofre()}<label>Nome de acesso<input name="username" autocomplete="username" maxlength="60" required></label><label>Senha${s.configured ? '' : ', com pelo menos 10 caracteres'}<input name="password" type="password" autocomplete="${s.configured ? 'current' : 'new'}-password" ${s.configured ? '' : 'minlength="10"'} maxlength="200" required></label>${s.configured ? '' : '<label class="ck"><input type="checkbox" name="sample" value="1" checked>Começar com um exemplo fictício</label>'}<p class="msg" role="alert"></p><div><button class="go">${s.configured ? 'Entrar' : 'Criar acesso'}</button>${s.configured && !s.legacy ? '<button type="button" class="txt" data-a="recover">Esqueci a senha</button>' : ''}<button type="button" class="txt" data-a="recuperar">Recuperar de uma cópia</button></div>`;
  $('gate').innerHTML = `${ORBITS}<form class="f" data-form="${s.configured ? 'login' : 'setup'}">${f}</form>`;
  $('gate').querySelector('input')?.focus();
}
const gateNote = m => { $('gate').querySelector('.msg').textContent = m; };
function recoverForm() {
  $('gate').innerHTML = `${ORBITS}<form class="f" data-form="recover"><h1>Recuperar o acesso</h1><p>Use o código que apareceu quando você criou o acesso ou trocou a senha. Sem a senha e sem o código, os dados não podem ser abertos por ninguém.</p><label>Código de recuperação<input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="60" required></label><label>Nova senha, com pelo menos 10 caracteres<input name="next" type="password" autocomplete="new-password" minlength="10" maxlength="200" required></label><p class="msg" role="alert"></p><div class="acts"><button class="go">Trocar a senha e entrar</button><button type="button" class="txt" data-a="retry">Voltar</button></div></form>`;
  $('gate').querySelector('input').focus();
}
// Depois de criar o acesso, recuperar ou trocar a senha: o código aparece uma única vez
async function enter(r) {
  if (!r.recovery) return start();
  wipe(); $('toast').hidden = true; // esta tela não some por falta de uso, mas nada dos registros fica atrás dela
  $('gate').innerHTML = `${ORBITS}<form class="f" data-form="kept"><h1>Guarde este código</h1><p>Seus dados estão criptografados. Se você esquecer a senha, este código é a única forma de recuperar o acesso. Ele não será mostrado de novo.</p><p id="code" tabindex="-1">${esc(r.recovery)}</p><p>Anote em papel ou em um gerenciador de senhas, fora deste celular.</p>${copiesNote(r)}<label class="ck"><input type="checkbox" required>Guardei o código em lugar seguro</label><p class="msg" role="status"></p><div class="acts"><button class="go">Continuar</button><button type="button" class="alt" data-a="copyCode">Copiar</button></div></form>`;
  $('code').focus();
}
async function start() {
  try { setState(await api('GET', '/api/state')); } catch (e) { return e.status === 401 ? gate() : ($('gate').innerHTML = `${ORBITS}<form class="f"><h1>ARGOS</h1><p>${esc(e.message)}</p><div><button type="button" class="go" data-a="retry">Tentar de novo</button></div></form>`); }
  $('gate').innerHTML = ''; $('app').hidden = false; $('capt').value ||= typed; typed = ''; used = told = Date.now(); route(); tellHeld();
}

// ---------- cópias ----------
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const MAX_FILE = 25 * 1024 * 1024; // o mesmo limite de server/backup.js, conferido antes de carregar o arquivo
const checkSize = file => { if (file?.size > MAX_FILE) throw new ApiError('Este arquivo é grande demais para uma cópia do ARGOS: o limite é de 25 MB. Nada foi alterado.'); };
const readBackup = async f => { const t = await textoCopia(f); try { return JSON.parse(t); } catch { throw new ApiError('Este arquivo não é uma cópia do ARGOS.'); } };
async function checkFile(f) {
  const escolhida = () => f.elements.auto.value || f.elements.file.files[0], m = f.querySelector('.msg'), file = escolhida(), secret = f.elements.secret.value; m.textContent = ''; $('checked').hidden = true;
  if (!file) return;
  const t = turn;
  try {
    const r = await api('POST', '/api/restore/check', { backup: await readBackup(f), secret });
    if (!f.isConnected || escolhida() !== file) return;
    if (r.needsSecret) { $('secret').hidden = false; f.elements.secret.focus(); return; }
    $('chk').innerHTML = `Cópia íntegra, feita em <b>${when(r.exported_at)}</b>, com ${plural(r.counts.item, 'item', 'itens')} e ${plural(r.counts.link, 'ligação', 'ligações')}. Hoje o ARGOS tem ${plural(D.items.length, 'item', 'itens')} e ${plural(D.links.length, 'ligação', 'ligações')}.`;
    $('checked').hidden = false;
  } catch (e) { if (e.status === 401) signedOut('', t); else m.textContent = e.message; }
}

// ---------- eventos ----------
const CLICK = {
  go: b => go(b.dataset.to), open: b => openItem(b.dataset.id), close: () => go(view.tab), hush: () => { $('toast').hidden = true; }, retry: () => gate(),
  clear() { filter.minutes = filter.energy = filter.context = ''; drawList(); },
  step(b) { clar.step = b.dataset.k; drawSide(); $('side').scrollTop = 0; },
  quick: b => command('clarify', { id: view.id, as: b.dataset.k }, () => go('entrada')),
  done: b => { const x = byId.get(b.dataset.id); return command('setDone', { id: x.id, done: x.status !== 'feita' }, refresh); },
  archive: b => command('archive', { id: b.dataset.id }, () => { drafts.delete('edit:' + b.dataset.id); go(view.tab); }),
  revert: b => { const id = view.id; return command('revert', { id, change: Number(b.dataset.change), seen: byId.get(id).updated_at }, () => { drafts.delete('edit:' + id); refresh(); $('side').scrollTop = 0; }); },
  archiveDone: b => { const ids = b.dataset.ids.split(' '); return command('archiveDone', { ids }, () => ids.includes(view.id) ? go(view.tab) : refresh()); },
  unarchive: b => command('unarchive', { id: b.dataset.id }, refresh),
  link: b => command('link', relInput($('lrel').value, view.id, b.dataset.id), refresh),
  unlink: b => command('unlink', { id: b.dataset.id }, refresh),
  openCopy: b => checkFile(b.form),
  recover: () => recoverForm(),
  async copyCode() { try { await navigator.clipboard.writeText($('code').textContent); gateNote('Código copiado. Cole em um lugar seguro, fora deste computador.'); } catch { gateNote('Não foi possível copiar. Anote o código à mão.'); } },
  async undo() { const u = undo; undo = null; if (u) await command(u.name, u.input, r => { undo = null; toast(r.message); if (u.name === 'undoClarify') go('entrada/' + u.input.id); else if (byId.get(view.id)?.archived_at && u.name === 'archive') go(view.tab); else refresh(); }); },
  async logout() { try { await api('POST', '/api/logout', {}); } catch (e) { if (e.status !== 401) return problem(e); } drafts.clear(); wipe(); await gate(); },
};
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-a]'); if (!b || b.disabled) return;
  b.disabled = true; try { await CLICK[b.dataset.a](b); } finally { b.disabled = false; }
});
document.addEventListener('input', e => {
  const t = e.target, f = t.closest?.('form[data-key]');
  if (f) drafts.set(f.dataset.key, { values: formData(f), seen: f.dataset.seen });
  if (t.id === 'lq') $('lres').innerHTML = linkOptions(byId.get(view.id), t.value);
  if (t.id === 'q') {
    query = t.value; clearTimeout(searchTimer); const run = ++searchRun;
    if (!query.trim()) { found = null; $('res').innerHTML = results(); return; }
    searchTimer = setTimeout(async () => { const v = turn; try { const r = await api('GET', '/api/search?q=' + encodeURIComponent(query)); if (run === searchRun) { found = r.ids; if ($('res')) $('res').innerHTML = results(); } } catch (x) { problem(x, v); } }, 180);
  }
});
document.addEventListener('toggle', e => { if (e.target.dataset?.history && e.target.open) loadHistory(e.target); }, true);
document.addEventListener('change', e => {
  const t = e.target;
  if (t.name === 'file' && t.form.dataset.form === 'restore') { t.form.elements.secret.value = ''; $('secret').hidden = true; checkFile(t.form); }
  if (t.dataset.f) { filter[t.dataset.f] = t.value; const k = t.dataset.f; drawList(); $('list').querySelector(`[data-f=${k}]`)?.focus(); }
  if (t.dataset.relink) { const l = D.links.find(k => k.id === t.dataset.relink); command('relink', { id: l.id, ...relInput(t.value, view.id, l.from_id === view.id ? l.to_id : l.from_id) }).then(refresh); }
  if (t.matches('[data-status]')) syncStatus(t.form);
  if (t.id === 'theme') { try { localStorage.setItem('argos-tema', t.value); } catch { /* vale só até recarregar */ } theme(t.value); }
});
const actionInput = v => { const { context_new, contexts = [], ...r } = v; return { ...r, contexts: context_new?.trim() ? [...contexts, context_new.trim()] : contexts }; };
const created = r => openItem(r.id);
const SUBMIT = {
  clarify(v) { const as = clar.step, base = { id: view.id, as };
    const input = as === 'project' ? { ...base, title: v.title, outcome: v.outcome, area_id: v.p_area, sphere: v.sphere, first: { ...actionInput(v), title: v.first_title, area_id: null } } : as === 'action' ? { ...base, ...actionInput(v) } : { ...base, ...v };
    const id = view.id; return command('clarify', input, r => { for (const k of ['action', 'project', 'note', 'resource']) drafts.delete(`clarify:${id}:${k}`); openItem(r.id); }); },
  next: v => command('createAction', { title: v.title, project_id: view.id, sphere: byId.get(view.id).sphere }, refresh),
  edit(v, f) { return command('update', { ...(byId.get(view.id).type === 'action' ? actionInput(v) : v), id: view.id, seen: f.dataset.seen }, refresh); },
  destroy: v => command('destroy', { id: view.id, confirm: v.confirm }, () => go('ajustes/arquivo')),
  linkednote: v => command('createNote', { ...v, sphere: byId.get(view.id).sphere, link_to: view.id }, refresh),
  createAction: v => command('createAction', actionInput(v), created), createProject: v => command('createProject', v, created), createArea: v => command('createArea', v, created), createNote: v => command('createNote', v, created),
};
const ACCESS = {
  login: async v => enter(await api('POST', '/api/login', v)),
  setup: async v => enter(await api('POST', '/api/setup', { ...v, sample: v.sample.length > 0 })),
  kept: () => start(),
  recover: async v => enter(await api('POST', '/api/recover', v)),
  password: async (v, f) => { const r = await api('POST', '/api/password', v); f.reset(); location.hash = 'ajustes'; await enter(r); },
  async restore(v, f) {
    const t = turn, old = new Map(drafts), backup = await readBackup(f), done = r => `Cópia restaurada: ${r.counts.item} itens e ${r.counts.link} ligações.`;
    const r = await api('POST', '/api/restore', { password: v.password, secret: v.secret, backup });
    dropDrafts(old); if (stale(t)) { await reload(); return report(done(r), {}, t); } undo = null; query = ''; found = null; setState(r.state); go('entrada'); toast(done(r));
  },
};
document.addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target, btn = f.querySelector('button:not([type=button])'), kind = f.dataset.form;
  if (btn?.disabled) return; if (btn) btn.disabled = true;
  try {
    if (f.id === 'cap') {
      const t = $('capt').value; if (!t.trim()) return $('capt').focus();
      if (await command('capture', { text: t, sphere: filter.sphere || 'pessoal' }, () => { drawNav(); drawList(); })) {
        if ($('capt').value === t) $('capt').value = '';
        // Gravou depois de a tela ser limpa: o texto não volta, e a tela da senha deixa de prometer isso
        if (typed === t) { typed = ''; const m = $('gate').querySelector('.msg'); if (m && !drafts.size) m.textContent = m.textContent.replace(KEPT, ''); }
      }
      $('capt').focus();
    } else if (ACCESS[kind]) {
      const m = f.querySelector('.msg'), t = turn; m.textContent = '';
      m.classList.add('calma'); if (kind !== 'kept') m.textContent = 'Aguarde. Pode levar alguns segundos.';
      try { await ACCESS[kind](formData(f), f); m.textContent = ''; } catch (x) { m.classList.remove('calma'); if (x.status === 401) signedOut('', t); else if (f.isConnected) m.textContent = x.message; else report(x.message, { error: true }, t); }
    } else if (SUBMIT[kind]) {
      const key = f.dataset.key, d = drafts.get(key); drafts.delete(key);
      if (!await SUBMIT[kind](formData(f), f)) { if (d) drafts.set(key, d); }
    }
  } finally { if (btn) btn.disabled = false; }
});
addEventListener('hashchange', () => { if (!$('app').hidden) route(); });
addEventListener('beforeunload', e => { if (drafts.size || $('capt').value.trim() || typed.trim()) e.preventDefault(); });
// ---------- bloqueio por falta de uso ----------
// Quem decide é o servidor, que conta o tempo de cada acesso. A tela avisa que está em uso e, passado o prazo, some antes de perguntar
const IDLE = 5 * 60_000; // o mesmo prazo de server/auth.js
let used = Date.now(), told = used;
for (const t of ['pointerdown', 'pointermove', 'keydown', 'input', 'wheel', 'touchmove']) addEventListener(t, () => { if (Math.abs(Date.now() - used) < IDLE) used = Date.now(); }, { capture: true, passive: true });
async function watch() {
  const t = turn; if ($('app').hidden) return;
  if (Math.abs(Date.now() - used) >= IDLE) {
    $('app').style.display = 'none';
    // O prazo que vale é o do servidor, que pode terminar segundos depois, ou bem depois se outra aba está em uso
    try { const s = await api('GET', '/api/session'); if (s.signedIn) { used = told = Date.now() - (IDLE - s.left); return; } } catch { /* sem resposta: bloqueia */ } finally { $('app').style.display = ''; }
    return signedOut('O ARGOS bloqueou após cinco minutos sem uso.', t);
  }
  if (used > told) { told = used; await api('POST', '/api/active', {}).catch(e => { if (e.status === 401) return signedOut('', t); }); }
}
setInterval(watch, 5000);
for (const t of ['pageshow', 'focus']) addEventListener(t, watch);
document.addEventListener('resume', watch);
// Ao voltar à janela, busca o que mudou em outro aparelho, sem interromper quem está escrevendo
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) return;
  await watch();
  if (!drafts.size) await reload();
});
const narrow = matchMedia('(max-width:820px)'), hint = () => { $('capt').placeholder = narrow.matches ? 'Anote aqui' : 'O que está na sua cabeça?'; };
narrow.addEventListener('change', hint); hint();
const theme = t => { if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; };
try { theme(localStorage.getItem('argos-tema')); } catch { /* sem armazenamento local */ }

// ---------- telas próprias do aplicativo Android ----------
const nomeCopia = c => (c.antes ? `Antes de restaurar, ${when(c.quando)}` : `Cópia do dia ${c.dia.split('-').reverse().join('/')}`);
const copiasOpts = primeira => `<option value="">${primeira}</option>` + argosLocal.copias().map(c => `<option value="${esc(c.nome)}">${esc(nomeCopia(c))}</option>`).join('');
async function textoCopia(f) {
  const auto = f.elements.auto?.value, file = f.elements.file.files[0];
  if (auto) { const t = argosLocal.lerCopia(auto); if (t == null) throw new ApiError('Esta cópia não pôde ser lida.'); return t; }
  if (!file) throw new ApiError('Escolha a cópia.');
  checkSize(file);
  try { return await file.text(); } catch { throw new ApiError('O arquivo não pôde ser lido. Se ele está na nuvem, baixe-o para o celular e tente de novo.'); }
}
function externaTexto() {
  const x = argosLocal.externa();
  return !x.em ? 'Nenhuma cópia exportada ainda.' : `Última cópia exportada em ${when(x.em)}. ${x.pendente ? 'Há alterações depois dela.' : 'Nada mudou desde então.'}`;
}
const irCopia = (texto, botao) => `<div class="aviso"><p>${texto}</p><button class="alt" data-a="go" data-to="ajustes/copia">${botao}</button></div>`;
const avisoCopia = () => {
  const x = argosLocal.externa();
  // Discreto de propósito: informa, sem cobrar a cada captura
  const mudou = x.mudou ? `<p class="sub" id="mudou">O ARGOS mudou depois da última cópia protegida, de ${when(x.protegidaEm)}.</p>` : '';
  if (x.temProtegida) return mudou + (x.vencidas ? irCopia(`${plural(x.vencidas, 'cópia exportada passou', 'cópias exportadas passaram')} de sete dias e ${x.vencidas === 1 ? 'deve ser excluída' : 'devem ser excluídas'}.`, 'Ver cópias') : '');
  if (!x.em) return irCopia(`Ainda não há cópia fora deste celular. Se o celular for perdido, ou ${argosLocal.quandoSome}, os dados se perdem.`, 'Exportar cópia');
  if (x.recente) return irCopia('A última cópia exportada ainda não protege seus dados. Guarde-a fora do celular e depois verifique a recuperação.', 'Concluir');
  return irCopia('Há mais de sete dias não há uma cópia nova, guardada fora deste celular e verificada.', 'Exportar cópia');
};
// Sem o arquivo principal, mas com cópias internas: não é a primeira vez
const semCofre = () => { const n = argosLocal.copias().length; return n ? `<p class="flag">O arquivo principal do ARGOS não foi encontrado, mas este celular tem ${plural(n, 'cópia interna', 'cópias internas')}. Para voltar aos seus dados, toque em "Recuperar de uma cópia".</p><label class="ck"><input type="checkbox" required>Criar um acesso novo e vazio mesmo assim. As cópias internas serão apagadas quando completarem sete dias.</label>` : ''; };
const PERSISTE = { true: ['concedido', 'O Chrome concedeu armazenamento permanente: ele não apaga os dados sozinho por falta de espaço. Limpar os dados do site ainda apaga tudo.'], false: ['não concedido', 'O armazenamento permanente não foi concedido: com pouco espaço, o Chrome pode apagar os dados sozinho. Pôr o ARGOS na tela inicial e usá-lo com frequência pode mudar isso.'], null: ['não informado', 'Este navegador não informa se o armazenamento é permanente. Considere que os dados podem ser apagados.'] };
const persistencia = () => PERSISTE[argosLocal.info().protegido]; // no aplicativo Android não se aplica
const persistenciaHtml = () => { const p = persistencia(); return p ? `<p id="persistencia"${argosLocal.info().protegido ? '' : ' class="flag"'}>${p[1]} A proteção é a cópia guardada fora do celular e verificada.</p>` : ''; };
function infoTeste() {
  const i = argosLocal.info(), l = [['Aplicativo', i.versao], ...(i.ambiente ? [['Ambiente', i.ambiente]] : []), ...(i.programa ? [['Identificação do programa', i.programa]] : []), ...(persistencia() ? [['Armazenamento permanente', persistencia()[0]]] : []), ['Celular', `${i.modelo}, Android ${i.android}`], ['Memória do celular', `${i.memoriaMB} MB`], ['Navegador interno', i.navegador], ['Última abertura', `${(i.abertura / 1000).toFixed(1).replace('.', ',')} s`], ['Última gravação no armazenamento', i.ultima.bytes ? `${Math.round(i.ultima.ms)} ms, ${Math.ceil(i.ultima.bytes / 1024)} KB` : 'nenhuma desde a abertura'], ['Fechamentos inesperados da tela', i.quedas], ['Itens', D.items.length]];
  return `${back}<h2>Informações do teste</h2><p class="sub">Não incluem o conteúdo do ARGOS. Se algo falhar, envie uma captura desta tela.</p><dl class="info">${l.map(([a, b]) => `<dt>${a}</dt><dd>${esc(b)}</dd>`).join('')}</dl>`;
}
SUB['ajustes/teste'] = infoTeste;

function saidasHtml() {
  const l = argosLocal.saidas(), boa = argosLocal.externa().temProtegida, vencidas = l.some(s => s.vencida);
  if (!l.length) return '';
  const passo = (ok, t) => `<li${ok ? '' : ' class="falta"'}>${ok ? '✓' : '○'} ${t}</li>`;
  return `<h3 class="sec">Cópias exportadas</h3>${vencidas ? `<p class="flag">${boa ? 'As cópias com mais de sete dias devem ser excluídas de vez: no Drive, também da lixeira, e na pasta Downloads. Apague somente os arquivos indicados abaixo.' : 'Há cópia com mais de sete dias, mas nenhuma mais nova foi guardada fora do celular e verificada. Não a exclua ainda: antes, exporte, guarde e verifique uma cópia nova.'}</p>` : ''}${l.map(s => `<div class="saida"><b>${esc(s.nome)}</b><ul>${passo(true, s.conferida === false ? `Entregue ao navegador em ${when(s.em)}. O ARGOS não sabe se o arquivo chegou a Downloads` : 'Gerada em ' + when(s.em))}${passo(s.guardada, s.guardada ? 'Guardada fora do celular, confirmado por você em ' + when(s.guardada) : 'Falta guardar fora do celular')}${passo(s.verificada > s.guardada, s.verificada > s.guardada ? `Aberta e verificada em ${when(s.verificada)}, do lugar que você escolheu` : s.verificada ? 'Falta verificar de novo, a partir de onde ela foi guardada' : 'Falta verificar a recuperação, a partir de onde ela foi guardada')}</ul>${s.vencida ? `<p class="flag">Passou de sete dias.</p>${boa ? `<button class="alt" data-a="excluiCopia" data-r="${s.resumo}">Já excluí esta cópia de todos os lugares</button>` : ''}` : s.guardada ? '' : `<button class="alt" data-a="guardei" data-r="${s.resumo}">Já enviei para fora do celular</button>`}</div>`).join('')}`;
}
const verificarHtml = () => `<details id="verif"><summary>Verificar a recuperação de uma cópia</summary><p class="mt">Primeiro guarde o arquivo fora do celular e confirme acima. Depois escolha-o aqui, de onde ele está guardado. O ARGOS não consegue conferir de onde o arquivo veio. O ARGOS o abre com a senha digitada e refaz a restauração inteira em ensaio, sem alterar seus dados.</p><form class="f" data-form="verificar"><label>Arquivo .argos<input type="file" name="file" required></label><label>Senha ou código de recuperação<input type="password" name="secret" autocomplete="off" maxlength="200" required></label><p class="msg" role="alert"></p><div><button class="alt">Verificar</button></div></form></details>`;
function atualizarSaidas() { if ($('app').hidden) return; if ($('externa')) { $('externa').textContent = externaTexto(); $('saidas').innerHTML = saidasHtml(); } drawList(); }
CLICK.guardei = async b => { const t = turn; try { await argosLocal.guardei(b.dataset.r); atualizarSaidas(); } catch (e) { problem(e, t); } };
CLICK.excluiCopia = async b => { const t = turn; try { await argosLocal.exclui(b.dataset.r); atualizarSaidas(); } catch (e) { problem(e, t); } };
ACCESS.verificar = async (v, f) => {
  const t = turn, r = await argosLocal.verificar(await textoCopia(f), v.secret); f.reset(); atualizarSaidas();
  report(`Recuperação verificada: cópia de ${when(r.feita)}, com ${plural(r.counts.item, 'item', 'itens')} e ${plural(r.counts.link, 'ligação', 'ligações')}. ${r.atual ? 'É igual ao conteúdo atual.' : 'O conteúdo atual tem alterações depois dela.'}`, {}, t);
};

function recuperarForm(existe) {
  const n = argosLocal.copias().length;
  $('gate').innerHTML = `${ORBITS}<form class="f" data-form="recuperar"><h1>Recuperar de uma cópia</h1><p>Use um arquivo exportado pelo ARGOS, deste ou de outro aparelho${n ? ', ou uma cópia automática guardada neste celular' : ''}.</p>${n ? `<label>Cópia<select name="auto">${copiasOpts('Escolher um arquivo')}</select></label>` : ''}<label>Arquivo .argos<input type="file" name="file" required></label><label>Senha ou código de recuperação desta cópia<input type="password" name="secret" autocomplete="off" maxlength="200" required></label>${existe ? '<label class="ck"><input type="checkbox" required>Trocar o conteúdo atual deste celular pelo da cópia. O atual fica guardado por sete dias.</label>' : ''}<p class="msg" role="alert"></p><div class="acts"><button class="go">Recuperar</button><button type="button" class="txt" data-a="retry">Voltar</button></div></form>`;
}
CLICK.recuperar = async () => recuperarForm((await api('GET', '/api/session')).configured);
CLICK.copyCode = async () => gateNote(await argosLocal.copiar($('code').textContent) ? 'Código copiado. Cole em um lugar seguro, fora deste celular.' : 'Não foi possível copiar. Anote o código à mão.');
ACCESS.recuperar = async v => {
  const f = $('gate').querySelector('form'), old = new Map(drafts), r = await api('POST', '/api/recuperar', { texto: await textoCopia(f), segredo: v.secret, interna: !!v.auto });
  dropDrafts(old);
  if (r.via === 'senha') return enter(await api('POST', '/api/login', { username: r.username, password: v.secret }));
  recoverForm(); const g = $('gate').querySelector('form'); g.elements.code.value = v.secret; g.elements.next.focus();
  gateNote('Cópia recuperada. Agora crie uma nova senha.'); g.querySelector('.msg').classList.add('calma');
};
document.addEventListener('change', e => {
  const t = e.target; if (t.name !== 'auto') return;
  const file = t.form.elements.file; file.required = !t.value; file.closest('label').hidden = !!t.value;
  if (t.form.dataset.form === 'restore') { t.form.elements.secret.value = ''; $('secret').hidden = true; checkFile(t.form); }
});
// Exportar: o Android abre a tela para escolher onde guardar
document.addEventListener('click', async e => {
  const a = e.target.closest('a[download]'); if (!a) return;
  e.preventDefault(); if (a.dataset.ocupado) return; a.dataset.ocupado = '1'; const t = turn, diz = (m, o) => report(m, o, t);
  try {
    const r = await argosLocal.exportar(a.getAttribute('href'));
    if (r.resultado === 'entregue') diz('Arquivo entregue ao navegador. Confira em Downloads, guarde-o fora do celular e só então verifique a recuperação.'); else if (r.resultado === 'conferido') diz(r.completa ? 'Cópia gerada e conferida.' : 'Texto exportado, sem criptografia.');
    else if (r.resultado === 'sem-conferencia') diz('O arquivo foi gravado, mas não pôde ser relido para conferência. Exporte de novo em Downloads para ter certeza.', { error: true });
    else if (r.resultado === 'falhou') diz('A exportação falhou, e o arquivo criado não serve. ' + (r.detalhe ?? ''), { error: true });
    atualizarSaidas();
  } catch (x) { if (x.status === 401) problem(x, t); else diz(x.message, { error: true }); } finally { delete a.dataset.ocupado; }
});

// ---------- capa ----------
// Cobre os registros e o código de recuperação quando o ARGOS sai da tela, para a miniatura do Android não os mostrar.
// É uma tentativa: o Android decide quando fotografa a tela, e o programa não tem como conferir
const capa = Object.assign(document.createElement('button'), { id: 'capa', type: 'button', hidden: true, textContent: 'ARGOS', ariaLabel: 'Voltar ao ARGOS' });
document.body.append(capa);
const cobrir = () => { if (!$('app').hidden || $('code')) capa.hidden = false; };
const descobrir = () => { if (!document.hidden) capa.hidden = true; };
// Listas de opções, datas e escolha de arquivo abrem uma janela do Android e também tiram o foco: não são saída
addEventListener('blur', () => { if (!document.activeElement?.matches('select,input[type=date],input[type=file]')) cobrir(); });
// Os ouvintes do bloqueio foram registrados antes: passado o prazo, a tela dos registros já sumiu quando a capa sai
document.addEventListener('visibilitychange', () => (document.hidden ? cobrir() : descobrir()));
for (const t of ['focus', 'pageshow']) addEventListener(t, descobrir);
capa.addEventListener('click', descobrir);

gate();
