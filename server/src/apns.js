// Sends notifications through Apple's push service (APNs) over HTTP/2, signed with a .p8 key.
import http2 from 'node:http2';
import { createPrivateKey, sign } from 'node:crypto';

const HOSTS = {
  production: 'https://api.push.apple.com',
  sandbox: 'https://api.sandbox.push.apple.com', // apps installed straight from Xcode
};
const TOKEN_LIFETIME_MS = 40 * 60_000; // Apple wants a new one every 20 to 60 minutes
const TIMEOUT_MS = 15_000;

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function defaultText({ requested, location }) {
  if (requested) return location ? 'The board is here. Tap to see where.' : 'The board could not find its location.';
  return location ? 'Tap to see where.' : 'The button was pressed.';
}

export class Apns {
  constructor({ key, keyId, teamId, bundleId, hosts = HOSTS, tls = {} }) {
    Object.assign(this, { keyId, teamId, bundleId, hosts, tls });
    this.key = createPrivateKey(key);
    this.jwt = null;
  }

  authToken(now = Date.now()) {
    if (!this.jwt || now - this.jwt.at > TOKEN_LIFETIME_MS) {
      const body = `${b64({ alg: 'ES256', kid: this.keyId })}.${b64({
        iss: this.teamId,
        iat: Math.floor(now / 1000),
      })}`;
      const signature = sign('sha256', Buffer.from(body), {
        key: this.key,
        dsaEncoding: 'ieee-p1363',
      });
      this.jwt = { at: now, value: `${body}.${signature.toString('base64url')}` };
    }
    return this.jwt.value;
  }

  /** Resolves to { ok, gone, status, reason }. `gone` means this phone should be forgotten. */
  send(device, message) {
    // The location itself is not in here: the app gets it from our own server.
    const body = message.text || defaultText(message);
    const payload = JSON.stringify({
      aps: { alert: { title: 'Button', body }, sound: 'default' },
      messageId: message.id,
    });
    return new Promise((resolve) => {
      const client = http2.connect(this.hosts[device.environment], this.tls);
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        client.destroy();
        resolve({ ok: false, gone: false, status: 0, reason: '', ...result });
      };
      const timer = setTimeout(() => finish({ reason: 'timeout' }), TIMEOUT_MS);
      client.on('error', (err) => finish({ reason: err.message }));

      const req = client.request({
        ':method': 'POST',
        ':path': `/3/device/${device.token}`,
        authorization: `bearer ${this.authToken()}`,
        'apns-topic': this.bundleId,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'content-type': 'application/json',
      });
      let status = 0;
      let answer = '';
      req.setEncoding('utf8');
      req.on('response', (headers) => (status = headers[':status']));
      req.on('data', (chunk) => (answer += chunk));
      req.on('error', (err) => finish({ reason: err.message }));
      req.on('end', () => {
        let reason = '';
        try {
          reason = JSON.parse(answer).reason ?? '';
        } catch {
          // A successful answer has no body.
        }
        finish({
          ok: status === 200,
          gone: status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered',
          status,
          reason,
        });
      });
      req.end(payload);
    });
  }
}
