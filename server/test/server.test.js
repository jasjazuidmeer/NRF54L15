import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http2 from 'node:http2';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, verify } from 'node:crypto';
import { Store } from '../src/store.js';
import { Apns } from '../src/apns.js';
import { BoardLink } from '../src/board.js';
import { Live } from '../src/live.js';
import { createApp } from '../src/server.js';
import { hashPassword } from '../src/auth.js';

const BOARD = 'test-board-token-0123456789';
const PHONE = 'ab'.repeat(32);
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const passwordHash = hashPassword('correct horse battery');

let board, live, dir, store, server, url, apple, pushes, answer, logs;

before(async () => {
  apple = http2.createServer(); // stands in for Apple's push service
  apple.on('stream', (stream, headers) => {
    let body = '';
    stream.on('data', (c) => (body += c));
    stream.on('end', () => {
      pushes.push({ headers, body: JSON.parse(body) });
      stream.respond({ ':status': answer.status });
      stream.end(answer.reason ? JSON.stringify({ reason: answer.reason }) : undefined);
      apple.emit('push');
    });
  });
  apple.listen(0, '127.0.0.1');
  await once(apple, 'listening');
});
after(() => apple.close());

beforeEach(async () => {
  pushes = [];
  logs = [];
  answer = { status: 200 };
  dir = mkdtempSync(join(tmpdir(), 'button-'));
  store = new Store(join(dir, 'data.json'));
  store.setPasswordHash(passwordHash);
  const host = `http://127.0.0.1:${apple.address().port}`;
  const push = new Apns({
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    keyId: 'KEY1234567', teamId: 'TEAM123456', bundleId: 'eu.example.button',
    hosts: { production: host, sandbox: host },
  });
  board = new BoardLink({ keepaliveMs: 50 });
  live = new Live();
  server = createApp({ store, board, live, tracking: { intervalMs: 80, answerMs: 150 }, boardToken: BOARD, push, log: (l) => logs.push(l) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${server.address().port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const call = async (method, path, body, token) => {
  const res = await fetch(url + path, {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const signIn = async () => (await call('POST', '/api/login', { password: 'correct horse battery' })).body.token;
const until = async (check) => {
  for (let i = 0; i < 100; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 20)); }
  assert.fail('waited too long');
};

test('a board message reaches the phone through a correctly signed push', async () => {
  const session = await signIn();
  assert.equal((await call('PUT', '/api/device', { token: PHONE, environment: 'sandbox' }, session)).status, 200);
  assert.equal((await call('POST', '/api/messages', { token: BOARD, text: 'Hello from my button!' })).status, 200);
  await until(() => logs.some((l) => l.includes('accepted')));
  assert.equal(pushes.length, 1);
  const { headers, body } = pushes[0];
  assert.equal(headers[':path'], `/3/device/${PHONE}`);
  assert.equal(headers['apns-topic'], 'eu.example.button');
  assert.equal(body.aps.alert.body, 'Hello from my button!');
  const [h, p, s] = headers.authorization.replace('bearer ', '').split('.');
  assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(h, 'base64url')).kid, 'KEY1234567');
  assert.equal(JSON.parse(Buffer.from(p, 'base64url')).iss, 'TEAM123456');
});

test('a message can carry a location, a text, both or neither', async () => {
  const session = await signIn();
  await call('PUT', '/api/device', { token: PHONE, environment: 'sandbox' }, session);
  const location = { latitude: 51.5, longitude: -0.12, accuracy: 100 };
  for (const [i, message] of [{ location: { ...location, extra: 'x' }, text: ' hi ' }, { location }, { text: 'hi', location: null }, {}].entries()) {
    assert.equal((await call('POST', '/api/messages', { token: BOARD, ...message })).status, 200);
    await until(() => logs.length === i + 1);
  }
  const { body } = await call('GET', '/api/messages', undefined, session);
  assert.deepEqual(body.messages.map(({ text, location }) => ({ text, location })).reverse(), [
    { text: 'hi', location }, { text: '', location }, { text: 'hi', location: null }, { text: '', location: null }]);
  assert.deepEqual(pushes.map((p) => p.body.aps.alert.body),
    ['hi', 'Tap to see where.', 'hi', 'The button was pressed.']);
  assert.ok(!JSON.stringify(pushes.map((p) => p.body)).includes('51.5')); // Apple does not get the location
});

const TICKET = '0123456789abcdef'.repeat(2);
/** Connects like the board does. `lines` fills up with what the server sends. */
const connectBoard = async () => {
  assert.equal((await call('POST', '/api/board/ticket', { token: BOARD, ticket: TICKET })).status, 200);
  const res = await fetch(`${url}/api/board/wait`, { headers: { authorization: `Bearer ${TICKET}` } });
  assert.equal(res.status, 200);
  const link = { received: '', closed: false };
  (async () => { for await (const c of res.body) link.received += Buffer.from(c).toString(); })()
    .catch(() => {}).finally(() => (link.closed = true));
  await until(() => link.received.startsWith('ready\n'));
  return link;
};

/** Opens the map like the app does. */
const openMap = async (session) => {
  const abort = new AbortController();
  const res = await fetch(`${url}/api/live`, { headers: { authorization: `Bearer ${session}` }, signal: abort.signal });
  assert.equal(res.status, 200);
  const map = { states: [], closed: false, close: () => abort.abort() };
  let text = '';
  (async () => {
    for await (const c of res.body) {
      text += Buffer.from(c).toString();
      map.states = text.split('\n\n').slice(0, -1).filter((e) => e.startsWith('data: ')).map((e) => JSON.parse(e.slice(6)));
    }
  })().catch(() => {}).finally(() => (map.closed = true));
  await until(() => map.states.length > 0);
  return map;
};
const questions = (link) => [...link.received.matchAll(/^(rough|precise) (\d+)$/gm)].map((m) => ({ kind: m[1], id: Number(m[2]) }));
const reply = (id, location) => call('POST', '/api/location', { token: BOARD, id, location });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const rough = { latitude: 51.5, longitude: -0.1, accuracy: 900 };
const precise = { latitude: 51.51, longitude: -0.12, accuracy: 15 };

test('an open map gets a rough, then precise locations, until it is closed', async () => {
  const session = await signIn();
  await call('PUT', '/api/device', { token: PHONE, environment: 'sandbox' }, session);
  const link = await connectBoard();
  await pause(60);
  assert.equal(questions(link).length, 0); // nobody is looking
  const map = await openMap(session);
  await until(() => questions(link).length === 1);
  assert.equal(questions(link)[0].kind, 'rough');
  await reply(questions(link)[0].id, rough);
  await until(() => questions(link).length === 2);
  assert.equal(questions(link)[1].kind, 'precise');
  await until(() => map.states.at(-1).location?.accuracy === 900);
  assert.equal(map.states.at(-1).searching, true);
  await reply(questions(link)[1].id, precise);
  await until(() => map.states.at(-1).location.accuracy === 15 && !map.states.at(-1).searching);
  await until(() => questions(link).length === 3); // follows on by itself
  assert.equal(questions(link)[2].kind, 'precise');
  await reply(questions(link)[2].id, null); // nothing found: keep what we have
  await until(() => questions(link).length === 4);
  assert.equal(map.states.at(-1).location.accuracy, 15);
  map.close();
  await until(() => !live.isWatched);
  await reply(questions(link)[3].id, precise);
  await pause(120);
  assert.equal(questions(link).length, 4);
  // No messages and no notifications come from this.
  assert.equal(store.data.messages.length, 0);
  assert.equal(pushes.length, 0);
  // Opening it again soon needs no rough location.
  await openMap(session);
  await until(() => questions(link).length === 5);
  assert.equal(questions(link)[4].kind, 'precise');
});

test('two open maps cost no more than one', async () => {
  const session = await signIn();
  const link = await connectBoard();
  const maps = [await openMap(session), await openMap(session)];
  await reply(questions(link)[0].id, rough);
  await until(() => maps.every((m) => m.states.at(-1).location?.accuracy === 900));
  assert.equal(questions(link).length, 2);
  maps[0].close();
  await until(() => maps[0].closed);
  await reply(questions(link)[1].id, precise);
  await until(() => questions(link).length === 3);
});

test('the map shows that the board is off, comes back or does not answer', async () => {
  const session = await signIn();
  const map = await openMap(session);
  assert.deepEqual(map.states[0], { connected: false, searching: false, location: null });
  const link = await connectBoard();
  await until(() => questions(link).length === 1 && map.states.at(-1).connected);
  const again = await connectBoard(); // restarted in the middle of a question
  await until(() => link.closed && questions(again).length === 1);
  await until(() => questions(again).length >= 3); // no answers: goes on after a while
  await until(() => again.received.includes('\n\n')); // keepalive
});

test('pressing the button also moves the board on the map', async () => {
  const session = await signIn();
  const map = await openMap(session);
  await call('POST', '/api/messages', { token: BOARD, location: precise });
  await until(() => map.states.at(-1).location?.accuracy === 15);
  assert.ok(Date.now() - Date.parse(new Store(store.file).lastLocation.at) < 5000);
});

test('only the board can answer and only the app can follow it', async () => {
  assert.equal((await call('POST', '/api/board/ticket', { token: 'wrong', ticket: TICKET })).status, 401);
  assert.equal((await call('POST', '/api/board/ticket', { token: BOARD, ticket: 'short' })).status, 400);
  assert.equal((await call('GET', '/api/board/wait', undefined, TICKET)).status, 401);
  await connectBoard();
  assert.equal((await call('GET', '/api/board/wait', undefined, TICKET)).status, 401); // works once
  board.ticketMs = 0;
  await call('POST', '/api/board/ticket', { token: BOARD, ticket: TICKET });
  assert.equal((await call('GET', '/api/board/wait', undefined, TICKET)).status, 401); // too late
  assert.equal((await call('POST', '/api/location', { token: 'wrong', id: 1, location: precise })).status, 401);
  assert.equal((await call('POST', '/api/location', { token: BOARD, id: 'x', location: precise })).status, 400);
  assert.equal((await call('POST', '/api/location', { token: BOARD, id: 1, location: {} })).status, 400);
  assert.equal((await call('GET', '/api/live')).status, 401);
  assert.equal((await call('GET', '/api/live', undefined, BOARD)).status, 401);
  const session = await signIn();
  const map = await openMap(session);
  await call('POST', '/api/logout', undefined, session);
  await until(() => map.closed);
});

test('messages are listed newest first and survive a restart', async () => {
  await call('POST', '/api/messages', { token: BOARD, text: 'one' });
  await call('POST', '/api/messages', { token: BOARD, text: 'two' });
  const { body } = await call('GET', '/api/messages', undefined, await signIn());
  assert.deepEqual(body.messages.map((m) => m.text), ['two', 'one']);
  assert.deepEqual(new Store(store.file).latestMessages(10).map((m) => m.text), ['two', 'one']);
});

test('nothing works without the right secret', async () => {
  assert.equal((await call('POST', '/api/messages', { token: 'wrong', text: 'x' })).status, 401);
  assert.equal((await call('POST', '/api/messages', { text: 'x' })).status, 401);
  assert.equal((await call('POST', '/api/login', { password: 'wrong' })).status, 401);
  assert.equal((await call('GET', '/api/messages')).status, 401);
  assert.equal((await call('GET', '/api/messages', undefined, BOARD)).status, 401); // board can only send
  assert.equal((await call('PUT', '/api/device', { token: PHONE, environment: 'sandbox' })).status, 401);
  assert.equal(store.data.messages.length, 0);
});

test('sign-in is refused while no password is set', async () => {
  store.setPasswordHash(null);
  assert.equal((await call('POST', '/api/login', { password: '' })).status, 401);
});

test('a password chosen while the server runs works at once and signs phones out', async () => {
  const old = await signIn();
  await call('PUT', '/api/device', { token: PHONE, environment: 'sandbox' }, old);
  new Store(store.file).setPasswordHash(hashPassword('another good password')); // another process
  await call('POST', '/api/messages', { token: BOARD, text: 'saves the data file' });
  assert.equal((await call('GET', '/api/messages', undefined, old)).status, 401);
  assert.equal(store.devices().length, 0);
  assert.equal((await call('POST', '/api/login', { password: 'another good password' })).status, 200);
});

test('guessing is blocked after five failures', async () => {
  for (let i = 0; i < 5; i++) await call('POST', '/api/login', { password: `guess ${i}` });
  assert.equal((await call('POST', '/api/login', { password: 'correct horse battery' })).status, 429);
});

test('bad input gets a clear answer and does not crash the server', async () => {
  assert.equal((await call('POST', '/api/messages', 'not json')).status, 400);
  assert.equal((await call('POST', '/api/messages', 'null')).status, 400);
  assert.equal((await call('POST', '/api/messages', { token: BOARD, text: 5 })).status, 400);
  for (const location of ['here', {}, { latitude: 91, longitude: 0, accuracy: 1 }, { latitude: 0, longitude: 181, accuracy: 1 },
    { latitude: '1', longitude: 0, accuracy: 1 }, { latitude: 1, longitude: 0, accuracy: -1 }, { latitude: 1, longitude: 0 }]) {
    assert.equal((await call('POST', '/api/messages', { token: BOARD, location })).status, 400);
  }
  assert.equal(store.data.messages.length, 0);
  assert.equal((await call('POST', '/api/messages', 'x'.repeat(5000))).status, 413);
  assert.equal((await call('GET', '/nope')).status, 404);
  const session = await signIn();
  assert.equal((await call('PUT', '/api/device', { token: '../x', environment: 'sandbox' }, session)).status, 400);
  assert.equal((await call('PUT', '/api/device', { token: PHONE, environment: 'constructor' }, session)).status, 400);
  assert.equal((await call('GET', '/health')).status, 200);
});

test('a phone that removed the app is forgotten, a temporary failure is not', async () => {
  const session = await signIn();
  await call('PUT', '/api/device', { token: PHONE, environment: 'production' }, session);
  answer = { status: 503, reason: 'ServiceUnavailable' };
  await call('POST', '/api/messages', { token: BOARD, text: 'a' });
  await until(() => logs.length === 1);
  assert.equal(store.devices().length, 1);
  answer = { status: 410, reason: 'Unregistered' };
  await call('POST', '/api/messages', { token: BOARD, text: 'b' });
  await until(() => logs.length === 2);
  assert.equal(store.devices().length, 0);
});

test('signing in twice on one phone gives one notification, signing out gives none', async () => {
  const first = await signIn();
  await call('PUT', '/api/device', { token: PHONE, environment: 'sandbox' }, first);
  const second = await signIn();
  await call('PUT', '/api/device', { token: PHONE, environment: 'sandbox' }, second);
  assert.equal(store.devices().length, 1);
  assert.equal((await call('POST', '/api/logout', undefined, second)).status, 200);
  assert.equal(store.devices().length, 0);
  assert.equal((await call('GET', '/api/messages', undefined, second)).status, 401);
});

test('a damaged data file stops the server instead of being overwritten', () => {
  const file = join(dir, 'broken.json');
  writeFileSync(file, '{oops');
  assert.throws(() => new Store(file));
});
