import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { atomicWrite } from './storage.mjs';

const SCRYPT = Object.freeze({ N: 16384, r: 8, p: 1, keylen: 64 });

function derive(password, salt) {
  return new Promise((resolve, reject) => crypto.scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 128 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key)));
}

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) throw new Error('password must contain 12 to 256 characters');
  const salt = crypto.randomBytes(16);
  const hash = await derive(password, salt);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export async function verifyPassword(password, encoded) {
  try {
    const [name, n, r, p, saltText, hashText] = String(encoded).split('$');
    if (name !== 'scrypt' || Number(n) !== SCRYPT.N || Number(r) !== SCRYPT.r || Number(p) !== SCRYPT.p) return false;
    const expected = Buffer.from(hashText, 'base64url');
    const actual = await derive(password, Buffer.from(saltText, 'base64url'));
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch { return false; }
}

export async function loadAuth(file, username, initialPassword) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (!initialPassword) throw new Error(`authentication file missing: set PANEL_INITIAL_PASSWORD or run npm run create-auth for ${file}`);
    const auth = { username, passwordHash: await hashPassword(initialPassword) };
    await atomicWrite(file, `${JSON.stringify(auth)}\n`);
    return auth;
  }
}

export async function saveAuth(file, username, password) {
  const auth = { username, passwordHash: await hashPassword(password) };
  await atomicWrite(file, `${JSON.stringify(auth)}\n`);
  return auth;
}

export class AuthManager {
  constructor({ file, username = process.env.PANEL_USERNAME || process.env.CODEX_WEB_USERNAME || 'admin', initialPassword = process.env.PANEL_INITIAL_PASSWORD || process.env.CODEX_WEB_INITIAL_PASSWORD }) {
    this.file = file; this.username = username; this.initialPassword = initialPassword; this.auth = null;
    this.sessions = new Map(); this.failures = new Map(); this.pendingChecks = new Map(); this.activeScryptChecks = 0;
  }
  async init() { this.auth = await loadAuth(this.file, this.username, this.initialPassword); this.initialPassword = undefined; if (this.auth.username !== this.username) throw new Error('authentication username mismatch'); }
  purge() { const now = Date.now(); for (const [key, value] of this.sessions) if (value.expiresAt <= now) this.sessions.delete(key); for (const [key, value] of this.failures) if (value.resetAt <= now) this.failures.delete(key); }
  isBlocked(ip) { this.purge(); const failure = this.failures.get(ip); return (failure?.count || 0) + (this.pendingChecks.get(ip) || 0) >= 5; }
  recordFailure(ip) { const now = Date.now(); const old = this.failures.get(ip); const value = old && old.resetAt > now ? old : { count: 0, resetAt: now + 15 * 60 * 1000 }; value.count += 1; this.failures.set(ip, value); }
  reserveLogin(ip) {
    if (this.isBlocked(ip) || this.activeScryptChecks >= 4) throw Object.assign(new Error('too many login attempts'), { statusCode: 429 });
    this.pendingChecks.set(ip, (this.pendingChecks.get(ip) || 0) + 1); this.activeScryptChecks += 1;
  }
  releaseLogin(ip) { const pending = (this.pendingChecks.get(ip) || 1) - 1; if (pending > 0) this.pendingChecks.set(ip, pending); else this.pendingChecks.delete(ip); this.activeScryptChecks = Math.max(0, this.activeScryptChecks - 1); }
  async login(ip, username, password) { this.reserveLogin(ip); try { const passwordValid = await verifyPassword(password, this.auth.passwordHash); if (username !== this.auth.username || !passwordValid) { this.recordFailure(ip); throw Object.assign(new Error('invalid credentials'), { statusCode: 401 }); } this.failures.delete(ip); const token = crypto.randomBytes(32).toString('base64url'); const csrf = crypto.randomBytes(24).toString('base64url'); this.sessions.set(token, { username, csrf, expiresAt: Date.now() + 12 * 60 * 60 * 1000 }); return { token, csrf, username }; } finally { this.releaseLogin(ip); } }
  session(token) { this.purge(); return token ? this.sessions.get(token) || null : null; }
  logout(token) { this.sessions.delete(token); }
  async changePassword(current, next) { if (!(await verifyPassword(current, this.auth.passwordHash))) throw Object.assign(new Error('current password is incorrect'), { statusCode: 400 }); this.auth = await saveAuth(this.file, this.username, next); this.sessions.clear(); }
}
