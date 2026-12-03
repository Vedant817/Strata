import { and, gte, lte, lt, sql } from 'drizzle-orm';
import { readyDb } from '../db';
import { vitalHistograms } from '../db/schema';
import { parseVitalSample, utcDay, vitalBucket, VITAL_RETENTION_DAYS, type VitalMetric } from '../vitals';

export async function recordVitalSample(input: unknown, now = Date.now()): Promise<void> {
  const sample = parseVitalSample(input);
  const database = await readyDb();
  const day = utcDay(now);
  const rows = (['lcp', 'cls', 'interaction'] as VitalMetric[]).flatMap(metric => sample[metric] === undefined ? [] : [{
    day, page: sample.page, device: sample.device, metric, bucket: vitalBucket(metric, sample[metric]!), count: 1,
  }]);
  await database.batch([
    database.insert(vitalHistograms).values(rows).onConflictDoUpdate({
      target: [vitalHistograms.day, vitalHistograms.page, vitalHistograms.device, vitalHistograms.metric, vitalHistograms.bucket],
      set: { count: sql`${vitalHistograms.count} + 1` },
    }),
    database.delete(vitalHistograms).where(lt(vitalHistograms.day, day - VITAL_RETENTION_DAYS + 1)),
  ]);
}

export async function readVitalHistograms(now = Date.now()) {
  const database = await readyDb();
  const day = utcDay(now);
  return database.select().from(vitalHistograms).where(and(
    gte(vitalHistograms.day, day - VITAL_RETENTION_DAYS + 1), lte(vitalHistograms.day, day),
  ));
}
