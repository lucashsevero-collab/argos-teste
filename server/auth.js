// Conta única do operador. A senha não é guardada: ela abre o cofre. As sessões vivem só na memória.
import { createHash, randomBytes } from '../node.js';
import { UserError } from './commands.js';

export const SESSION_DAYS = 7;
const sha = t => createHash('sha256').update(t).digest('hex');

export function checkPassword(p) {
  if (typeof p !== 'string' || p.length < 10) throw new UserError('Use uma senha com pelo menos 10 caracteres.');
  if (p.length > 200) throw new UserError('Use uma senha com até 200 caracteres.');
  return p;
}

export function createAuth(vault) {
  let failures = 0, blockedUntil = 0, turn = Promise.resolve();
  const sessions = new Map(); // resumo do código da sessão e validade
  const live = () => { for (const [k, until] of sessions) if (until <= Date.now()) sessions.delete(k); return sessions.size; };
  const open = () => { const token = randomBytes(32).toString('base64url'); sessions.set(sha(token), Date.now() + SESSION_DAYS * 86400_000); return token; };
  // Uma tentativa por vez, com espera crescente depois de cinco erros
  const attempt = (fn, message) => {
    const r = turn.then(async () => {
      if (Date.now() < blockedUntil) throw new UserError(`Muitas tentativas. Aguarde ${Math.ceil((blockedUntil - Date.now()) / 1000)} segundos.`);
      const ok = await fn();
      if (!ok) { if (++failures >= 5) blockedUntil = Date.now() + Math.min(15, 2 ** (failures - 5)) * 60_000; throw new UserError(message); }
      failures = 0; return ok;
    });
    turn = r.catch(() => {}); return r;
  };
  const confirm = password => attempt(() => vault.check(password), 'Senha incorreta.');
  return {
    confirm,
    async setup(username, password) {
      if (typeof username !== 'string' || !username.trim() || username.length > 60) throw new UserError('Informe um nome de acesso.');
      const recovery = await vault.create(username.trim(), checkPassword(password));
      return { token: open(), recovery };
    },
    async login(username, password) {
      await attempt(() => vault.unlock(username, password), 'Nome ou senha incorretos.');
      return { token: open() };
    },
    async recover(code, next) {
      checkPassword(next);
      const r = await attempt(() => vault.recover(code, next), 'O código não confere. Verifique cada letra e número.');
      sessions.clear(); const { code: recovery, ...copies } = r; return { token: open(), recovery, ...copies };
    },
    async changePassword(current, next) {
      await confirm(current);
      const { code, ...copies } = await vault.changePassword(checkPassword(next));
      sessions.clear(); return { token: open(), recovery: code, ...copies };
    },
    session: token => !!token && vault.isOpen && live() > 0 && sessions.has(sha(token)),
    // Sem ninguém com acesso aberto, os dados saem da memória
    async lockIfIdle() { if (vault.isOpen && !live()) await vault.lock(); },
    async logout(token) { sessions.delete(sha(token ?? '')); await this.lockIfIdle(); },
  };
}
