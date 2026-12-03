/** Read-only production report; never run migrations just to inspect measurements. */
export {};
process.env.STRATA_SKIP_MIGRATE = '1';
const { readVitalHistograms } = await import('../src/lib/repo/vitals');
const { summarizeVitals, VITAL_MIN_SAMPLES, VITAL_RETENTION_DAYS } = await import('../src/lib/vitals');
const { client } = await import('../src/lib/db');
try {
  const groups = summarizeVitals(await readVitalHistograms());
  console.log(JSON.stringify({ windowDays: VITAL_RETENTION_DAYS, minimumSamples: VITAL_MIN_SAMPLES,
    status: groups.length && groups.every(group => group.status === 'sampled-estimate') ? 'sampled-estimate' : 'insufficient-data', groups,
    note: 'Bucket intervals from sampled visits; counts below the reporting minimum are insufficient. Counts above it do not guarantee representativeness. Interaction is diagnostic, not field INP.',
  }, null, 2));
} finally { client.close(); }
