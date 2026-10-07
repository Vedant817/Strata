import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { client, readyDb } from '../src/lib/db';
import { recoverLegacyAnchor, type Anchor } from '../src/lib/repo/annotations';

// Default is a read-only audit. --apply snapshots the local DB before writing.
const apply = process.argv.includes('--apply');
if (apply && process.env.DATABASE_URL && !process.env.DATABASE_URL.startsWith('file:')) {
  throw new Error('Run this repair on a local snapshot; remote database writes are refused.');
}
try {
  await readyDb();
  const rows = (await client.execute(`select a.id,a.anchor,b.text from annotations a
    join blocks b on b.version_id=a.version_id and b.block_id=a.block_id
    where a.anchor is not null`)).rows;
  const repairs: Array<{ id: string; before: string; after: string }> = [];
  for (const row of rows) {
    try {
      const recovered = recoverLegacyAnchor(JSON.parse(String(row.anchor)) as Anchor, String(row.text));
      if (recovered) repairs.push({ id: String(row.id), before: String(row.anchor), after: JSON.stringify(recovered) });
    } catch { /* Malformed or uncertain anchors remain untouched. */ }
  }
  let repaired = 0;
  let backup: string | null = null;
  if (apply && repairs.length) {
    const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-anchor-backup-'));
    backup = path.join(backupDir, 'before-repair.db');
    await client.execute(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
    for (const repair of repairs) {
      const result = await client.execute({ sql: 'update annotations set anchor=? where id=? and anchor=?',
        args: [repair.after, repair.id, repair.before] });
      repaired += result.rowsAffected;
    }
  }
  console.log(JSON.stringify({ inspected: rows.length, recoverable: repairs.length, repaired, backup }));
} finally { client.close(); }
