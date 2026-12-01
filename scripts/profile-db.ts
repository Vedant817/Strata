/** Read-only SELECT 1 probe. No application repositories or migrations are imported. */
import { createClient } from '@libsql/client';
import { timed, withServerTiming } from '../src/lib/server-timing';
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for the read-only probe.');
const client = createClient({ url: process.env.DATABASE_URL, authToken: process.env.DATABASE_AUTH_TOKEN,
  fetch: (request: Request) => timed('db_http', () => fetch(request)),
});
try {
  for (let run = 1; run <= 3; run++) {
    const response = await withServerTiming(async () => {
      await timed('query', async () => { await client.execute('SELECT 1'); });
      return new Response(null);
    });
    console.log(JSON.stringify({ run, remote: !process.env.DATABASE_URL.startsWith('file:'), timing: response.headers.get('server-timing') }));
  }
} finally { client.close(); }
