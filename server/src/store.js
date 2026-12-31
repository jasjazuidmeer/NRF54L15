// Everything the server remembers, in one JSON file. Written to a temporary file first and then
// renamed, so a crash halfway never leaves a broken file.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const MAX_MESSAGES = 500;

export class Store {
  constructor(file) {
    this.file = file;
    this.data = { passwordHash: null, nextId: 1, messages: [], sessions: [] };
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

  addMessage(text, now = new Date()) {
    const message = { id: this.data.nextId++, text, receivedAt: now.toISOString() };
    this.data.messages.push(message);
    this.data.messages = this.data.messages.slice(-MAX_MESSAGES);
    this.save();
    return message;
  }

  latestMessages(limit) {
    return this.data.messages.slice(-limit).reverse();
  }

  setPasswordHash(hash) {
    this.data.passwordHash = hash;
    this.data.sessions = []; // a new password signs every phone out
    this.save();
  }

  addSession(tokenHash) {
    this.data.sessions.push({ tokenHash, createdAt: new Date().toISOString(), device: null });
    this.data.sessions = this.data.sessions.slice(-20);
    this.save();
  }

  findSession(tokenHash) {
    return this.data.sessions.find((s) => s.tokenHash === tokenHash);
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
    return this.data.sessions.filter((s) => s.device).map((s) => s.device);
  }

  forgetDevice(token) {
    for (const s of this.data.sessions) if (s.device?.token === token) s.device = null;
    this.save();
  }
}
