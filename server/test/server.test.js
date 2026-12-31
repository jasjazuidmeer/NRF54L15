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
import { createApp } from '../src/server.js';
import { hashPassword } from '../src/auth.js';

const BOARD = 'test-board-token-0123456789';
const PHONE = 'ab'.repeat(32);
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const passwordHash = hashPassword('correct horse battery');

let time, board, dir, store, server, url, apple, pushes, answer, logs;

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
  time = Date.now();
  board = new BoardLink({ now: () => time, keepaliveMs: 50 });
  server = createApp({ store, board, boardToken: BOARD, push, log: (l) => logs.push(l) });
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

test('the app asks the board where it is and gets the answer once', async () => {
  const session = await signIn();
  await call('PUT', '/api/device', { token: PHONE, environment: 'sandbox' }, session);
  const link = await connectBoard();
  const asked = await call('POST', '/api/locate', undefined, session);
  assert.equal(asked.body.status, 'waiting');
  const { id } = asked.body;
  assert.equal((await call('POST', '/api/locate', undefined, session)).body.id, id); // no second question
  await until(() => link.received.includes(`locate ${id}\n`));
  assert.equal(link.received.split('locate').length, 2);

  const location = { latitude: 51.5, longitude: -0.12, accuracy: 20 };
  for (let i = 0; i < 2; i++) assert.equal((await call('POST', '/api/messages', { token: BOARD, requestId: id, location })).status, 200);
  await call('POST', '/api/messages', { token: BOARD, requestId: 5, location }); // never asked
  const { messages } = (await call('GET', '/api/messages', undefined, session)).body;
  assert.equal(messages.length, 1);
  assert.equal(messages[0].requested, true);
  assert.deepEqual((await call('GET', '/api/locate', undefined, session)).body, { id, status: 'answered', messageId: messages[0].id });
  await until(() => pushes.length === 1);
  assert.match(pushes[0].body.aps.alert.body, /board is here/);
  assert.ok((await call('POST', '/api/locate', undefined, session)).body.id > id);
});

test('the app hears that the board is off or does not answer', async () => {
  const session = await signIn();
  assert.equal((await call('POST', '/api/locate', undefined, session)).status, 503);
  assert.equal((await call('GET', '/api/locate', undefined, session)).body.status, 'none');
  await connectBoard();
  await call('POST', '/api/locate', undefined, session);
  time += 3 * 60_000;
  assert.equal((await call('GET', '/api/locate', undefined, session)).body.status, 'expired');
});

test('a board that reconnects gets the open question again and replaces its old connection', async () => {
  const session = await signIn();
  const old = await connectBoard();
  const { id } = (await call('POST', '/api/locate', undefined, session)).body;
  const fresh = await connectBoard();
  await until(() => old.closed && fresh.received.includes(`locate ${id}\n`));
  await until(() => fresh.received.endsWith('\n\n')); // keepalive
  assert.equal((await call('POST', '/api/locate', undefined, session)).status, 200); // still connected
});

test('only the board can wait for questions and only the app can ask them', async () => {
  assert.equal((await call('POST', '/api/board/ticket', { token: 'wrong', ticket: TICKET })).status, 401);
  assert.equal((await call('POST', '/api/board/ticket', { token: BOARD, ticket: 'short' })).status, 400);
  assert.equal((await call('GET', '/api/board/wait', undefined, TICKET)).status, 401);
  await connectBoard();
  assert.equal((await call('GET', '/api/board/wait', undefined, TICKET)).status, 401); // works once
  assert.equal((await call('POST', '/api/locate')).status, 401);
  assert.equal((await call('POST', '/api/locate', undefined, BOARD)).status, 401);
  await call('POST', '/api/board/ticket', { token: BOARD, ticket: TICKET });
  time += 2 * 60_000;
  assert.equal((await call('GET', '/api/board/wait', undefined, TICKET)).status, 401); // too late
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
