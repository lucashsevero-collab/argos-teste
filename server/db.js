// Acesso ao banco. O restante do sistema usa somente query() e tx(),
// para que o PGlite possa ser trocado por um PostgreSQL hospedado.
import { PGlite } from '../pglite.js';
import { readdir, readFile } from '../node.js';

const MIGRATIONS = new URL('./migrations/', import.meta.url);

const wrap = (pg, schemaVersion) => ({
  schemaVersion,
  query: async (sql, params) => (await pg.query(sql, params)).rows,
  // fn recebe query(), com a mesma forma, dentro de uma transação
  tx: fn => pg.transaction(t => fn(async (sql, params) => (await t.query(sql, params)).rows)),
  close: () => pg.close(),
});

// Abre um banco em disco, de versão anterior, sem alterar o esquema
export async function openRaw(dataDir) {
  const pg = new PGlite(dataDir); await pg.waitReady;
  const names = await pg.query('select max(name) as name from schema_migration').catch(() => ({ rows: [{}] }));
  return wrap(pg, names.rows[0].name);
}

// Banco em memória, com o esquema atual
export async function openDb() {
  const pg = new PGlite();
  await pg.waitReady;
  await pg.exec('create table if not exists schema_migration (name text primary key, applied_at timestamptz not null default now())');
  const applied = new Set((await pg.query('select name from schema_migration')).rows.map(r => r.name));
  const files = (await readdir(MIGRATIONS)).filter(f => f.endsWith('.sql')).sort();
  for (const name of files) {
    if (applied.has(name)) continue;
    const sql = await readFile(new URL(name, MIGRATIONS), 'utf8');
    await pg.transaction(async t => {
      await t.exec(sql);
      await t.query('insert into schema_migration (name) values ($1)', [name]);
    });
  }
  return wrap(pg, files.at(-1));
}
