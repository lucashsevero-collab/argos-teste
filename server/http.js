import { createServer } from '../node.js';
import { readFile } from '../node.js';
import { isIP } from '../node.js';
import { createAuth, SESSION_DAYS } from './auth.js';
import { checkBackup, exportMarkdown, LIMIT, restoreBackup, tooLarge } from './backup.js';
import { localDay } from './cofre.js';
import { readState, run, search, UserError } from './commands.js';
import { readHistory } from './history.js';
import { seed } from './seed.js';

const PUBLIC = new URL('../public/', import.meta.url);
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/albert-sans.woff2': ['albert-sans.woff2', 'font/woff2'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
};
const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
};
const MB = 1024 * 1024;

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

async function readJson(req, limit) {
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'Formato inválido.');
  const parts = []; let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, limit > LIMIT.file ? tooLarge().message : 'O conteúdo é grande demais.');
    parts.push(c);
  }
  try {
    const v = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch { /* tratado abaixo */ }
  throw new HttpError(400, 'Dados inválidos.');
}
const loopback = a => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
const cookieToken = req => /(?:^|;\s*)argos=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];

// O mesmo atendimento serve ao endereço local (HTTP) e ao da rede (HTTPS)
export function createHandler(vault) {
  const auth = createAuth(vault);
  const cookie = (req, t, age = SESSION_DAYS * 86400) => ({ 'Set-Cookie': `argos=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${req.socket.encrypted ? '; Secure' : ''}` });
  // O código de recuperação só aparece nesta resposta
  const enter = (req, { token, ...rest }) => ({ $headers: cookie(req, token), ok: true, ...rest });
  const copyIn = async body => {
    const open = () => vault.openCopy(body.backup, body.secret);
    const backup = await (body.secret ? auth.tryCopy(open) : open());
    return backup && { backup, ...checkBackup(vault.db, backup) };
  };

  const routes = {
    'GET /api/session': async ({ req }) => { await auth.lockIfIdle(); const t = cookieToken(req), signedIn = auth.session(t); return { configured: vault.exists, signedIn, canSetup: loopback(req.socket.remoteAddress), ...(signedIn && { left: auth.left(t) }) }; },
    'POST /api/setup': async ({ req, body }) => {
      if (!loopback(req.socket.remoteAddress)) throw new HttpError(403, 'Crie a conta no computador em que o ARGOS está instalado.');
      const access = await auth.setup(body.username, body.password);
      if (body.sample) await seed(vault.db);
      return enter(req, access);
    },
    'POST /api/login': async ({ req, body }) => enter(req, await auth.login(body.username, body.password)),
    'POST /api/recover': async ({ req, body }) => enter(req, await auth.recover(body.code, body.next)),
  };
  const privateRoutes = {
    'POST /api/logout': async ({ req }) => { await auth.logout(cookieToken(req)); return { $headers: cookie(req, 'x', 0), ok: true }; },
    'POST /api/password': async ({ req, body }) => enter(req, await auth.changePassword(body.current, body.next)),
    'POST /api/active': () => ({ ok: true }), // a tela avisa que está em uso
    'GET /api/state': () => readState(vault.db),
    'GET /api/copies': async () => ({ ...await vault.copiesState(), large: vault.isLarge }),
    'GET /api/search': async ({ url }) => ({ ids: await search(vault.db, url.searchParams.get('q') ?? '') }),
    'POST /api/command': async ({ body }) => ({ ...await run(vault.db, body.name, body.input), state: await readState(vault.db) }),
    // A cópia sai criptografada, com a senha e o código em vigor
    'GET /api/export.argos': () => ({ $file: `argos-copia-${localDay()}.argos`, $type: 'application/octet-stream', $body: vault.file() }),
    'GET /api/export.md': async () => ({ $file: `argos-leitura-${localDay()}.md`, $type: 'text/markdown; charset=utf-8', $body: await exportMarkdown(vault.db) }),
    'GET /api/history': async ({ url }) => {
      const id = url.searchParams.get('id') ?? '';
      if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(400, 'Item inválido.');
      return { entries: await readHistory(vault.db.query, id) };
    },
    'POST /api/restore/check': async ({ body }) => { const c = await copyIn(body); return c ? { exported_at: c.exported_at, counts: c.counts } : { needsSecret: true }; },
    'POST /api/restore': async ({ body }) => {
      await auth.confirm(body.password);
      const c = await copyIn(body);
      if (!c) throw new HttpError(422, 'Informe a senha ou o código desta cópia.');
      await vault.copyBeforeRestore();
      return { counts: await restoreBackup(vault.db, c.backup), state: await readState(vault.db) };
    },
  };

  // A consulta da sessão é a que fecha o cofre sem uso; por isso não conta como pedido em andamento
  const handle = (req, res) => (/^\/api\/session\b/.test(req.url) ? answer(req, res) : auth.during(() => answer(req, res)));
  async function answer(req, res) {
    const send = (status, headers, body) => { res.writeHead(status, { ...HEADERS, ...headers }); res.end(body); };
    const json = (status, value, headers = {}) => send(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers }, JSON.stringify(value));
    try {
      // Só atende por endereço IP ou localhost: impede que outro site use um domínio próprio para alcançar o ARGOS
      const host = req.headers.host ?? '';
      const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
      if (name !== 'localhost' && !isIP(name)) throw new HttpError(403, 'Endereço não permitido.');
      const url = new URL(req.url, 'http://argos');
      if (req.method === 'GET' && Object.hasOwn(FILES, url.pathname)) {
        const [file, type] = FILES[url.pathname];
        return send(200, { 'Content-Type': type }, await readFile(new URL(file, PUBLIC)));
      }
      const key = `${req.method} ${url.pathname}`;
      const isPrivate = Object.hasOwn(privateRoutes, key);
      if (!isPrivate && !Object.hasOwn(routes, key)) throw new HttpError(404, 'Não encontrado.');
      if (req.method === 'POST' && req.headers.origin && new URL(req.headers.origin).host !== host) throw new HttpError(403, 'Origem não permitida.');
      if (isPrivate && !auth.session(cookieToken(req), true)) throw new HttpError(401, 'Entre novamente para continuar.');
      const body = req.method === 'POST' ? await readJson(req, key.startsWith('POST /api/restore') ? LIMIT.file + MB : MB / 2) : null;
      const out = await (isPrivate ? privateRoutes : routes)[key]({ req, url, body });
      if (out.$file) return send(200, { 'Content-Type': out.$type, 'Content-Disposition': `attachment; filename="${out.$file}"` }, out.$body);
      const { $headers, ...value } = out;
      json(200, value, $headers);
    } catch (e) {
      if (res.headersSent) return res.destroy();
      const status = e instanceof UserError ? 422 : e.status ?? 500;
      if (status === 500) console.error('Erro interno:', e.message);
      json(status, { error: status === 500 ? 'O ARGOS encontrou um erro. Nada foi gravado.' : e.message }, status === 413 ? { Connection: 'close' } : {});
    }
  }
  return { handle, auth };
}
export const createApp = ({ vault }) => createServer(createHandler(vault).handle);
