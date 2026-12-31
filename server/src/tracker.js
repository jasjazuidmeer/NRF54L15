// Follows the board while someone looks at the map, and leaves it alone otherwise.
//
// First a rough location (from the cell tower, within seconds), then precise ones (from Wi-Fi
// networks nearby). Each question goes to the board as "rough <id>" or "precise <id>".
const INTERVAL_MS = 30_000; // rest between two precise searches; every search costs data
const ANSWER_TIMEOUT_MS = 3 * 60_000;
const FRESH_MS = 2 * 60_000; // no rough location needed when we know a location this recent

export class Tracker {
  constructor({
    board, live, store,
    intervalMs = INTERVAL_MS, answerMs = ANSWER_TIMEOUT_MS, freshMs = FRESH_MS,
  }) {
    Object.assign(this, { board, live, store, intervalMs, answerMs, freshMs });
    this.nextId = Math.floor(Date.now() / 1000); // so numbers do not repeat after a restart
    this.question = null; // { id, kind }
    this.timer = null; // for the answer or for the next question
    this.lastSearch = 0;
    live.onChange = () => this.update();
    board.onChange = () => {
      this.stop(); // a new connection means the board may have forgotten the question
      this.update();
    };
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
    this.question = null;
  }

  /** Asks, waits or stops, whatever fits now, and tells the apps. */
  update() {
    if (!this.live.isWatched || !this.board.isConnected) {
      if (!this.question) this.stop();
    } else if (!this.question && !this.timer) {
      const at = Date.parse(this.store.lastLocation?.at ?? 0);
      if (Date.now() - at > this.freshMs) {
        this.ask('rough');
      } else {
        const wait = this.lastSearch + this.intervalMs - Date.now();
        if (wait > 0) this.timer = setTimeout(() => this.ask('precise'), wait).unref();
        else this.ask('precise');
      }
    }
    this.live.send(this.state());
  }

  ask(kind) {
    this.question = { id: this.nextId++, kind };
    this.board.send(`${kind} ${this.question.id}`);
    this.timer = setTimeout(() => this.finish(), this.answerMs).unref();
    this.live.send(this.state());
  }

  /** The board answered question `id`; `location` is null when it found nothing. */
  answer(id, location) {
    if (location) this.store.setLastLocation(location);
    if (this.question?.id === id) this.finish();
    else this.live.send(this.state());
  }

  finish() {
    const { kind } = this.question;
    this.stop();
    if (kind === 'precise') this.lastSearch = Date.now();
    if (kind === 'rough' && this.live.isWatched && this.board.isConnected) this.ask('precise');
    else this.update();
  }

  /** What the map shows. */
  state() {
    return {
      connected: this.board.isConnected,
      searching: this.question !== null,
      location: this.store.lastLocation,
    };
  }
}
