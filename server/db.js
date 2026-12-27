// Acesso ao banco: SQLite, inteiro na memória. O restante do sistema usa somente query() e tx().
// Os parâmetros são $1, $2...; listas entram como JSON, e os valores saem como o SQLite os guarda.
import sqlite3InitModule from '../sqlite.js';
import { CREATE, SCHEMA } from './esquema.js';
import { stem } from './radical.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?[+-]\d\d:\d\d$/;
const plain = t => t.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
const words = t => t.toLowerCase().normalize('NFC').match(/[\p{L}\p{N}]+/gu) ?? [];
const isTextList = t => { try { const v = JSON.parse(t); return Array.isArray(v) && v.every(x => typeof x === 'string'); } catch { return false; } };

export async function openDb() {
  // Um SQLite novo a cada abertura, para que a memória dele possa ser limpa inteira ao fechar
  const { config, oo1, wasm } = await sqlite3InitModule();
  config.warn = () => {}; // os erros já chegam como exceção; sem isso, cada recusa também iria para o console
  const lite = new oo1.DB(':memory:');

  let last = 0, moment = null, confirmed = null; // horário e confirmação de exclusão valem para uma transação
  // Uma gravação tem um só horário, sempre posterior ao da anterior. Sem zeros à direita, como nas cópias existentes
  const now = () => { moment ??= new Date(last = Math.max(Date.now(), last + 1)).toISOString().replace(/\.?0*Z$/, '+00:00'); return moment; };
  const stems = new Map(), root = w => { if (!stems.has(w)) stems.set(w, stem(w)); return stems.get(w); };
  // Todas as palavras procuradas aparecem no texto, mesmo em outra flexão?
  const matches = (doc, wanted) => { const w = words(wanted).map(root).filter(Boolean); if (!w.length) return 0; const has = new Set(words(doc).map(root)); return +w.every(x => has.has(x)); };

  const define = (name, arity, fn, fixed = true) => lite.createFunction({ name, arity, deterministic: fixed, xFunc: (_, ...a) => fn(...a) });
  define('now', 0, now, false);
  define('new_id', 0, () => crypto.randomUUID(), false);
  define('confirm_delete', 1, id => { confirmed = id; return null; }, false);
  define('confirmed_delete', 0, () => confirmed, false);
  define('is_uuid', 1, v => +UUID.test(v));
  define('is_time', 1, v => +(TIME.test(v) && !Number.isNaN(Date.parse(v))));
  define('is_text_list', 1, v => +isTextList(v));
  define('plain', 1, v => plain(v ?? ''));
  define('has_words', 2, (doc, wanted) => matches(doc ?? '', wanted));

  const exec = (sql, params = []) => lite.exec({
    sql, rowMode: 'object', returnValue: 'resultRows',
    bind: params.length ? Object.fromEntries(params.map((v, n) => [`$${n + 1}`, Array.isArray(v) ? JSON.stringify(v) : v ?? null])) : undefined,
  });
  exec('pragma foreign_keys = on'); exec(CREATE);

  // Uma transação ou leitura por vez: ninguém lê o que ainda não foi confirmado
  let queue = Promise.resolve();
  const alone = fn => { const r = queue.then(fn); queue = r.catch(() => {}); return r; };
  return {
    schemaVersion: SCHEMA,
    query: (sql, params) => alone(() => { moment = confirmed = null; return exec(sql, params); }),
    // fn recebe query(), com a mesma forma, dentro de uma transação
    tx: fn => alone(async () => {
      moment = confirmed = null; exec('begin');
      try { const r = await fn(async (sql, params) => exec(sql, params)); exec('commit'); return r; } catch (e) { exec('rollback'); throw e; } finally { confirmed = null; }
    }),
    close: () => alone(() => { lite.close(); wasm.heap8u().fill(0); stems.clear(); }),
  };
}
