import type { APIRoute } from 'astro';
import { parseVitalSample } from '../../lib/vitals';
import { recordVitalSample } from '../../lib/repo/vitals';

let windowStart = 0;
let received = 0;
/** Anonymous numeric samples only: no URL, text, cookies, account or IP is logged. */
export const POST: APIRoute = async ({ request }) => {
  const origin = request.headers.get('origin');
  const expected = new URL(request.url);
  if (!origin || origin !== expected.origin) return new Response(null, { status: 403 });
  if (request.headers.get('dnt') === '1' || request.headers.get('sec-gpc') === '1') return new Response(null, { status: 204 });
  const now = Date.now();
  if (now - windowStart > 60_000) { windowStart = now; received = 0; }
  if (++received > 120) return new Response(null, { status: 429 });
  if (Number(request.headers.get('content-length')) > 512) return new Response(null, { status: 413 });
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  let bytes = new Uint8Array();
  let sample;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (bytes.length + value.length > 512) { await reader.cancel(); return new Response(null, { status: 413 }); }
      const joined = new Uint8Array(bytes.length + value.length);
      joined.set(bytes); joined.set(value, bytes.length); bytes = joined;
    }
    sample = parseVitalSample(JSON.parse(new TextDecoder().decode(bytes)));
  } catch { return new Response(null, { status: 400 }); }
  try {
    await recordVitalSample(sample);
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  } catch {
    // A failed write must not masquerade as a collected sample or malformed input.
    console.error('[strata] vitals aggregate write failed');
    return new Response(null, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
};
