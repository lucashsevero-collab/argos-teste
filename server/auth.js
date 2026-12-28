// Conta única do operador. A senha não é guardada: ela abre o cofre. As sessões vivem só na memória.
import { createHash, randomBytes } from '../node.js';
import { UserError } from './commands.js';

export const SESSION_DAYS = 7;
export const IDLE = 5 * 60_000; // sem uso por este tempo, o acesso termina
const WAIT = 15 * 60_000; // maior espera depois de erros seguidos
const sha = t => createHash('sha256').update(t).digest('hex');

export function checkPassword(p) {
  if (typeof p !== 'string' || p.length < 10) throw new UserError('Use uma senha com pelo menos 10 caracteres.');
  if (p.length > 200) throw new UserError('Use uma senha com até 200 caracteres.');
  return p;
}

export function createAuth(vault) {
  let turn = Promise.resolve(), busy = 0;
  const sessions = new Map(); // resumo do código da sessão, validade e último uso
  // Relógio adiantado ou atrasado além do limite também encerra: na dúvida, pede a senha
  const live = () => { for (const [k, s] of sessions) if (s.until <= Date.now() || Math.abs(Date.now() - s.seen) >= IDLE) sessions.delete(k); return sessions.size; };
  const open = () => { const token = randomBytes(32).toString('base64url'); sessions.set(sha(token), { until: Date.now() + SESSION_DAYS * 86400_000, seen: Date.now() }); return token; };

  // Erros seguidos, em contas separadas: a do acesso e a de abrir cópias. Ficam em disco, para resistir a recarregar e reiniciar
  let counts = null;
  const whole = n => (Number.isFinite(n) && n > 0 ? n : 0);
  async function count(kind) {
    if (!counts) { const saved = await vault.loadAttempts(); counts = Object.fromEntries(['access', 'copy'].map(k => [k, { failures: Math.min(100, whole(saved?.[k]?.failures)), from: whole(saved?.[k]?.from), wait: Math.min(WAIT, whole(saved?.[k]?.wait)) }])); }
    return counts[kind];
  }
  // Se não couber em disco, a conta vale só na memória. Isso não pode impedir quem sabe a senha
  const note = (kind, c) => { counts[kind] = c; return vault.saveAttempts(counts).catch(e => console.error('A conta de tentativas não foi gravada:', e.message)); };
  // Uma tentativa por vez, com espera crescente depois de cinco erros. fn devolve algo falso, ou lança wrongSecret, se o segredo não serve
  const attempt = (kind, fn, message) => {
    const r = turn.then(async () => {
      const c = await count(kind);
      if (c.wait && Date.now() < c.from) await note(kind, { ...c, from: Date.now() }); // o relógio voltou: a espera recomeça, sem passar do limite
      const left = counts[kind].from + c.wait - Date.now();
      if (c.wait && left > 0) throw new UserError(`Muitas tentativas. Aguarde ${left > 90_000 ? `${Math.ceil(left / 60_000)} minutos` : `${Math.ceil(left / 1000)} segundos`}.`);
      let ok, wrong = null; try { ok = await fn(); } catch (e) { if (!e.wrongSecret) throw e; wrong = e; }
      if (!ok) { const failures = c.failures + 1; await note(kind, { failures, from: Date.now(), wait: failures >= 5 ? Math.min(WAIT, 2 ** (failures - 5) * 60_000) : 0 }); throw wrong ?? new UserError(message); }
      if (c.failures) await note(kind, { failures: 0, from: 0, wait: 0 });
      return ok;
    });
    turn = r.catch(() => {}); return r;
  };
  const confirm = password => attempt('access', () => vault.check(password), 'Senha incorreta.');
  return {
    confirm,
    // Abrir uma cópia com um segredo digitado: errar aqui não impede a entrada no ARGOS
    tryCopy: fn => attempt('copy', fn),
    async setup(username, password) {
      if (typeof username !== 'string' || !username.trim() || username.length > 60) throw new UserError('Informe um nome de acesso.');
      const recovery = await vault.create(username.trim(), checkPassword(password));
      return { token: open(), recovery };
    },
    async login(username, password) {
      await attempt('access', () => vault.unlock(username, password), 'Nome ou senha incorretos.');
      return { token: open() };
    },
    async recover(code, next) {
      checkPassword(next);
      const r = await attempt('access', () => vault.recover(code, next), 'O código não confere. Verifique cada letra e número.');
      sessions.clear(); const { code: recovery, ...copies } = r; return { token: open(), recovery, ...copies };
    },
    async changePassword(current, next) {
      await confirm(current);
      const { code, ...copies } = await vault.changePassword(checkPassword(next));
      sessions.clear(); return { token: open(), recovery: code, ...copies };
    },
    // Diz se o acesso vale. Com use, conta como uso e adia o bloqueio
    session(token, use = false) {
      const s = token && vault.isOpen && live() > 0 && sessions.get(sha(token)); if (!s) return false;
      if (use) s.seen = Date.now(); return true;
    },
    // Quanto falta para o bloqueio, em milissegundos, sem contar como uso
    left(token) { const s = sessions.get(sha(token ?? '')); return s ? Math.max(0, IDLE - Math.abs(Date.now() - s.seen)) : 0; },
    // Nada é fechado no meio de um pedido
    async during(fn) { busy++; try { return await fn(); } finally { busy--; } },
    // Sem ninguém com acesso aberto, os dados saem da memória
    async lockIfIdle() { if (!busy && vault.isOpen && !live()) await vault.lock(); },
    async logout(token) { sessions.delete(sha(token ?? '')); if (vault.isOpen && !live()) await vault.lock(); },
  };
}
