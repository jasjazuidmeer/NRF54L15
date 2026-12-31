import { readFileSync } from 'node:fs';
import { Store } from './store.js';
import { Apns } from './apns.js';
import { createApp } from './server.js';
import { BoardLink } from './board.js';

const env = process.env;
let push = null;
if (env.APNS_KEY_FILE) {
  push = new Apns({
    key: readFileSync(env.APNS_KEY_FILE, 'utf8'),
    keyId: env.APNS_KEY_ID,
    teamId: env.APNS_TEAM_ID,
    bundleId: env.APNS_BUNDLE_ID,
  });
}

const port = Number(env.PORT ?? 8095);
const host = env.HOST ?? '127.0.0.1';
const board = new BoardLink();
const server = createApp({
  board,
  store: new Store(env.DATA_FILE ?? 'data/button.json'),
  boardToken: env.BOARD_TOKEN,
  push,
});
server.listen(port, host, () =>
  console.log(`listening on ${host}:${port}, Apple push ${push ? 'on' : 'not set up'}`),
);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections(); // the board's connection would stay open otherwise
  });
}
// For testing without the app: docker kill --signal=USR2 messenger
process.on('SIGUSR2', () => console.log('asking the board:', board.locate() ?? 'not connected'));
