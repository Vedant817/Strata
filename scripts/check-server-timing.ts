import assert from 'node:assert/strict';
import { timed, withServerTiming } from '../src/lib/server-timing';

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const [first, second] = await Promise.all([
  withServerTiming(async () => {
    await timed('first_only', () => wait(20));
    return new Response('first body', { headers: { 'cache-control': 'private, no-store' } });
  }),
  withServerTiming(async () => {
    await timed('second_only', () => wait(5));
    await timed('second_only', () => wait(5));
    await timed('never/expose?reader=secret', () => wait(0));
    return new Response('second body');
  }),
]);
assert.match(first.headers.get('server-timing')!, /first_only;dur=[\d.]+;desc="1 calls"/);
assert.ok(!first.headers.get('server-timing')!.includes('second_only'));
assert.match(second.headers.get('server-timing')!, /second_only;dur=[\d.]+;desc="2 calls"/);
assert.ok(!second.headers.get('server-timing')!.includes('first_only'));
assert.ok(!second.headers.get('server-timing')!.includes('secret'));
assert.equal(first.headers.get('cache-control'), 'private, no-store');
assert.equal(await first.text(), 'first body');
assert.equal(await second.text(), 'second body');
const redirect = await withServerTiming(async () => Response.redirect('https://example.invalid'));
assert.equal(redirect.status, 302);
assert.equal(await timed('outside', async () => 42), 42);
await assert.rejects(() => withServerTiming(async () => { throw new Error('control'); }));
console.log('ok concurrent request isolation, private labels, preserved bodies/cache headers, redirects and errors');
