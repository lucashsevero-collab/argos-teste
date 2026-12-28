// Conteúdo das cópias: montagem, conferência, restauração e leitura em Markdown.
// A criptografia e os arquivos em disco ficam em cifra.js e cofre.js.
import { createHash } from '../node.js';
import { purgeHistory, UserError } from './commands.js';
import { asJson, fromJson, RECREATE, TABLES } from './esquema.js';

// Limites para arquivos trazidos de fora. O cofre e as cópias internas deste aparelho sempre abrem
const MB = 1024 * 1024;
export const LIMIT = { file: 25 * MB, content: 100 * MB };
export const tooLarge = () => new UserError('Este arquivo é grande demais para uma cópia do ARGOS: o limite é de 25 MB, ou 100 MB depois de aberto. Nada foi alterado.');
const FORMAT = 'argos-backup';
const VERSION = 1;
// Esquemas cujas tabelas copiadas são iguais às atuais
const COMPATIBLE = ['001_inicial.sql', '002_retencao.sql'];

// Texto canônico: a soma não depende da ordem das chaves no arquivo
const canon = v => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']'
  : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}'
  : JSON.stringify(v);
const digest = tables => createHash('sha256').update(canon(tables)).digest('hex');
// Para comparar conteúdos sem depender da ordem dos registros
export const sameContent = (a, b) => TABLES.every(t => { const [x, y] = [a[t], b[t]].map(l => l.map(canon).sort()); return x.length === y.length && x.every((r, n) => r === y[n]); });
export const dump = async q => {
  const out = {};
  for (const t of TABLES) out[t] = (await q(`select ${asJson(t)} as j from ${t} order by j`)).map(r => JSON.parse(r.j));
  return out;
};
const counts = tables => Object.fromEntries(TABLES.map(t => [t, tables[t].length]));

// Gravação no cofre: o mesmo conteúdo, já em texto e sem soma própria, porque a criptografia autentica o arquivo inteiro
export async function snapshotText(q, schema) {
  const parts = [];
  for (const t of TABLES) parts.push(`"${t}":${(await q(`select json_group_array(json(${asJson(t)})) as j from ${t}`))[0].j}`);
  return `{"format":"${FORMAT}","version":${VERSION},"schema":${JSON.stringify(schema)},"exported_at":"${new Date().toISOString()}","tables":{${parts.join(',')}}}`;
}
// Completa a cópia lida do cofre, para passar pela mesma conferência das demais
export const withSum = b => (!b || b.sha256 || !TABLES.every(t => Array.isArray(b.tables?.[t])) ? b : { ...b, counts: counts(b.tables), sha256: digest(b.tables) });
export async function snapshot(q, schema) {
  const tables = await dump(q);
  return { format: FORMAT, version: VERSION, schema, exported_at: new Date().toISOString(),
    counts: counts(tables), sha256: digest(tables), tables };
}
export const exportBackup = db => db.tx(q => snapshot(q, db.schemaVersion));

// Confere a cópia sem gravar nada
export function checkBackup(db, b) {
  if (!b || b.format !== FORMAT) throw new UserError('Este arquivo não é uma cópia do ARGOS.');
  if (b.version !== VERSION || !COMPATIBLE.includes(b.schema)) throw new UserError('Esta cópia foi feita por outra versão do ARGOS e não pode ser restaurada aqui.');
  if (!b.tables || TABLES.some(t => !Array.isArray(b.tables[t])) || Object.keys(b.tables).length !== TABLES.length) throw new UserError('A cópia está incompleta.');
  if (digest(b.tables) !== b.sha256) throw new UserError('A cópia foi alterada ou está danificada. Nada foi restaurado.');
  return { exported_at: b.exported_at, counts: counts(b.tables) };
}

export async function restoreBackup(db, b) {
  checkBackup(db, b);
  try {
    await db.tx(async q => {
      await q(RECREATE);
      for (const t of TABLES) await q(fromJson(t), [b.tables[t]]);
      if (!sameContent(await dump(q), b.tables)) throw new UserError('A conferência após a restauração falhou. Nada foi alterado.');
      await purgeHistory(q); // cópias antigas podem trazer histórico de registros já excluídos
    });
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError('A cópia contém dados inválidos. Nada foi alterado.');
  }
  return counts(b.tables);
}

export async function exportMarkdown(db) {
  const items = await db.query(`select i.*, c.original_text, p.outcome, coalesce(a.status, p.status) as status
    from item i left join capture c on c.item_id = i.id left join project p on p.item_id = i.id left join action a on a.item_id = i.id
    order by i.type, i.title, i.id`);
  const links = await db.query('select * from link');
  const title = new Map(items.map(i => [i.id, i.title.replace(/\s+/g, ' ')]));
  const names = { area: 'Áreas', project: 'Projetos', action: 'Ações', note: 'Notas', resource: 'Recursos', capture: 'Capturas' };
  const rel = { relacionado: 'relacionado a', originou: 'deu origem a', apoia: 'apoia', aprendizado_de: 'aprendizado de', contradiz: 'contradiz' };
  let out = `# ARGOS\n\nExportado em ${new Date().toISOString()}\n`;
  for (const [type, name] of Object.entries(names)) {
    const list = items.filter(i => i.type === type);
    if (!list.length) continue;
    out += `\n## ${name}\n`;
    for (const i of list) {
      out += `\n### ${title.get(i.id)}\n\n`;
      const meta = [i.status && `Situação: ${i.status}`, `Esfera: ${i.sphere}`, i.archived_at && 'Arquivado'].filter(Boolean);
      out += meta.join('; ') + '\n';
      if (i.outcome) out += `\nResultado desejado: ${i.outcome}\n`;
      if (i.body) out += `\n${i.body}\n`;
      if (i.original_text) out += `\n> Captura original: ${i.original_text.replace(/\n/g, '\n> ')}\n`;
      const mine = links.filter(l => l.from_id === i.id);
      if (mine.length) out += '\n' + mine.map(l => `- ${rel[l.relation]}: ${title.get(l.to_id)}`).join('\n') + '\n';
    }
  }
  return out;
}
