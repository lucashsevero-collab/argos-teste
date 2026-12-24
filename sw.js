// Guarda o programa inteiro no celular e o entrega sempre dali. Não vê nem guarda os dados do ARGOS.
const NOME = 'argos-programa-d49203b9615b', LISTA = ["albert-sans-LICENSE.txt", "albert-sans.woff2", "app.js", "icon.svg", "icone-192.png", "icone-512.png", "index.html", "instalar.js", "local.js", "manifest.webmanifest", "migracoes.js", "noble/LICENSE.txt", "noble/_md.js", "noble/_u64.js", "noble/hmac.js", "noble/pbkdf2.js", "noble/scrypt.js", "noble/sha2.js", "noble/utils.js", "node.js", "pagina.js", "pglite.js", "pglite/LICENSE.txt", "pglite/base.bin.txt", "pglite/chunk-3LNCYGQA.js", "pglite/chunk-7UUTIDJI.js", "pglite/chunk-BVTJVUF5.js", "pglite/chunk-CN4FP43F.js", "pglite/chunk-I3XONW5N.js", "pglite/chunk-M6BQQ6KB.js", "pglite/chunk-QYLHZBC4.js", "pglite/chunk-TOAXALXS.js", "pglite/chunk-YUK7XDDU.js", "pglite/index.js", "pglite/initdb.wasm", "pglite/pglite.data.bin.txt", "pglite/pglite.wasm", "server/auth.js", "server/backup.js", "server/cifra.js", "server/cofre.js", "server/commands.js", "server/db.js", "server/history.js", "server/http.js", "server/seed.js", "style.css"];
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
