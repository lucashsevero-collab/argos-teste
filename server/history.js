// Histórico de um item, lido do registro técnico que só aceita acréscimos.
// Alterações da mesma gravação têm o mesmo horário e formam uma única entrada.
import { asJson } from './esquema.js';

const FIELDS = {
  item: ['title', 'body', 'sphere', 'archived_at'], area: ['standard'],
  project: ['outcome', 'status', 'due_on', 'area_id'],
  action: ['status', 'waiting_for', 'do_on', 'due_on', 'minutes', 'energy', 'priority', 'contexts', 'project_id', 'area_id'],
};
// Horário na forma que as telas usam
export const instant = t => t && new Date(t).toISOString();
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export async function readHistory(q, id) {
  const rows = (await q(`select id, table_name, before, after, changed_at from change_log
    where row_id = $1 or (table_name = 'link' and $1 in (before ->> 'from_id', before ->> 'to_id')) order by id desc`, [id]))
    .map(r => ({ ...r, before: JSON.parse(r.before), after: JSON.parse(r.after) }));
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.changed_at)) groups.set(r.changed_at, { at: instant(r.changed_at), change: null, fields: [], links: [] });
    const g = groups.get(r.changed_at);
    if (r.table_name === 'link') { g.links.push({ before: r.before, after: r.after }); continue; }
    const changed = (FIELDS[r.table_name] ?? []).filter(f => !same(r.before[f], r.after?.[f])).map(f => ({ field: f, before: r.before[f] ?? null, after: r.after?.[f] ?? null }));
    g.fields.push(...changed);
    g.change = r.id; // a ordem é decrescente: fica o primeiro registro da gravação
  }
  return [...groups.values()].filter(g => g.fields.length || g.links.length)
    .map(g => ({ ...g, revertible: g.fields.some(f => f.field !== 'archived_at') }));
}

// Conteúdo do item imediatamente antes da alteração indicada
export async function versionBefore(q, item, change) {
  const out = {};
  for (const table of ['item', item.type].filter(t => FIELDS[t])) {
    const [old] = await q('select before as row from change_log where row_id = $1 and table_name = $2 and id >= $3 order by id limit 1', [item.id, table, change]);
    const [now] = old ? [old] : await q(`select ${asJson(table)} as row from ${table} where ${table === 'item' ? 'id' : 'item_id'} = $1`, [item.id]);
    const row = JSON.parse(now.row);
    for (const f of FIELDS[table]) out[f] = row[f];
  }
  return out;
}
