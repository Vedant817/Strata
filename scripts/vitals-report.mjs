import readline from 'node:readline';
const groups = new Map();
for await (const line of readline.createInterface({ input: process.stdin })) {
  try {
    const row = JSON.parse(line.slice(line.indexOf('{')));
    if (row.event !== 'strata.vitals') continue;
    const key = `${row.page}/${row.device}`;
    const group = groups.get(key) || { lcp: [], cls: [], interaction: [] };
    for (const name of Object.keys(group)) if (Number.isFinite(row[name])) group[name].push(row[name]);
    groups.set(key, group);
  } catch { /* Ignore unrelated runtime log lines. */ }
}
for (const [group, metrics] of groups) {
  for (const [metric, values] of Object.entries(metrics)) {
    values.sort((a, b) => a - b);
    if (values.length) console.log(`${group} ${metric}: p75=${values[Math.ceil(values.length * 0.75) - 1]} samples=${values.length} status=${values.length < 100 ? 'insufficient-data' : 'sampled-estimate'}`);
  }
}
if (!groups.size) console.log('insufficient-data: no samples in this log export');
