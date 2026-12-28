// Cofre: os dados ficam em disco somente em um arquivo criptografado (dados/cofre.argos).
// O banco funciona na memória e só existe enquanto alguém está com o acesso aberto.
// Cada gravação só é confirmada depois que o arquivo novo está completo no disco.
import { mkdir, open, readdir, readFile, rename, rm, stat, unlink } from '../node.js';
import { join } from '../node.js';
import { LIMIT, restoreBackup, snapshotText, tooLarge, withSum } from './backup.js';
import { isSealed, newKeys, seal, unlockKey, unseal } from './cifra.js';
import { UserError } from './commands.js';
import { openDb } from './db.js';

const DAYS = 7; // cópias automáticas e anteriores à restauração: sete dias corridos
const DAY = 86400_000;
const STAGED = '.nova'; // cópia já recifrada, à espera da troca da senha
const COPY = /^(?:diaria-(\d{4}-\d\d-\d\d)(?:T[\d-]+Z)?|antes-de-restaurar-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z)\.(?:argos|json)$/;
export const localDay = (d = new Date()) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
const exists = f => stat(f).then(() => true, () => false);

// A versão anterior só é trocada quando a nova está completa e entregue ao disco
async function replace(file, text) { await store(file + '.tmp', text); await move(file + '.tmp', file); }
async function store(file, text) {
  const f = await open(file, 'w', 0o600);
  try { await f.writeFile(text); await f.sync(); } finally { await f.close(); }
}
async function move(from, to) {
  for (let n = 0; ; n++) { // no Windows, um antivírus pode segurar o arquivo por instantes
    try { return await rename(from, to); } catch (e) { if (n >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e; await new Promise(r => setTimeout(r, 50 * 2 ** n)); }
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
  let base = null, db = null, keys = null, username = null, size = 0; // size: tamanho do conteúdo aberto

  // Dados do incremento 3 ou anterior, em PostgreSQL e sem criptografia: só o incremento 4 sabe lê-los
  const old = !!dir && !text && await exists(oldDb);
  if (dir && text && await exists(oldDb) && !await exists(marker)) console.warn(`Atenção: a pasta ${oldDb} guarda dados de uma versão antiga, sem criptografia, e não está em uso. Confira e apague.`);

  // Abrir, fechar, trocar a chave e copiar acontecem um de cada vez
  let queue = Promise.resolve();
  const alone = fn => { const r = queue.then(fn); queue = r.catch(() => {}); return r; };

  async function write(q, using = keys) {
    const plain = `{"username":${JSON.stringify(username)},"backup":${await snapshotText(q, base.schemaVersion)}}`, next = await seal(using, plain);
    if (file) await replace(file, next);
    text = next; keys = using; size = plain.length;
  }
  async function start(content, using) {
    const mem = await openDb();
    try { if (content.backup) await restoreBackup(mem, withSum(content.backup)); } catch (e) { await mem.close(); throw e; }
    base = mem; keys = using; username = content.username; size = JSON.stringify(content).length;
    db = {
      schemaVersion: mem.schemaVersion,
      query: mem.query, // somente leitura: toda gravação passa por tx()
      tx: fn => mem.tx(async q => {
        // Conta registros alterados e tabelas recriadas (na restauração)
        const mark = async () => (await q('select total_changes() as n, schema_version as v from pragma_schema_version'))[0];
        const before = await mark(), r = await fn(q), after = await mark();
        if (after.n !== before.n || after.v !== before.v) await write(q);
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
    if (!base) { await start(content, { key: k.key, slots: f.keys }); await finishMigration(); await finishRekey(); }
    return true;
  }
  // Troca a chave em três tempos: prepara ao lado as cópias recifradas, troca o cofre e só então troca as cópias.
  // Falha antes da troca do cofre: nada mudou. Falha depois: a troca vale, e o que faltou é concluído em finishRekey().
  // insist: na recuperação pelo código, a troca segue mesmo sem conseguir listar as cópias, para não deixar ninguém sem acesso
  async function rekey(password, insist = false) {
    const { code, ...next } = await newKeys(password), before = keys, turn = crypto.randomUUID().slice(0, 8), made = [];
    const list = before ? await copiesAndStaged().catch(() => { if (insist) return []; throw new UserError('A pasta das cópias internas não pôde ser lida. A senha não foi trocada. Tente de novo.'); }) : [];
    try {
      for (const { name, staged } of list) {
        // Se uma troca anterior ficou pendente, o conteúdo vem da preparada que ainda espera por esta cópia
        let found = null; for (const n of [name, ...staged]) if ((found = await readCopy(n, before.key))) break;
        if (!found) continue; // ilegível, ou de outra senha: fica como está e sai pelo prazo
        const n = `${name}.${turn}${STAGED}`; made.push(n); await store(at('copias', n), await seal(next, JSON.stringify(found.content), found.saved_at));
        if (!await readCopy(n, next.key)) throw new UserError('Uma cópia interna não foi gravada por inteiro. A senha não foi trocada. Tente de novo.');
      }
      await base.tx(q => write(q, next));
    } catch (e) {
      for (const n of made) await rm(at('copias', n), { force: true }).catch(() => {}); // o que restar sai na próxima abertura
      throw e;
    }
    await finishRekey(); return { code, ...await copiesState() };
  }
  const readCopy = async (name, key) => {
    const f = parse(await readFile(at('copias', name), 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; })), content = f && await unseal(f, key).catch(() => null);
    return content && { content, saved_at: f.saved_at };
  };
  // Cada cópia com as preparadas que esperam por ela. A cópia pode faltar, e a preparada ainda servir
  const targetOf = n => n.replace(/(\.[0-9a-f]{8})?\.nova$/, '');
  // Pasta que ainda não existe é pasta vazia. Pasta que não pôde ser lida é falha, e quem chama decide o que fazer
  const names = async () => (dir ? readdir(copies).catch(e => { if (e.code === 'ENOENT') return []; throw e; }) : []);
  async function copiesAndStaged() {
    const all = await names(), staged = all.filter(n => n.endsWith(STAGED) && COPY.test(targetOf(n)));
    return [...new Set([...all.filter(n => COPY.test(n)), ...staged.map(targetOf)])].map(name => ({ name, staged: staged.filter(n => targetOf(n) === name) }));
  }
  // As chaves no cabeçalho só dizem de quem é a cópia. Ela só está boa se o conteúdo inteiro abre e autentica com a chave do cofre
  async function condition(name) {
    let t; try { t = await readFile(at('copias', name), 'utf8'); } catch (e) { return e.code === 'ENOENT' ? 'ausente' : 'sem leitura'; }
    const f = parse(t); if (!f) return 'danificada';
    if (JSON.stringify(f.keys) !== JSON.stringify(parse(text)?.keys)) return 'outra chave';
    return unseal(f, keys.key).then(() => 'boa', () => 'danificada');
  }
  const firstGood = async list => { for (const n of list) if (await condition(n) === 'boa') return n; return null; };
  // Conclui a troca das cópias: entra a preparada íntegra, se a cópia não está boa. As demais só saem depois que a cópia estiver
  async function finishRekey() {
    for (const { name, staged } of await copiesAndStaged().catch(() => [])) { // sem a lista, nada muda: tenta de novo depois
      if (!staged.length) continue;
      try {
        const now = await condition(name); if (now === 'sem leitura') continue;
        if (now !== 'boa') {
          const good = await firstGood(staged); if (!good) continue;
          await move(at('copias', good), at('copias', name)); staged.splice(staged.indexOf(good), 1);
        }
        for (const n of staged) await unlink(at('copias', n));
      } catch { /* continua pendente: tenta de novo na próxima cópia do dia ou abertura */ }
    }
  }
  // pending: a troca será concluída. blocked: só abre com uma senha anterior, e a preparada não serve. foreign: feita com outra senha.
  // damaged: o conteúdo não autentica. unread: não pôde ser lida agora. unlisted: a pasta não pôde ser lida, e nada se sabe das cópias
  async function copiesState() {
    const r = { pending: 0, blocked: 0, foreign: 0, damaged: 0, unread: 0 };
    const list = await copiesAndStaged().catch(() => null); if (!list) return { ...r, unlisted: 1 };
    for (const { name, staged } of list) {
      const now = await condition(name); if (now === 'boa') continue;
      const all = []; for (const n of staged) all.push(await condition(n));
      r[now === 'sem leitura' ? 'unread' : all.includes('boa') ? 'pending' : all.includes('sem leitura') ? 'unread' : now === 'outra chave' ? (all.length ? 'blocked' : 'foreign') : 'damaged']++;
    }
    return r;
  }

  // ---------- passagem do incremento 3 para o 4, se foi interrompida no fim ----------
  async function finishMigration() {
    if (!dir || !await exists(marker)) return;
    // Só se dá por concluída depois de ver todas as cópias: sem ler a pasta ou um arquivo, algo sem criptografia poderia ficar para trás
    const open = await names().catch(() => null); if (!open) return;
    for (const n of open.filter(n => COPY.test(n) && n.endsWith('.json'))) {
      const raw = await readFile(at('copias', n), 'utf8').catch(() => null); if (raw === null) return;
      let backup = null; try { backup = JSON.parse(raw); } catch { /* tratado abaixo */ }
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
    await finishRekey();
    const day = at('copias', `diaria-${localDay()}.argos`), now = text;
    const fresh = await readFile(day, 'utf8').catch(() => null) !== now;
    if (fresh) await replace(day, now);
    // O prazo só é aplicado com o cofre aberto e a cópia de hoje completa
    for (const n of await readdir(copies)) if (expired(targetOf(n)) || n.endsWith('.tmp')) await unlink(at('copias', n));
    return fresh;
  };

  return {
    get db() { if (!db) throw Object.assign(new Error('Entre novamente para continuar.'), { status: 401 }); return db; },
    get isOpen() { return !!db; },
    get exists() { return !!(text || old); },
    create: (name, password) => alone(async () => {
      if (text || old) throw new UserError('A conta já foi criada. Entre com sua senha.');
      await start({ username: name }, null);
      try { return (await rekey(password)).code; } catch (e) { await stop(); throw e; }
    }),
    // Devolve null se o nome ou a senha não conferem
    unlock: (name, password) => alone(async () => {
      if (typeof password !== 'string' || !password || password.length > 200) return null;
      if (old) throw new UserError('Estes dados são de uma versão antiga do ARGOS. Abra-os uma vez no incremento 4, que os criptografa, e depois volte a esta versão. Nada foi alterado.');
      return text && await openWith(password, 'senha', name) ? {} : null;
    }),
    check: password => alone(async () => !!await unlockKey(parse(text), password, ['senha'])),
    recover: (code, next) => alone(async () => (text && await openWith(code, 'codigo') ? await rekey(next, true) : null)),
    changePassword: next => alone(() => rekey(next)),
    lock: () => alone(async () => { if (base) { await refresh().catch(e => console.error('A cópia automática falhou:', e.message)); await stop(); } }),
    // O arquivo atual já é uma cópia completa e criptografada
    file: () => text,
    // Metade do limite das cópias trazidas de fora: hora de avisar, antes que uma cópia exportada não possa voltar
    get isLarge() { return !!text && (text.length > LIMIT.file / 2 || size > LIMIT.content / 2); },
    // Erros seguidos de senha: só a conta e o horário, sem nada do que foi digitado
    loadAttempts: async () => (dir ? readFile(at('tentativas.json'), 'utf8').then(JSON.parse).catch(() => null) : null),
    saveAttempts: async c => { if (dir) await replace(at('tentativas.json'), JSON.stringify(c)); },
    // Aceita cópias criptografadas (com a chave atual ou com o segredo da época) e as antigas, abertas
    async openCopy(f, secret) {
      if (!isSealed(f)) return f;
      const bad = () => new UserError('A cópia foi alterada ou está danificada. Nada foi restaurado.');
      try { return withSum((await unseal(f, keys.key, LIMIT.content)).backup) ?? {}; } catch (e) { if (e.tooBig) throw tooLarge(); /* feita com outra chave, ou danificada */ }
      if (!secret) return null;
      const k = await unlockKey(f, secret).catch(() => null);
      if (!k) throw Object.assign(new UserError('A senha ou o código não abre esta cópia.'), { wrongSecret: true });
      try { return withSum((await unseal(f, k.key, LIMIT.content)).backup) ?? {}; } catch (e) { throw e.tooBig ? tooLarge() : bad(); }
    },
    copiesState: () => alone(copiesState),
    // Diz se havia algo novo para copiar
    refreshCopy: () => alone(refresh),
    copyBeforeRestore: () => alone(async () => {
      if (!dir) return;
      await mkdir(copies, { recursive: true, mode: 0o700 });
      await replace(at('copias', `antes-de-restaurar-${new Date().toISOString().replace(/[:.]/g, '-')}.argos`), text);
    }),
  };
}
