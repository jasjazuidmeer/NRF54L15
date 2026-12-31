// Run this yourself to choose the app's password: npm run set-password
// It works at once and signs every phone out. Typing is hidden, and only a hash is stored.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { Store } from './store.js';
import { hashPassword } from './auth.js';

const silent = new Writable({ write: (_chunk, _enc, done) => done() });
const rl = createInterface({ input: process.stdin, output: silent, terminal: true });
const ask = (q) => new Promise((resolve) => (process.stdout.write(q), rl.question('', (a) => (process.stdout.write('\n'), resolve(a)))));

const first = await ask('New password (at least 12 characters): ');
const second = await ask('Again: ');
rl.close();
if (first.length < 12 || first !== second) {
  console.error(first !== second ? 'Not the same, nothing changed.' : 'Too short, nothing changed.');
  process.exit(1);
}
new Store(process.env.DATA_FILE ?? 'data/button.json').setPasswordHash(hashPassword(first));
console.log('Password set. You can sign in now.');
