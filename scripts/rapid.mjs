import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// An isolated database even when the checkout contains remote production credentials.
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-rapid-'));
const env = { ...process.env, DATABASE_URL: `file:${path.join(temp, 'qa.db')}`, DATABASE_AUTH_TOKEN: '', BREVO_API_KEY: '', RESEND_API_KEY: '', OPENAI_API_KEY: '', GROQ_API_KEY: '', OPENROUTER_API_KEY: '' };
const scripts = process.argv.slice(2);
const gates = scripts.length ? scripts : ['db:seed', 'verify', 'build', 'perf:budget', 'test:performance', 'test:vitals', 'test:publication-access', 'test:private-participation', 'test:annotation-privacy', 'test:note-boundaries', 'test:import:formats', 'test:compress', 'test:anchors', 'test:sandbox'];
for (const gate of gates) {
  console.log(`\n=== ${gate} ===`);
  const child = spawn(process.execPath, [process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), 'run', gate], { env, stdio: 'inherit', windowsHide: true });
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
  if (code !== 0) { process.exitCode = code || 1; break; }
}
console.log(`Isolated test artifacts: ${temp}`);
