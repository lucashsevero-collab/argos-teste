// Cofre: os dados ficam em disco somente em um arquivo criptografado (dados/cofre.argos).
// O banco funciona na memória e só existe enquanto alguém está com o acesso aberto.
// Cada gravação só é confirmada depois que o arquivo novo está completo no disco.
import { scrypt, timingSafeEqual } from '../node.js';
import { mkdir, open, readdir, readFile, rename, rm, stat, unlink, writeFile } from '../node.js';
import { join } from '../node.js';
import { promisify } from '../node.js';
import { dump, restoreBackup, sameContent, snapshot, snapshotText, withSum } from './backup.js';
import { isSealed, newKeys, seal, unlockKey, unseal } from './cifra.js';
import { UserError } from './commands.js';
import { openDb, openRaw } from './db.js';

const DAYS = 7; // cópias automáticas e anteriores à restauração: sete dias corridos
const DAY = 86400_000;
const COPY = /^(?:diaria-(\d{4}-\d\d-\d\d)(?:T[\d-]+Z)?|antes-de-restaurar-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z)\.(?:argos|json)$/;
export const localDay = (d = new Date()) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
const exists = f => stat(f).then(() => true, () => false);

// A versão anterior só é trocada quando a nova está completa e entregue ao disco
async function replace(file, text) {
  const f = await open(file + '.tmp', 'w', 0o600);
  try { await f.writeFile(text); await f.sync(); } finally { await f.close(); }
  for (let n = 0; ; n++) { // no Windows, um antivírus pode segurar o arquivo por instantes
    try { return await rename(file + '.tmp', file); } catch (e) { if (n >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e; await new Promise(r => setTimeout(r, 50 * 2 ** n)); }
  }
}

// Fora do prazo? A cópia do dia conta o próprio dia; a anterior à restauração conta a partir da hora em que foi feita
export function expired(name, now = new Date()) {
  const m = COPY.exec(name); if (!m) return false;
  if (m[1]) return m[1] <= localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - DAYS));
  return now - new Date(`${m[2]}T${m[3]}:${m[4]}:${m[5]}.${m[6]}Z`) >= DAYS * DAY;
}

// Sem pasta, tudo fica na memória (usado nos testes)
export async function openVault(dir = null) {
  const at = (...p) => join(dir, ...p);
  const file = dir && at('cofre.argos'), copies = dir && at('copias'), oldDb = dir && at('banco'), marker = dir && at('migracao-em-curso');
  let text = file ? await readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; }) : null;
  let base = null, db = null, keys = null, username = null, old = null;

  // Dados do incremento 3 ou anterior, ainda sem criptografia
  if (dir && !text && await exists(oldDb)) {
    const pg = await openRaw(oldDb);
    const [account] = await pg.query("select * from account").catch(() => []);
    if (account) old = { pg, account }; else await pg.close();
  }

  if (dir && text && await exists(oldDb) && !await exists(marker)) console.warn(`Atenção: a pasta ${oldDb} guarda dados de uma versão antiga, sem criptografia, e não está em uso. Confira e apague.`);

  // Abrir, fechar, trocar a chave e copiar acontecem um de cada vez
  let queue = Promise.resolve();
  const alone = fn => { const r = queue.then(fn); queue = r.catch(() => {}); return r; };

  async function write(q, using = keys) {
    const next = await seal(using, `{"username":${JSON.stringify(username)},"backup":${await snapshotText(q, base.schemaVersion)}}`);
    if (file) await replace(file, next);
    text = next; keys = using;
  }
  async function start(content, using) {
    const mem = await openDb();
    try { if (content.backup) await restoreBackup(mem, withSum(content.backup)); } catch (e) { await mem.close(); throw e; }
    base = mem; keys = using; username = content.username;
    db = {
      schemaVersion: mem.schemaVersion,
      query: mem.query, // somente leitura: toda gravação passa por tx()
      tx: fn => mem.tx(async q => {
        const r = await fn(q);
        const [{ changed }] = await q('select pg_current_xact_id_if_assigned() is not null as changed');
        if (changed) await write(q);
        return r;
      }),
    };
  }
  async function stop() {
    const mem = base; base = db = keys = username = null;
    await mem?.close().catch(() => {});
  }
  const parse = t => { try { const f = JSON.parse(t); return isSealed(f) ? f : null; } catch { return null; } };
  const damaged = () => new UserError('O arquivo dos dados está danificado e não pôde ser aberto. Nada foi alterado. Toque em "Recuperar de uma cópia".');
  const sameName = (a, b) => String(a ?? '').trim().toLowerCase() === b.toLowerCase();

  async function openWith(secret, slot, name) {
    const f = parse(text); if (!f) throw damaged();
    const k = await unlockKey(f, secret, [slot]); if (!k) return false;
    let content; try { content = await unseal(f, k.key); } catch { throw damaged(); }
    if (name !== undefined && !sameName(name, content.username)) return false;
    if (!base) { await start(content, { key: k.key, slots: f.keys }); await finishMigration(); }
    return true;
  }
  async function rekey(password) {
    const { code, ...next } = await newKeys(password), before = keys;
    await base.tx(q => write(q, next));
    // As cópias guardadas passam para a chave nova: a senha antiga deixa de abrir qualquer arquivo daqui
    if (before) for (const n of await listCopies()) {
      const f = parse(await readFile(at('copias', n), 'utf8'));
      const content = f && await unseal(f, before.key).catch(() => null);
      if (content) await replace(at('copias', n), await seal(next, JSON.stringify(content), f.saved_at));
    }
    return code;
  }
  const listCopies = async () => (dir ? (await readdir(copies).catch(() => [])).filter(n => COPY.test(n)) : []);

  // ---------- passagem dos dados antigos ----------
  async function legacyPassword(password) {
    const [salt, key] = old.account.password_hash.split(':').map(h => Buffer.from(h, 'hex'));
    return timingSafeEqual(await promisify(scrypt)(password, salt, 64, { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }), key);
  }
  async function migrate(password) {
    const backup = await old.pg.tx(q => snapshot(q, old.pg.schemaVersion));
    await start({ backup, username: old.account.username }, null);
    let code;
    try {
      await writeFile(marker, '');
      code = await rekey(password);
      // Só apaga o que estava aberto depois de reler o arquivo criptografado e conferir o conteúdo
      const f = parse(await readFile(file, 'utf8')), k = f && await unlockKey(f, password, ['senha']);
      const again = k && await unseal(f, k.key), now = again && await base.tx(dump);
      if (!again || !sameContent(again.backup.tables, now)) throw new Error('a conferência falhou');
    } catch (e) {
      await stop(); text = null; await rm(file, { force: true }); await rm(marker, { force: true });
      console.error('A criptografia dos dados não foi concluída:', e.message);
      throw new UserError('Não foi possível criptografar os dados. Eles continuam como estavam. Verifique o espaço em disco e tente de novo.');
    }
    await old.pg.close(); old = null;
    await finishMigration();
    return code;
  }
  async function finishMigration() {
    if (!dir || !await exists(marker)) return;
    for (const n of (await listCopies()).filter(n => n.endsWith('.json'))) {
      const backup = await readFile(at('copias', n), 'utf8').then(JSON.parse).catch(() => null);
      if (backup?.format !== 'argos-backup') continue; // ilegível: sai pelo prazo
      await replace(at('copias', n.replace(/json$/, 'argos')), await seal(keys, JSON.stringify({ username, backup }), backup.exported_at));
      await unlink(at('copias', n));
    }
    await rm(oldDb, { recursive: true, force: true, maxRetries: 5 });
    await rm(marker, { force: true });
  }

  // ---------- cópias automáticas ----------
  const refresh = async () => {
    if (!dir || !base) return false;
    await mkdir(copies, { recursive: true, mode: 0o700 });
    const day = at('copias', `diaria-${localDay()}.argos`), now = text;
    const fresh = await readFile(day, 'utf8').catch(() => null) !== now;
    if (fresh) await replace(day, now);
    // O prazo só é aplicado com o cofre aberto e a cópia de hoje completa
    for (const n of await readdir(copies)) if (expired(n) || n.endsWith('.tmp')) await unlink(at('copias', n));
    return fresh;
  };

  return {
    get db() { if (!db) throw Object.assign(new Error('Entre novamente para continuar.'), { status: 401 }); return db; },
    get isOpen() { return !!db; },
    get exists() { return !!(text || old); },
    get legacy() { return !!old; },
    create: (name, password) => alone(async () => {
      if (text || old) throw new UserError('A conta já foi criada. Entre com sua senha.');
      await start({ username: name }, null);
      try { return await rekey(password); } catch (e) { await stop(); throw e; }
    }),
    // Devolve null se o nome ou a senha não conferem
    unlock: (name, password) => alone(async () => {
      if (typeof password !== 'string' || !password || password.length > 200) return null;
      if (old) return sameName(name, old.account.username) && await legacyPassword(password) ? { code: await migrate(password) } : null;
      return text && await openWith(password, 'senha', name) ? {} : null;
    }),
    check: password => alone(async () => !!await unlockKey(parse(text), password, ['senha'])),
    recover: (code, next) => alone(async () => (text && await openWith(code, 'codigo') ? { code: await rekey(next) } : null)),
    changePassword: next => alone(() => rekey(next)),
    lock: () => alone(async () => { if (base) { await refresh().catch(e => console.error('A cópia automática falhou:', e.message)); await stop(); } }),
    close: async () => { await old?.pg.close(); },
    // O arquivo atual já é uma cópia completa e criptografada
    file: () => text,
    // Aceita cópias criptografadas (com a chave atual ou com o segredo da época) e as antigas, abertas
    async openCopy(f, secret) {
      if (!isSealed(f)) return f;
      const bad = () => new UserError('A cópia foi alterada ou está danificada. Nada foi restaurado.');
      try { return withSum((await unseal(f, keys.key)).backup); } catch { /* feita com outra chave, ou danificada */ }
      if (!secret) return null;
      const k = await unlockKey(f, secret).catch(() => null);
      if (!k) throw new UserError('A senha ou o código não abre esta cópia.');
      try { return withSum((await unseal(f, k.key)).backup); } catch { throw bad(); }
    },
    // Diz se havia algo novo para copiar
    refreshCopy: () => alone(refresh),
    copyBeforeRestore: () => alone(async () => {
      if (!dir) return;
      await mkdir(copies, { recursive: true, mode: 0o700 });
      await replace(at('copias', `antes-de-restaurar-${new Date().toISOString().replace(/[:.]/g, '-')}.argos`), text);
    }),
  };
}
