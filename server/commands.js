// Toda gravação passa por um comando nomeado e validado.
// A futura integração do ARGOS CORE poderá apenas propor estes mesmos comandos;
// a execução continuará dependendo da confirmação do operador.
import { isOrphan } from './esquema.js';
import { instant, versionBefore } from './history.js';

export class UserError extends Error {}
const fail = m => { throw new UserError(m); };

export const ACTION_STATUS = ['proxima', 'planejada', 'aguardando', 'algum_dia', 'feita'];
export const PROJECT_STATUS = ['ativo', 'pausado', 'algum_dia', 'concluido'];
export const RELATIONS = ['relacionado', 'apoia', 'aprendizado_de', 'contradiz'];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// ---------- validação ----------
const text = (v, label, { max = 300, required = false } = {}) => {
  if (v == null) v = '';
  if (typeof v !== 'string') fail(`${label}: valor inválido.`);
  v = v.trim();
  if (v.includes('\0')) fail(`${label}: há um caractere inválido.`);
  if (required && !v) fail(`Preencha: ${label}.`);
  if (v.length > max) fail(`${label}: use até ${max} caracteres.`);
  return v;
};
const oneOf = (v, list, label) => (list.includes(v) ? v : fail(`${label}: opção inválida.`));
const optional = (v, list, label) => (v == null || v === '' ? null : oneOf(v, list, label));
const id = (v, label = 'Item') => (typeof v === 'string' && UUID.test(v) ? v : fail(`${label} inválido.`));
const optId = (v, label) => (v == null || v === '' ? null : id(v, label));
const date = (v, label) => {
  if (v == null || v === '') return null;
  const d = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(v + 'T00:00:00Z') : null;
  if (!d || Number.isNaN(+d) || d.toISOString().slice(0, 10) !== v) fail(`${label}: data inválida.`);
  return v;
};
const sphere = v => (v == null ? 'pessoal' : oneOf(v, ['pessoal', 'profissional'], 'Esfera'));

function actionFields(i) {
  const status = oneOf(i.status ?? 'proxima', ACTION_STATUS, 'Situação');
  const waiting = status === 'aguardando' ? text(i.waiting_for, 'quem ou o que você aguarda', { required: true }) : null;
  const contexts = i.contexts ?? [];
  if (!Array.isArray(contexts) || contexts.length > 10) fail('Contextos inválidos.');
  const do_on = date(i.do_on, 'Fazer em');
  if (status === 'planejada' && !do_on) fail('Uma ação planejada precisa da data em "Fazer em".');
  return {
    status, waiting_for: waiting, do_on,
    priority: optional(i.priority, ['alta', 'media', 'baixa'], 'Prioridade'),
    energy: optional(i.energy, ['alta', 'baixa'], 'Energia'),
    minutes: i.minutes == null || i.minutes === '' ? null : oneOf(Number(i.minutes), [5, 15, 30, 60], 'Tempo'),
    contexts: [...new Set(contexts.map(c => text(c, 'Contexto', { max: 40, required: true })))],
    due_on: date(i.due_on, 'Prazo'),
    project_id: optId(i.project_id, 'Projeto'),
    area_id: optId(i.area_id, 'Área'),
  };
}

// ---------- acesso a dados ----------
const getItem = async (q, v, types) => {
  const [r] = await q('select * from item where id = $1', [id(v)]);
  if (!r) fail('Este item não existe mais. Atualize a página.');
  if (types && !types.includes(r.type)) fail('Operação não disponível para este tipo de item.');
  return r;
};
const target = async (q, v, type, label) => {
  if (!v) return null;
  const [r] = await q('select 1 from item where id = $1 and type = $2 and archived_at is null', [v, type]);
  if (!r) fail(`${label} não encontrado ou arquivado.`);
  return v;
};
const newItem = async (q, type, i) => (await q(
  'insert into item (type, title, body, sphere) values ($1, $2, $3, $4) returning id',
  [type, text(i.title, 'título', { required: true }), text(i.body, 'texto', { max: 50000 }), sphere(i.sphere)]))[0].id;

// Projeto concluído ou arquivado não pode ter ação aberta: ela sumiria das listas.
// Toda operação que abre uma ação, ou a leva para um projeto, passa por aqui.
const requireOpenProject = async (q, project) => {
  if (!project) return;
  const [p] = await q('select i.title, i.archived_at, p.status from project p join item i on i.id = p.item_id where i.id = $1', [project]);
  if (p?.archived_at) fail(`O projeto "${p.title}" está no arquivo. Restaure-o em Ajustes, Arquivo, antes de ter uma ação aberta nele.`);
  if (p?.status === 'concluido') fail(`O projeto "${p.title}" está concluído. Mude a situação dele para Ativo antes de ter uma ação aberta nele.`);
};
const insertAction = async (q, i) => {
  const f = actionFields(i);
  await target(q, f.project_id, 'project', 'Projeto');
  if (f.status !== 'feita') await requireOpenProject(q, f.project_id);
  await target(q, f.area_id, 'area', 'Área');
  const n = await newItem(q, 'action', i);
  await q(`insert into action (item_id, status, waiting_for, do_on, priority, energy, minutes, contexts, due_on, project_id, area_id, done_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, case when $2 = 'feita' then now() end)`,
    [n, f.status, f.waiting_for, f.do_on, f.priority, f.energy, f.minutes, f.contexts, f.due_on, f.project_id, f.area_id]);
  return n;
};
const insertProject = async (q, i) => {
  const outcome = text(i.outcome, 'resultado desejado', { max: 2000, required: true });
  const status = oneOf(i.status ?? 'ativo', PROJECT_STATUS, 'Situação');
  const due = date(i.due_on, 'Prazo');
  const area = await target(q, optId(i.area_id, 'Área'), 'area', 'Área');
  const n = await newItem(q, 'project', i);
  await q('insert into project (item_id, outcome, status, due_on, area_id) values ($1,$2,$3,$4,$5)', [n, outcome, status, due, area]);
  return n;
};
const connect = (q, from, to, relation) =>
  q('insert into link (from_id, to_id, relation) values ($1,$2,$3) on conflict do nothing returning id', [from, to, relation]);
const openActions = async (q, project) => (await q(
  `select count(*) n from action a join item i on i.id = a.item_id
   where a.project_id = $1 and a.status <> 'feita' and i.archived_at is null`, [project]))[0].n;
const requireNoOpenActions = async (q, project, verb) => {
  const n = await openActions(q, project);
  if (n) fail(`Há ${n === 1 ? '1 ação aberta' : n + ' ações abertas'} neste projeto. Conclua, mova ou arquive antes de ${verb}.`);
};

// O histórico dura enquanto o registro existir: depois de uma exclusão definitiva, sai junto
export const purgeHistory = q => q(`delete from change_log where ${isOrphan('change_log')}`);

// ---------- comandos ----------
// Cada comando devolve { message, id?, undo? }, em que undo é outro comando.
export const commands = {
  async capture(q, i) {
    const original = text(i.text, 'o que capturar', { max: 2000, required: true });
    const n = await newItem(q, 'capture', { title: original.length > 300 ? original.slice(0, 297) + '...' : original, sphere: i.sphere });
    await q('insert into capture (item_id, original_text) values ($1, $2)', [n, original]);
    return { message: 'Capturado na Entrada.', undo: { name: 'archive', input: { id: n } } };
  },

  async clarify(q, i) {
    const c = await getItem(q, i.id, ['capture']);
    const [cap] = await q('select processed_at from capture where item_id = $1', [c.id]);
    if (cap.processed_at || c.archived_at) fail('Esta captura já foi esclarecida.');
    const as = oneOf(i.as, ['action', 'project', 'note', 'resource', 'someday', 'done', 'discard'], 'Destino');
    const f = { ...i, sphere: i.sphere ?? c.sphere };
    let n = null; const created = [];
    if (as === 'action') created.push(n = await insertAction(q, f));
    if (as === 'someday') created.push(n = await insertAction(q, { title: f.title ?? c.title, sphere: f.sphere, status: 'algum_dia' }));
    if (as === 'done') created.push(n = await insertAction(q, { title: f.title ?? c.title, sphere: f.sphere, status: 'feita', minutes: 5 }));
    if (as === 'project') {
      created.push(n = await insertProject(q, { title: f.title, outcome: f.outcome, area_id: f.area_id, sphere: f.sphere }));
      created.push(await insertAction(q, { ...f.first, project_id: n, sphere: f.sphere }));
    }
    if (as === 'note' || as === 'resource') {
      created.push(n = await newItem(q, as, f));
      const supports = await target(q, optId(f.supports, 'Projeto'), 'project', 'Projeto');
      if (supports) await connect(q, n, supports, 'apoia');
    }
    if (n) await connect(q, c.id, n, 'originou');
    await q('update capture set processed_at = now() where item_id = $1', [c.id]);
    if (as === 'discard') await q('update item set archived_at = now() where id = $1', [c.id]);
    const message = { action: 'Ação criada.', project: 'Projeto criado, com a primeira ação.', note: 'Nota guardada.', resource: 'Recurso guardado.',
      someday: 'Guardado em Algum dia.', done: 'Feito e registrado.', discard: 'Captura arquivada.' }[as];
    return { message, id: n, undo: { name: 'undoClarify', input: { id: c.id, created } } };
  },

  async undoClarify(q, i) {
    const c = await getItem(q, i.id, ['capture']);
    if (!Array.isArray(i.created) || i.created.length > 2) fail('Não foi possível desfazer.');
    const derived = (await q('select to_id from link where from_id = $1 and relation = $2', [c.id, 'originou'])).map(r => r.to_id);
    for (const n of i.created) {
      const [ok] = await q('select 1 from action where item_id = $1 and project_id in (select value from json_each($2))', [id(n), derived]);
      if (!derived.includes(n) && !ok) fail('Não foi possível desfazer.');
      // Arquivar um projeto que já recebeu outras ações as esconderia
      const [extra] = await q(`select 1 from action a join item t on t.id = a.item_id
        where a.project_id = $1 and t.archived_at is null and a.item_id not in (select value from json_each($2)) limit 1`, [n, i.created.map(k => id(k))]);
      if (extra) fail('Este projeto já recebeu outras ações, e desfazer as esconderia. Mova ou arquive essas ações antes, ou mantenha o projeto.');
      await q('update item set archived_at = now() where id = $1', [n]);
    }
    await q('update capture set processed_at = null where item_id = $1', [c.id]);
    await q('update item set archived_at = null where id = $1', [c.id]);
    return { message: 'A captura voltou para a Entrada.', id: c.id };
  },

  async createAction(q, i) {
    const n = await insertAction(q, i);
    return { message: 'Ação criada.', id: n, undo: { name: 'archive', input: { id: n } } };
  },
  async createProject(q, i) {
    const n = await insertProject(q, i);
    return { message: 'Projeto criado.', id: n, undo: { name: 'archive', input: { id: n } } };
  },
  async createNote(q, i) {
    const n = await newItem(q, oneOf(i.type ?? 'note', ['note', 'resource'], 'Tipo'), i);
    // Nota e ligação na mesma gravação: ficam as duas ou nenhuma
    if (i.link_to) {
      const x = await getItem(q, i.link_to); if (x.archived_at) fail('O item de destino foi arquivado. Restaure-o antes de ligar uma nota a ele.');
      await connect(q, n, x.id, x.type === 'project' ? 'apoia' : 'relacionado');
    }
    return { message: i.link_to ? 'Nota guardada e ligada.' : 'Nota criada.', id: n, undo: { name: 'archive', input: { id: n } } };
  },
  async createArea(q, i) {
    const n = await newItem(q, 'area', i);
    await q('insert into area (item_id, standard) values ($1, $2)', [n, text(i.standard, 'padrão a manter', { max: 2000 })]);
    return { message: 'Área criada.', id: n, undo: { name: 'archive', input: { id: n } } };
  },

  async update(q, i) {
    const x = await getItem(q, i.id, ['action', 'project', 'area', 'note', 'resource']);
    if (i.seen && new Date(i.seen).getTime() !== new Date(x.updated_at).getTime()) {
      fail('Este item foi alterado em outra janela ou aparelho. Copie o que escreveu, reabra o item e tente de novo.');
    }
    if (x.type === 'action') {
      const f = actionFields(i);
      const [old] = await q('select status, project_id, area_id from action where item_id = $1', [x.id]);
      if (f.status !== 'feita' && (old.status === 'feita' || f.project_id !== old.project_id)) await requireOpenProject(q, f.project_id);
      if (f.project_id !== old.project_id) await target(q, f.project_id, 'project', 'Projeto');
      if (f.area_id !== old.area_id) await target(q, f.area_id, 'area', 'Área');
      await q(`update action set status=$2, waiting_for=$3, do_on=$4, priority=$5, energy=$6, minutes=$7, contexts=$8, due_on=$9,
               project_id=$10, area_id=$11, done_at = case when $2 = 'feita' then coalesce(done_at, now()) end where item_id = $1`,
        [x.id, f.status, f.waiting_for, f.do_on, f.priority, f.energy, f.minutes, f.contexts, f.due_on, f.project_id, f.area_id]);
    }
    if (x.type === 'project') {
      const status = oneOf(i.status, PROJECT_STATUS, 'Situação');
      const area = optId(i.area_id, 'Área');
      const [old] = await q('select status, area_id from project where item_id = $1', [x.id]);
      if (area !== old.area_id) await target(q, area, 'area', 'Área');
      if (status === 'concluido' && old.status !== 'concluido') await requireNoOpenActions(q, x.id, 'concluir o projeto');
      await q('update project set outcome=$2, status=$3, due_on=$4, area_id=$5 where item_id = $1',
        [x.id, text(i.outcome, 'resultado desejado', { max: 2000, required: true }), status, date(i.due_on, 'Prazo'), area]);
    }
    if (x.type === 'area') await q('update area set standard=$2 where item_id = $1', [x.id, text(i.standard, 'padrão a manter', { max: 2000 })]);
    await q('update item set title=$2, body=$3, sphere=$4 where id = $1',
      [x.id, text(i.title, 'título', { required: true }), text(i.body ?? x.body, 'texto', { max: 50000 }), sphere(i.sphere ?? x.sphere)]);
    // O primeiro registro desta gravação identifica a versão anterior
    const [log] = await q('select min(id) as id from change_log where row_id = $1 and changed_at = now()', [x.id]);
    return { message: 'Alterações salvas.', id: x.id, undo: { name: 'revert', input: { id: x.id, change: log.id } } };
  },

  // Volta o conteúdo do item a como estava antes de uma alteração. O retorno também fica no histórico.
  async revert(q, i) {
    const x = await getItem(q, i.id, ['action', 'project', 'area', 'note', 'resource']);
    if (x.archived_at) fail('Restaure o item do arquivo antes de voltar a uma versão anterior.');
    const [log] = Number.isSafeInteger(i.change) ? await q("select 1 from change_log where id = $1 and row_id = $2 and table_name <> 'link'", [i.change, x.id]) : [];
    if (!log) fail('Essa versão não existe mais. Atualize a página.');
    const old = await versionBefore(q, x, i.change);
    // Projeto ou área que não está mais disponível não impede recuperar o restante
    let dropped = false;
    for (const [field, type] of [['project_id', 'project'], ['area_id', 'area']]) {
      if (!old[field]) continue;
      const [ok] = await q('select 1 from item where id = $1 and type = $2 and archived_at is null', [old[field], type]);
      if (!ok) { old[field] = null; dropped = true; }
    }
    const r = await commands.update(q, { ...old, id: x.id, seen: i.seen });
    return { ...r, message: dropped ? 'Versão anterior recuperada, sem o projeto ou a área que não está mais disponível.' : 'Versão anterior recuperada.' };
  },

  async setDone(q, i) {
    const x = await getItem(q, i.id, ['action']);
    const [a] = await q('select status, waiting_for, project_id from action where item_id = $1', [x.id]);
    if (i.done) {
      if (a.status === 'feita') return { message: 'Ação já concluída.' };
      await q("update action set status = 'feita', done_at = now(), waiting_for = null where item_id = $1", [x.id]);
      return { message: 'Ação concluída.', undo: { name: 'setDone', input: { id: x.id, done: false, status: a.status, waiting_for: a.waiting_for } } };
    }
    if (a.status === 'feita') await requireOpenProject(q, a.project_id);
    const status = oneOf(i.status ?? 'proxima', ACTION_STATUS.slice(0, 4), 'Situação');
    const waiting = status === 'aguardando' ? text(i.waiting_for, 'quem ou o que você aguarda', { required: true }) : null;
    await q('update action set status = $2, done_at = null, waiting_for = $3 where item_id = $1', [x.id, status, waiting]);
    return { message: 'Ação reaberta.', undo: { name: 'setDone', input: { id: x.id, done: true } } };
  },

  async archive(q, i) {
    const x = await getItem(q, i.id);
    if (x.type === 'project') await requireNoOpenActions(q, x.id, 'arquivar o projeto');
    await q('update item set archived_at = now() where id = $1 and archived_at is null', [x.id]);
    return { message: 'Arquivado.', undo: { name: 'unarchive', input: { id: x.id } } };
  },
  async unarchive(q, i) {
    const x = await getItem(q, i.id);
    if (x.type === 'action') {
      const [a] = await q('select status, project_id from action where item_id = $1', [x.id]);
      if (a.status !== 'feita') await requireOpenProject(q, a.project_id);
    }
    await q('update item set archived_at = null where id = $1', [x.id]);
    // Uma captura arquivada volta para a Entrada quando não gerou nenhum item
    if (x.type === 'capture') {
      await q(`update capture set processed_at = null where item_id = $1
               and not exists (select 1 from link where from_id = $1 and relation = 'originou')`, [x.id]);
    }
    return { message: 'Restaurado.', id: x.id };
  },

  // Leva ao arquivo, de uma vez, ações feitas e projetos concluídos
  async archiveDone(q, i) {
    if (!Array.isArray(i.ids) || !i.ids.length || i.ids.length > 5000) fail('Escolha o que arquivar.');
    const ids = [...new Set(i.ids.map(k => id(k)))];
    const done = (await q(`update item set archived_at = now() where id in (select value from json_each($1)) and archived_at is null
      and (id in (select item_id from action where status = 'feita') or id in (select item_id from project p where status = 'concluido'
        and not exists (select 1 from action a join item t on t.id = a.item_id where a.project_id = p.item_id and a.status <> 'feita' and t.archived_at is null)))
      returning id`, [ids])).map(r => r.id);
    if (!done.length) fail('Nada para arquivar. Atualize a página.');
    return { message: done.length === 1 ? '1 item arquivado.' : `${done.length} itens arquivados.`, undo: { name: 'unarchiveMany', input: { ids: done } } };
  },
  async unarchiveMany(q, i) {
    if (!Array.isArray(i.ids) || i.ids.length > 5000) fail('Não foi possível desfazer.');
    for (const k of i.ids) await commands.unarchive(q, { id: k });
    return { message: 'De volta às listas.' };
  },

  async link(q, i) {
    const a = await getItem(q, i.from_id), b = await getItem(q, i.to_id);
    if (a.id === b.id) fail('Escolha outro item para ligar.');
    if (a.archived_at || b.archived_at) fail('Restaure o item arquivado antes de criar a ligação.');
    const relation = oneOf(i.relation, RELATIONS, 'Relação');
    if (relation === 'relacionado' || relation === 'contradiz') {
      const [dup] = await q('select 1 from link where from_id = $1 and to_id = $2 and relation = $3', [b.id, a.id, relation]);
      if (dup) fail('Essa ligação já existe.');
    }
    const [l] = await connect(q, a.id, b.id, relation);
    if (!l) fail('Essa ligação já existe.');
    return { message: 'Ligação criada.', id: a.id, undo: { name: 'unlink', input: { id: l.id } } };
  },
  // Muda o tipo ou o sentido de uma ligação, sem trocar os itens ligados
  async relink(q, i) {
    const [l] = await q('select * from link where id = $1', [id(i.id, 'Ligação')]);
    if (!l) fail('Essa ligação não existe mais.');
    const relation = oneOf(i.relation, RELATIONS, 'Relação');
    if (l.relation === 'originou') fail('A origem de um item é preservada e não pode ser alterada.');
    const same = i.from_id === l.from_id && i.to_id === l.to_id, flipped = i.from_id === l.to_id && i.to_id === l.from_id;
    if (!same && !flipped) fail('Para ligar outros itens, crie uma nova ligação.');
    const mutual = relation === 'relacionado' || relation === 'contradiz';
    const [dup] = await q(`select 1 from link where id <> $1 and relation = $4
      and ((from_id = $2 and to_id = $3) or ($5 and from_id = $3 and to_id = $2))`, [l.id, i.from_id, i.to_id, relation, mutual]);
    if (dup) fail('Essa ligação já existe.');
    await q('update link set from_id = $2, to_id = $3, relation = $4 where id = $1', [l.id, i.from_id, i.to_id, relation]);
    return { message: 'Ligação alterada.', undo: { name: 'relink', input: { id: l.id, from_id: l.from_id, to_id: l.to_id, relation: l.relation } } };
  },
  async unlink(q, i) {
    const [l] = await q('select * from link where id = $1', [id(i.id, 'Ligação')]);
    if (!l) fail('Essa ligação não existe mais.');
    if (l.relation === 'originou') fail('A origem de um item é preservada e não pode ser desligada.');
    await q('delete from link where id = $1', [l.id]);
    return { message: 'Ligação removida.', undo: { name: 'link', input: { from_id: l.from_id, to_id: l.to_id, relation: l.relation } } };
  },

  // Exclusão definitiva: item arquivado, sem dependentes, com o título digitado pelo operador.
  // O histórico do item sai junto. A captura de origem é outro registro: vai para o Arquivo, onde pode ser excluída também.
  async destroy(q, i) {
    const x = await getItem(q, i.id);
    if (!x.archived_at) fail('Arquive o item antes de excluir.');
    if (i.confirm !== x.title) fail('O texto digitado não corresponde ao título do item.');
    const [{ n }] = await q(`select (select count(*) from action where project_id = $1 or area_id = $1)
                                  + (select count(*) from project where area_id = $1) as n`, [x.id]);
    if (Number(n)) fail('Outros itens ainda pertencem a este. Mova-os ou exclua-os antes.');
    await q('select confirm_delete($1)', [x.id]);
    const origin = await q(`update item as c set archived_at = now() where c.type = 'capture' and c.archived_at is null
      and exists (select 1 from link where from_id = c.id and to_id = $1 and relation = 'originou')
      and not exists (select 1 from link where from_id = c.id and to_id <> $1 and relation = 'originou') returning id`, [x.id]);
    await q('delete from link where from_id = $1 or to_id = $1', [x.id]);
    await q('delete from item where id = $1', [x.id]);
    await purgeHistory(q);
    return { message: origin.length ? 'Excluído definitivamente. A captura que deu origem a ele está no Arquivo, caso queira excluí-la também.' : 'Excluído definitivamente.' };
  },
};

export async function run(db, name, input) {
  if (!Object.hasOwn(commands, name)) fail('Comando desconhecido.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Dados inválidos.');
  return db.tx(q => commands[name](q, input));
}

// ---------- leitura ----------
export async function readState(db) {
  const [items, links] = await Promise.all([
    db.query(`select i.id, i.type, i.title, i.body, i.sphere, i.created_at, i.updated_at, i.archived_at,
        c.original_text, c.captured_at, c.processed_at,
        coalesce(a.status, p.status) as status, a.priority, a.energy, a.minutes, a.contexts, a.waiting_for, a.done_at,
        a.do_on, coalesce(a.due_on, p.due_on) as due_on,
        a.project_id, coalesce(a.area_id, p.area_id) as area_id, p.outcome, r.standard
      from item i left join capture c on c.item_id = i.id left join action a on a.item_id = i.id
        left join project p on p.item_id = i.id left join area r on r.item_id = i.id
      order by i.created_at, i.id`),
    db.query('select id, from_id, to_id, relation from link order by created_at, id'),
  ]);
  for (const i of items) {
    i.contexts = JSON.parse(i.contexts);
    for (const f of ['created_at', 'updated_at', 'archived_at', 'captured_at', 'processed_at', 'done_at']) i[f] = instant(i[f]);
  }
  return { items, links };
}

export async function search(db, raw) {
  const words = text(raw, 'Busca', { max: 200 }).split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length) return [];
  const like = words.map(w => '%' + w.replace(/[\\%_]/g, '\\$&') + '%');
  // Cada palavra pode aparecer inteira, em parte ou em outra flexão (livro, livros)
  const all = words.map((_, n) => `(plain(doc) like plain($${n + 1}) escape '\\' or has_words(doc, $${n + 1 + words.length}))`).join(' and ');
  return (await db.query(`
    select id from (
      select i.id, i.title, i.updated_at, concat_ws(' ', i.title, i.body, c.original_text, p.outcome, a.waiting_for) as doc
      from item i left join capture c on c.item_id = i.id left join project p on p.item_id = i.id left join action a on a.item_id = i.id
      where i.archived_at is null) d
    where ${all}
    order by (plain(title) like plain($1) escape '\\') desc, updated_at desc limit 100`, [...like, ...words])).map(r => r.id);
}
