import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

export const newToken = () => randomBytes(32).toString('base64url');
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(password, salt, 32).toString('hex')}`;
}

export function checkPassword(password, stored) {
  if (!stored) return false;
  const [salt, hash] = stored.split(':').map((p) => Buffer.from(p, 'hex'));
  return timingSafeEqual(scryptSync(password, salt, 32), hash);
}

export function sameSecret(a, b) {
  return timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
}

/** Allows `max` failures per key in `windowMs`, and `max * 10` over all keys together. */
export class FailureLimit {
  constructor(max = 5, windowMs = 15 * 60_000) {
    Object.assign(this, { max, windowMs, failures: [] });
  }
  blocked(key, now = Date.now()) {
    this.failures = this.failures.filter((f) => now - f.at < this.windowMs);
    return (
      this.failures.length >= this.max * 10 ||
      this.failures.filter((f) => f.key === key).length >= this.max
    );
  }
  add(key, now = Date.now()) {
    this.failures.push({ key, at: now });
  }
}
