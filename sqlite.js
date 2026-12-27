// Entrega ao db.js do servidor o SQLite embutido no aplicativo. O arquivo é preparado uma vez; cada abertura usa uma memória nova.
import { t as iniciar } from './sqlite/sqlite3.js';
let pronto;
export const aquecer = () => (pronto ??= (async () => {
  const r = await fetch(new URL('./sqlite/sqlite3.wasm', import.meta.url)); if (!r.ok) throw new Error('Falta um arquivo do aplicativo: sqlite3.wasm');
  return WebAssembly.compile(await r.arrayBuffer());
})().catch(e => { pronto = null; throw e; }));
export default async () => {
  const modulo = await aquecer();
  // Sem memória livre no celular, instantiate falha: o erro precisa chegar a quem está abrindo
  return new Promise((ok, no) => { iniciar({ instantiateWasm: (importa, usar) => { WebAssembly.instantiate(modulo, importa).then(i => usar(i, modulo)).catch(no); return {}; } }).then(ok, no); });
};
