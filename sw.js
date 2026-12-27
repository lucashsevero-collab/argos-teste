// Guarda o programa inteiro no celular e o entrega sempre dali. Não vê nem guarda os dados do ARGOS.
const NOME = 'argos-programa-8b28ff222117', LISTA = ["albert-sans-LICENSE.txt", "albert-sans.woff2", "app.js", "icon.svg", "icone-192.png", "icone-512.png", "index.html", "instalar.js", "local.js", "manifest.webmanifest", "noble/LICENSE.txt", "noble/_md.js", "noble/_u64.js", "noble/hmac.js", "noble/pbkdf2.js", "noble/scrypt.js", "noble/sha2.js", "noble/utils.js", "node.js", "pagina.js", "server/auth.js", "server/backup.js", "server/cifra.js", "server/cofre.js", "server/commands.js", "server/db.js", "server/esquema.js", "server/history.js", "server/http.js", "server/radical.js", "server/seed.js", "sqlite.js", "sqlite/LICENSE.txt", "sqlite/sqlite3.js", "sqlite/sqlite3.wasm", "style.css"];
// addAll só conclui se todos os arquivos chegarem; do contrário, a versão anterior continua valendo
self.addEventListener('install', e => e.waitUntil(caches.open(NOME).then(c => c.addAll(LISTA.map(f => new Request(f, { cache: 'reload' }))))));
// Versão nova só assume quando todas as telas do ARGOS forem fechadas, para não misturar arquivos de versões diferentes
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('argos-programa-') && k !== NOME).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const chave = e.request.mode === 'navigate' ? 'index.html' : u.pathname;
  e.respondWith(caches.open(NOME).then(c => c.match(chave)).then(r => r ?? fetch(e.request)));
});
