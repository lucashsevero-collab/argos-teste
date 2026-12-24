// Entrega ao db.js do servidor um banco já criado e com o esquema atual, embutido no aplicativo.
// Assim a abertura não precisa montar o banco do zero.
import { PGlite as Base } from './pglite/index.js';
const get = async f => { const r = await fetch(new URL('./pglite/' + f, import.meta.url)); if (!r.ok) throw new Error(`Falta um arquivo do aplicativo: ${f}`); return r; };
const texto = async f => Uint8Array.from(atob(await (await get(f)).text()), c => c.charCodeAt(0));
const compilar = async f => WebAssembly.compile(await (await get(f)).arrayBuffer());
let pronto;
export const aquecer = () => (pronto ??= (async () => {
  const [pgliteWasmModule, initdbWasmModule, fsBundle, base] = await Promise.all([
    compilar('pglite.wasm'), compilar('initdb.wasm'),
    texto('pglite.data.bin.txt').then(b => new Blob([b])), texto('base.bin.txt')]);
  return { pgliteWasmModule, initdbWasmModule, fsBundle, loadDataDir: new File([base], 'base.tar.gz', { type: 'application/x-gzip' }) };
})().catch(e => { pronto = null; throw e; }));
export class PGlite {
  #pg; waitReady = aquecer().then(o => Base.create(o)).then(pg => { this.#pg = pg; });
  query(...a) { return this.#pg.query(...a); }
  exec(...a) { return this.#pg.exec(...a); }
  transaction(...a) { return this.#pg.transaction(...a); }
  close() { return this.#pg.close(); }
}
