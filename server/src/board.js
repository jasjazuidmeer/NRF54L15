// Asks the board where it is. The board keeps one connection open, so a question arrives at once.
//
// That connection is plain HTTP, because the board has no room for a second TLS stack. So nothing
// secret goes over it: the board first hands us a random ticket over HTTPS, uses it once to open
// the connection, and only gets "locate <id>" back. The location itself is sent over HTTPS.
import { sha256 } from './auth.js';

const TICKET_LIFETIME_MS = 2 * 60_000;
const KEEPALIVE_MS = 4 * 60_000; // often enough for the phone network to keep the connection
const ANSWER_TIMEOUT_MS = 3 * 60_000; // looking for Wi-Fi networks and cells can take a while

export class BoardLink {
  constructor({ now = Date.now, keepaliveMs = KEEPALIVE_MS } = {}) {
    Object.assign(this, { now, keepaliveMs });
    this.ticket = null;
    this.connection = null;
    this.request = null;
  }

  /** The newest ticket is the only valid one. */
  addTicket(ticket) {
    this.ticket = { hash: sha256(ticket), expires: this.now() + TICKET_LIFETIME_MS };
  }

  useTicket(ticket) {
    const valid = this.ticket && this.ticket.hash === sha256(ticket) && this.now() < this.ticket.expires;
    if (valid) this.ticket = null;
    return Boolean(valid);
  }

  /** Keeps `res` open as the connection to the board. A new one replaces the old one. */
  connect(res) {
    this.connection?.end();
    this.connection = res;
    res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
    res.write('ready\n');
    const timer = setInterval(() => res.write('\n'), this.keepaliveMs);
    res.on('close', () => {
      clearInterval(timer);
      if (this.connection === res) this.connection = null;
    });
    // The board may have restarted in the middle of a question.
    if (this.status().status === 'waiting') this.ask();
  }

  ask() {
    this.connection.write(`locate ${this.request.id}\n`);
  }

  /** Returns null when the board is not connected. */
  locate() {
    if (!this.connection) return null;
    if (this.status().status !== 'waiting') {
      const id = Math.max(Math.floor(this.now() / 1000), (this.request?.id ?? 0) + 1);
      this.request = { id, at: this.now(), messageId: null };
      this.ask();
    }
    return this.status();
  }

  isWaitingFor(id) {
    return this.status().status === 'waiting' && this.request.id === id;
  }

  answered(messageId) {
    this.request.messageId = messageId;
  }

  status() {
    if (!this.request) return { status: 'none' };
    const { id, at, messageId } = this.request;
    if (messageId !== null) return { id, status: 'answered', messageId };
    return { id, status: this.now() - at < ANSWER_TIMEOUT_MS ? 'waiting' : 'expired' };
  }

  close() {
    this.connection?.end();
  }
}
