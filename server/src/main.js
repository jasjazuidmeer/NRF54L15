import { readFileSync } from 'node:fs';
import { Store } from './store.js';
import { Apns } from './apns.js';
import { createApp } from './server.js';
import { Live } from './live.js';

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
const live = new Live();
const server = createApp({
  live,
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
// Follows the board for two minutes without the app: docker kill --signal=USR2 messenger
process.on('SIGUSR2', () => {
  live.pretend(2 * 60_000, (line) => {
    // Coordinates do not belong in the log.
    console.log('test:', line.trim().replace(/"(latitude|longitude)":[^,]*,/g, ''));
  });
});
