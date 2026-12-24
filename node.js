// O pouco do Node.js que as regras do ARGOS usam, atendido pelo aplicativo Android.
// Os arquivos ficam na área interna do aplicativo, que os outros aplicativos não acessam.
import { sha256 } from './noble/sha2.js';
import { bytesToHex } from './noble/utils.js';
import MIGRATIONS from './migracoes.js';

const N = globalThis.ArgosAndroid;
export const PASTA = 'dados';
const nome = p => { const s = String(p); if (!s.startsWith(PASTA + '/')) throw new Error('Caminho inesperado: ' + s); return s.slice(PASTA.length + 1); };
const falha = (message, code, status) => Object.assign(new Error(message), { code, status });
// O lado Android responde vazio quando deu certo, ou o motivo da falha
const certo = r => {
  if (!r) return;
  if (r === 'espaco') throw falha('Não há espaço livre no celular. Nada foi gravado.', 'ENOSPC', 507);
  throw falha('Não foi possível gravar no celular. Nada foi alterado. Motivo: ' + r, 'EIO', 507);
};

export const ultima = { ms: 0, bytes: 0 }; // medida da última gravação, para a tela de informações do teste
export async function open(p) {
  return { async writeFile(text) { const t = performance.now(); certo(await N.gravar(nome(p), text)); Object.assign(ultima, { ms: performance.now() - t, bytes: text.length }); }, async sync() { /* gravar() já entrega ao disco */ }, async close() {} };
}
export async function readFile(p) {
  if (p instanceof URL) throw new Error('Arquivo do programa não disponível: ' + p);
  const r = N.ler(nome(p));
  if (r[0] === '1') return r.slice(1);
  throw r[0] === '0' ? falha('Arquivo não encontrado.', 'ENOENT') : falha('O arquivo dos dados existe, mas não pôde ser lido: ' + r.slice(1), 'EIO');
}
export const stat = async p => { if (!N.existe(nome(p))) throw falha('Arquivo não encontrado.', 'ENOENT'); return {}; };
export const readdir = async p => (p instanceof URL ? MIGRATIONS : JSON.parse(N.listar(nome(p))));
export const rename = async (a, b) => certo(await N.renomear(nome(a), nome(b)));
export const unlink = async p => certo(await N.apagar(nome(p)));
export const rm = async (p, { force } = {}) => { if (N.existe(nome(p))) return unlink(p); if (!force) throw falha('Arquivo não encontrado.', 'ENOENT'); };
export const writeFile = async (p, text) => certo(await N.gravar(nome(p), text));
export const mkdir = async () => {}; // as pastas são criadas na gravação
export const join = (...p) => p.join('/');

export const promisify = fn => fn;
export const createHash = () => { const h = sha256.create(), e = new TextEncoder(); return { update(t) { h.update(typeof t === 'string' ? e.encode(t) : t); return this; }, digest: () => bytesToHex(h.digest()) }; };
export const randomBytes = n => Object.assign(crypto.getRandomValues(new Uint8Array(n)), { toString() { return btoa(String.fromCharCode(...this)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, ''); } });
const fora = () => { throw new Error('Não disponível no aplicativo.'); };
export const scrypt = fora, timingSafeEqual = fora, createServer = fora; // só para dados de versões antigas e para a rede
export const isIP = () => 0;
globalThis.Buffer ??= { concat: parts => ({ toString: () => new TextDecoder().decode(parts.length === 1 ? parts[0] : fora()) }), from: fora };
