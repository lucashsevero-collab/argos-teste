// O mesmo formato de server/cifra.js, com a criptografia do próprio navegador (WebCrypto).
// Um arquivo gravado aqui abre na versão de computador, e o contrário também.
import { scryptAsync } from '../noble/scrypt.js';

const FORMAT = 'argos-cifrado', VERSION = 1;
const COST = { N: 2 ** 17, r: 8, p: 1, dkLen: 32, maxmem: 256 * 1024 * 1024 };
const MAX = 512 * 1024 * 1024;
const utf8 = new TextEncoder();
const random = n => crypto.getRandomValues(new Uint8Array(n));

const to64 = b => { let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(s); };
const from64 = t => { const s = atob(t), b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; };

const aes = key => crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']);
async function encrypt(key, data, bound) {
  const iv = random(12);
  const out = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8.encode(bound), tagLength: 128 }, await aes(key), data));
  return { iv: to64(iv), tag: to64(out.subarray(-16)), data: to64(out.subarray(0, -16)) };
}
async function decrypt(key, { iv, tag, data }, bound) {
  const body = from64(data), end = from64(tag), all = new Uint8Array(body.length + 16);
  if (end.length !== 16) throw new Error('marca inválida');
  all.set(body); all.set(end, body.length);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: from64(iv), additionalData: utf8.encode(bound), tagLength: 128 }, await aes(key), all));
}
const pack = async text => new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
async function unpack(bytes, max) {
  const parts = [], reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader(); let size = 0;
  for (let c; !(c = await reader.read()).done;) { size += c.value.length; if (size > max) { reader.cancel().catch(() => {}); throw Object.assign(new Error('grande demais'), { tooBig: true }); } parts.push(c.value); }
  return new Blob(parts).text();
}

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const newCode = () => Array.from(random(25), b => ALPHABET[b & 31]).join('').replace(/.{5}(?=.)/g, '$&-');
const NORMAL = {
  senha: s => s.normalize('NFKC'),
  codigo: s => s.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1'),
};
const lockKey = (slot, secret, salt) => scryptAsync(utf8.encode(NORMAL[slot](secret)), salt, COST);

export async function newKeys(password) {
  const key = random(32), code = newCode(), slots = {};
  for (const [slot, secret] of [['senha', password], ['codigo', code]]) {
    const salt = random(16);
    slots[slot] = { salt: to64(salt), ...await encrypt(await lockKey(slot, secret, salt), key, slot) };
  }
  return { key, slots, code };
}
const header = f => JSON.stringify([FORMAT, VERSION, f.saved_at, ...['senha', 'codigo'].flatMap(s => ['salt', 'iv', 'tag', 'data'].map(k => f.keys[s][k]))]);

export async function seal({ key, slots }, text, savedAt = new Date().toISOString()) {
  const f = { format: FORMAT, version: VERSION, saved_at: savedAt, keys: slots };
  return JSON.stringify({ ...f, ...await encrypt(key, await pack(text), header(f)) });
}
export const isSealed = f => f?.format === FORMAT;
export async function unlockKey(f, secret, slots = ['senha', 'codigo']) {
  if (typeof secret !== 'string' || !secret || secret.length > 200) return null;
  for (const slot of slots) {
    try { const s = f.keys[slot]; return { key: await decrypt(await lockKey(slot, secret, from64(s.salt)), s, slot), slots: f.keys }; } catch { /* tenta o próximo */ }
  }
  return null;
}
export async function unseal(f, key, max = MAX) {
  if (f.version !== VERSION) throw new Error('versão desconhecida');
  return JSON.parse(await unpack(await decrypt(key, f, header(f)), max));
}
