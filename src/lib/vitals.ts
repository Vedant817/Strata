/** Fixed numeric histograms: no per-visit row or reader identifier is retained. */
export const VITAL_BUCKETS = {
  lcp: [0, ...Array.from({ length: 40 }, (_, i) => (i + 1) * 100), 4500, 5000, 6000, 8000, 10000, 15000, 30000, 60000, 120000],
  cls: [0, 0.005, 0.01, 0.02, 0.03, 0.05, 0.075, 0.1, 0.15, 0.2, 0.25, 0.5, 1, 2, 5, 10],
  interaction: [0, 16, 32, 48, 64, 96, 128, 160, 200, 300, 500, 1000, 2000, 5000, 10000, 30000, 60000, 120000],
} as const;
export type VitalMetric = keyof typeof VITAL_BUCKETS;
export type VitalSample = { page: 'home' | 'article' | 'other'; device: 'mobile' | 'desktop' } & Partial<Record<VitalMetric, number>>;
export const VITAL_RETENTION_DAYS = 28;
// Reporting guard, not a statistical guarantee or a Core Web Vitals requirement.
export const VITAL_MIN_SAMPLES = 100;
export const utcDay = (now: number) => Math.floor(now / 86_400_000);

export function parseVitalSample(value: unknown): VitalSample {
  if (!value || typeof value !== 'object') throw new Error('Invalid sample');
  const row = value as Record<string, unknown>;
  if (!['home', 'article', 'other'].includes(row.page as string) || !['mobile', 'desktop'].includes(row.device as string)) throw new Error('Invalid category');
  const sample = { page: row.page, device: row.device } as VitalSample;
  let metrics = 0;
  for (const metric of Object.keys(VITAL_BUCKETS) as VitalMetric[]) {
    const value = row[metric];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > VITAL_BUCKETS[metric].at(-1)!) throw new Error('Invalid metric');
    sample[metric] = value; metrics++;
  }
  if (!metrics) throw new Error('Missing metrics');
  return sample;
}

export function vitalBucket(metric: VitalMetric, value: number): number {
  const index = VITAL_BUCKETS[metric].findIndex(upper => value <= upper);
  if (index < 0 || !Number.isFinite(value) || value < 0) throw new Error('Invalid metric');
  return index;
}

export type VitalHistogramRow = { page: string; device: string; metric: VitalMetric; bucket: number; count: number };
export function summarizeVitals(rows: VitalHistogramRow[]) {
  const groups = new Map<string, VitalHistogramRow[]>();
  for (const row of rows) {
    if (!VITAL_BUCKETS[row.metric] || !Number.isSafeInteger(row.bucket) || VITAL_BUCKETS[row.metric][row.bucket] === undefined || !Number.isSafeInteger(row.count) || row.count <= 0) throw new Error('Invalid histogram');
    const key = `${row.page}/${row.device}/${row.metric}`;
    const group = groups.get(key) ?? []; group.push(row); groups.set(key, group);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([group, values]) => {
    values.sort((a, b) => a.bucket - b.bucket);
    const samples = values.reduce((sum, row) => sum + row.count, 0);
    const rank = Math.ceil(samples * 0.75);
    let cumulative = 0;
    const row = values.find(row => { cumulative += row.count; return cumulative >= rank; })!;
    const bounds = VITAL_BUCKETS[row.metric];
    return { group, samples, status: samples < VITAL_MIN_SAMPLES ? 'insufficient-data' : 'sampled-estimate',
      p75: { lower: bounds[row.bucket - 1] ?? 0, upper: bounds[row.bucket], lowerInclusive: row.bucket === 0 },
      diagnosticOnly: row.metric === 'interaction' };
  });
}
