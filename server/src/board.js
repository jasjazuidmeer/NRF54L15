// The open connection to the board. It lets us ask things at once, see tracker.js.
//
// It is plain HTTP, because the board has no room for a second TLS stack. So nothing secret goes
// over it: the board first hands us a random ticket over HTTPS, uses it once to open the
// connection, and only gets questions back. It sends the location over HTTPS.
import { sha256 } from './auth.js';

const TICKET_LIFETIME_MS = 2 * 60_000;
const KEEPALIVE_MS = 4 * 60_000; // often enough for the phone network to keep the connection

export class BoardLink {
  constructor({ ticketMs = TICKET_LIFETIME_MS, keepaliveMs = KEEPALIVE_MS } = {}) {
    Object.assign(this, { ticketMs, keepaliveMs });
    this.ticket = null;
    this.connection = null;
    this.onChange = () => {};
  }

  get isConnected() {
    return this.connection !== null;
  }

  /** The newest ticket is the only valid one. */
  addTicket(ticket) {
    this.ticket = { hash: sha256(ticket), expires: Date.now() + this.ticketMs };
  }

  useTicket(ticket) {
    const valid = this.ticket?.hash === sha256(ticket) && Date.now() < this.ticket.expires;
    if (valid) this.ticket = null;
    return valid;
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
      if (this.connection !== res) return;
      this.connection = null;
      this.onChange();
    });
    this.onChange();
  }

  send(line) {
    this.connection.write(`${line}\n`);
  }
}
