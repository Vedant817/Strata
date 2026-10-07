/** npm run build first. This server seeds and serves only a new OS-temp database. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-reader-launch-'));
const env = { ...process.env, DATABASE_URL: `file:${path.join(temp, 'qa.db')}`, DATABASE_AUTH_TOKEN: '',
  HOST: '127.0.0.1', PORT: '4333', SITE_URL: 'http://localhost:4333',
  BREVO_API_KEY: '', RESEND_API_KEY: '', OPENROUTER_API_KEY: '', GROQ_API_KEY: '', OPENAI_API_KEY: '' };
const seed = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/seed.ts'], { env, windowsHide: true, stdio: 'pipe' });
if (seed.status !== 0) throw new Error(seed.stderr.toString());
console.log(`Isolated reader QA: http://localhost:4333; database: ${path.join(temp, 'qa.db')}`);
const server = spawn(process.execPath, ['dist/server/entry.mjs'], { env, windowsHide: true, stdio: 'inherit' });
let stopped = false;
function stop() { if (stopped) return; stopped = true; server.kill(); }
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
server.on('exit', (code) => { process.exitCode = stopped ? 0 : code ?? 1; });
