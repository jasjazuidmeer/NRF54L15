import http from 'node:http';
import { BoardLink } from './board.js';
import { newToken, sha256, checkPassword, sameSecret, FailureLimit } from './auth.js';

const MAX_BODY = 4096;
const MAX_TEXT = 500;
const STREAMING = Symbol('the route keeps the response open');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'too large');
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'not valid JSON');
  }
  if (body === null || typeof body !== 'object') throw new HttpError(400, 'not a JSON object');
  return body;
}

/** Checks what the board sent. Returns null when the board found no location. */
function readLocation(location) {
  if (location === undefined || location === null) return null;
  const { latitude, longitude, accuracy } = location;
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90) throw new HttpError(400, 'latitude is wrong');
  if (!Number.isFinite(longitude) || Math.abs(longitude) > 180) throw new HttpError(400, 'longitude is wrong');
  if (!Number.isFinite(accuracy) || accuracy < 0) throw new HttpError(400, 'accuracy is wrong');
  return { latitude, longitude, accuracy };
}

const bearer = (req) => /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';

/**
 * @param store   where messages and phones are kept
 * @param boardToken secret of the board; it can only send
 * @param push    { send(device, message) } or null while Apple's key is not set up
 * @param board   the open connection to the board
 */
export function createApp({ store, boardToken, push, board = new BoardLink(), log = console.log }) {
  if (!boardToken || boardToken.length < 20) throw new Error('BOARD_TOKEN is missing or too short');
  const limit = new FailureLimit();

  async function notify(message) {
    const devices = store.devices();
    if (!push) {
      log(`message ${message.id}: stored, Apple push is not set up`);
      return;
    }
    for (const device of devices) {
      const result = await push.send(device, message);
      if (result.gone) store.forgetDevice(device.token);
      log(`message ${message.id}: push ${result.ok ? 'accepted' : `failed (${result.status} ${result.reason})`}`);
    }
  }

  function requireSession(req) {
    const session = store.findSession(sha256(bearer(req)));
    if (!session) throw new HttpError(401, 'sign in first');
    return session;
  }

  function guardFailures(req, ok) {
    // nginx sets X-Real-IP itself; without a proxy it is the socket address.
    const ip = req.headers['x-real-ip'] ?? req.socket.remoteAddress;
    if (limit.blocked(ip)) throw new HttpError(429, 'too many attempts, try again later');
    if (!ok()) {
      limit.add(ip);
      throw new HttpError(401, 'wrong secret');
    }
  }

  const routes = {
    'GET /health': async () => ({ ok: true }),

    // From the board. The token is in the body, because that is the simplest for the modem.
    'POST /api/messages': async (req) => {
      const { token, text = '', location, requestId } = await readJson(req);
      guardFailures(req, () => typeof token === 'string' && sameSecret(token, boardToken));
      if (typeof text !== 'string') throw new HttpError(400, 'text must be a string');
      const requested = requestId !== undefined;
      // The board repeats an answer when it missed our reply. Once is enough.
      if (requested && !board.isWaitingFor(requestId)) return { ok: true };
      const message = store.addMessage({
        text: text.trim().slice(0, MAX_TEXT),
        location: readLocation(location),
        requested,
      });
      if (requested) board.answered(message.id);
      notify(message).catch((err) => log(`message ${message.id}: ${err.message}`));
      return { ok: true, id: message.id };
    },

    'POST /api/board/ticket': async (req) => {
      const { token, ticket } = await readJson(req);
      guardFailures(req, () => typeof token === 'string' && sameSecret(token, boardToken));
      if (typeof ticket !== 'string' || !/^[0-9a-f]{32}$/.test(ticket)) {
        throw new HttpError(400, 'not a ticket');
      }
      board.addTicket(ticket);
      return { ok: true };
    },

    'GET /api/board/wait': async (req, res) => {
      if (!board.useTicket(bearer(req))) throw new HttpError(401, 'wrong ticket');
      board.connect(res);
      log('board connected');
      res.on('close', () => log('board connection closed'));
      return STREAMING;
    },

    // The app asks where the board is, and then looks here until there is an answer.
    'POST /api/locate': async (req) => {
      requireSession(req);
      const status = board.locate();
      if (!status) throw new HttpError(503, 'the board is not connected');
      return status;
    },

    'GET /api/locate': async (req) => {
      requireSession(req);
      return board.status();
    },

    'POST /api/login': async (req) => {
      const { password } = await readJson(req);
      guardFailures(
        req,
        () => typeof password === 'string' && checkPassword(password, store.passwordHash),
      );
      const token = newToken();
      store.addSession(sha256(token));
      return { token };
    },

    'POST /api/logout': async (req) => {
      requireSession(req);
      store.removeSession(sha256(bearer(req)));
      return { ok: true };
    },

    'GET /api/messages': async (req) => {
      requireSession(req);
      return { messages: store.latestMessages(100) };
    },

    'PUT /api/device': async (req) => {
      const session = requireSession(req);
      const { token, environment } = await readJson(req);
      if (typeof token !== 'string' || !/^[0-9a-f]{64,200}$/i.test(token)) {
        throw new HttpError(400, 'not a device token');
      }
      if (environment !== 'sandbox' && environment !== 'production') {
        throw new HttpError(400, 'environment must be sandbox or production');
      }
      store.setDevice(session, { token: token.toLowerCase(), environment });
      return { ok: true };
    },
  };

  return http.createServer(async (req, res) => {
    let status = 200;
    let body;
    try {
      const route = routes[`${req.method} ${req.url.split('?')[0]}`];
      if (!route) throw new HttpError(404, 'not found');
      body = await route(req, res);
      if (body === STREAMING) return;
    } catch (err) {
      status = err.status ?? 500;
      body = { error: err.status ? err.message : 'server error' };
      if (!err.status) log(err.stack);
    }
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  });
}
