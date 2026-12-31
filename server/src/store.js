// Everything the server remembers, in one JSON file. Written to a temporary file first and then
// renamed, so a crash halfway never leaves a broken file.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { sha256 } from './auth.js';

const MAX_MESSAGES = 500;

export class Store {
  constructor(file) {
    this.file = file;
    // Kept apart, so choosing a password while the server runs takes effect at once.
    this.passwordFile = `${file}.password`;
    this.data = { nextId: 1, messages: [], sessions: [] };
    mkdirSync(dirname(file), { recursive: true });
    try {
      this.data = { ...this.data, ...JSON.parse(readFileSync(file, 'utf8')) };
    } catch (err) {
      // Only a missing file means "new". Anything else must not wipe existing data.
      if (err.code !== 'ENOENT') throw err;
    }
  }

  save() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  addMessage({ text = '', location = null }, now = new Date()) {
    const message = { id: this.data.nextId++, text, location, receivedAt: now.toISOString() };
    this.data.messages.push(message);
    this.data.messages = this.data.messages.slice(-MAX_MESSAGES);
    this.save();
    return message;
  }

  /** Where the board was last seen, by a search for the map or by a press of the button. */
  get lastLocation() {
    return this.data.lastLocation ?? null;
  }

  setLastLocation(location, now = new Date()) {
    this.data.lastLocation = { ...location, at: now.toISOString() };
    this.save();
  }

  latestMessages(limit) {
    return this.data.messages.slice(-limit).reverse();
  }

  get passwordHash() {
    try {
      return readFileSync(this.passwordFile, 'utf8').trim() || null;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      return null;
    }
  }

  setPasswordHash(hash) {
    writeFileSync(this.passwordFile, hash ?? '', { mode: 0o600 });
  }

  /** Sessions of the current password. A new password signs every phone out. */
  sessions() {
    const password = sha256(this.passwordHash ?? '');
    return this.data.sessions.filter((s) => s.password === password);
  }

  addSession(tokenHash) {
    this.data.sessions.push({
      tokenHash,
      password: sha256(this.passwordHash ?? ''),
      createdAt: new Date().toISOString(),
      device: null,
    });
    this.data.sessions = this.data.sessions.slice(-20);
    this.save();
  }

  findSession(tokenHash) {
    return this.sessions().find((s) => s.tokenHash === tokenHash);
  }

  removeSession(tokenHash) {
    this.data.sessions = this.data.sessions.filter((s) => s.tokenHash !== tokenHash);
    this.save();
  }

  setDevice(session, device) {
    // One phone belongs to one session: signing in again must not double the notifications.
    for (const other of this.data.sessions) {
      if (other.device?.token === device.token) other.device = null;
    }
    session.device = device;
    this.save();
  }

  devices() {
    return this.sessions().filter((s) => s.device).map((s) => s.device);
  }

  forgetDevice(token) {
    for (const s of this.data.sessions) if (s.device?.token === token) s.device = null;
    this.save();
  }
}
