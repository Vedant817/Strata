/** Launch regressions use an isolated OS-temp database, never the publication. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-auth-launch-'));
process.env.DATABASE_URL = `file:${path.join(scratch, 'qa.db')}`;
const { client, readyDb } = await import('../src/lib/db/index');
const { safeReturnTo } = await import('../src/lib/note-actions');
const { loginOptions, loginVerify } = await import('../src/lib/auth/webauthn');
await readyDb();
try {
  const unsafe = '/' + String.fromCharCode(92) + 'outside.example/path';
  console.log('redirect reproduction:', new URL(safeReturnTo(unsafe, '/'), 'https://strata.example').href);
  const url = new URL('https://strata.example');
  const options = await loginOptions(url);
  const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', origin: url.origin, challenge: options.challenge })).toString('base64url');
  const credential = { id: 'unknown', rawId: 'unknown', response: { clientDataJSON, authenticatorData: '', signature: '' } };
  const cookies = { get: () => undefined, set: () => {}, delete: () => {} } as any;
  const results = await Promise.all([loginVerify({ url, credential, cookies }), loginVerify({ url, credential, cookies })]);
  console.log('concurrent challenge reproduction:', JSON.stringify(results));
  assert.equal(safeReturnTo(unsafe, '/'), '/', 'backslash redirect must stay on this site');
  for (const value of ['//outside.example', '/\t/outside.example', '/\n/outside.example', '/\r/outside.example']) {
    assert.equal(safeReturnTo(value, '/'), '/', 'URL normalization must not create an external redirect');
  }
  assert.equal(safeReturnTo('/w/article?rev=1#note', '/'), '/w/article?rev=1#note');
  assert.equal(results.filter(r => !r.ok && r.error === 'That ceremony expired. Try again.').length, 1, 'only one concurrent request may consume the challenge');
  assert.equal(results.filter(r => !r.ok && r.error === 'That passkey was refused.').length, 1);
  console.log('8 auth launch assertions passed.');
} finally {
  client.close();
  console.log('Isolated database:', scratch);
}
