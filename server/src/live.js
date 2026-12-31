// Open connections to apps that show the map (server-sent events).
const KEEPALIVE_MS = 30_000;
const MAX_AGE_MS = 15 * 60_000; // an app that is still there connects again

export class Live {
  constructor({ keepaliveMs = KEEPALIVE_MS, maxAgeMs = MAX_AGE_MS } = {}) {
    Object.assign(this, { keepaliveMs, maxAgeMs });
    this.apps = new Map(); // response -> hash of its session
    this.onChange = () => {};
  }

  get isWatched() {
    return this.apps.size > 0;
  }

  connect(res, tokenHash) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    this.apps.set(res, tokenHash);
    const keepalive = setInterval(() => res.write(':\n\n'), this.keepaliveMs);
    const end = setTimeout(() => res.end(), this.maxAgeMs);
    res.on('close', () => {
      clearInterval(keepalive);
      clearTimeout(end);
      this.apps.delete(res);
      this.onChange();
    });
    this.onChange();
  }

  send(state) {
    for (const res of this.apps.keys()) res.write(`data: ${JSON.stringify(state)}\n\n`);
  }

  /** Acts as if the map is open for a while, to test the board without the app. */
  pretend(ms, log) {
    const app = { write: log, end() {} };
    this.apps.set(app, null);
    this.onChange();
    setTimeout(() => {
      this.apps.delete(app);
      this.onChange();
      log('test ended');
    }, ms).unref();
  }

  disconnect(tokenHash) {
    for (const [res, hash] of this.apps) if (hash === tokenHash) res.end();
  }
}
