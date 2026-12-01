import type { APIRoute } from 'astro';

let windowStart = 0;
let received = 0;
/** Anonymous numeric samples only: no URL, text, cookies, account or IP is logged. */
export const POST: APIRoute = async ({ request }) => {
  const origin = request.headers.get('origin');
  const expected = new URL(request.url);
  if (!origin || origin !== expected.origin) return new Response(null, { status: 403 });
  const now = Date.now();
  if (now - windowStart > 60_000) { windowStart = now; received = 0; }
  if (++received > 120) return new Response(null, { status: 429 });
  if (Number(request.headers.get('content-length')) > 512) return new Response(null, { status: 413 });
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  let bytes = new Uint8Array();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (bytes.length + value.length > 512) { await reader.cancel(); return new Response(null, { status: 413 }); }
      const joined = new Uint8Array(bytes.length + value.length);
      joined.set(bytes); joined.set(value, bytes.length); bytes = joined;
    }
    const sample = JSON.parse(new TextDecoder().decode(bytes));
    if (!['home', 'article', 'other'].includes(sample.page) || !['mobile', 'desktop'].includes(sample.device)) throw new Error();
    const metrics: Record<string, number> = {};
    for (const key of ['lcp', 'cls', 'interaction']) {
      const value = sample[key];
      if (value === undefined) continue;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > (key === 'cls' ? 10 : 120_000)) throw new Error();
      metrics[key] = value;
    }
    if (!Object.keys(metrics).length) throw new Error();
    console.info(JSON.stringify({ event: 'strata.vitals', page: sample.page, device: sample.device, ...metrics }));
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  } catch { return new Response(null, { status: 400 }); }
};
