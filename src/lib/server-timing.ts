import { AsyncLocalStorage } from 'node:async_hooks';

type Measurements = Map<string, { duration: number; count: number }>;
const storage = new AsyncLocalStorage<Measurements>();

/** Fixed labels and numeric durations only; never SQL, URLs or reader state. */
export async function timed<T>(label: string, operation: () => Promise<T>): Promise<T> {
  const measurements = storage.getStore();
  if (!measurements) return operation();
  const start = performance.now();
  try { return await operation(); }
  finally {
    const previous = measurements.get(label) ?? { duration: 0, count: 0 };
    measurements.set(label, { duration: previous.duration + performance.now() - start, count: previous.count + 1 });
  }
}

export async function withServerTiming(operation: () => Promise<Response>): Promise<Response> {
  const measurements: Measurements = new Map();
  return storage.run(measurements, async () => {
    const start = performance.now();
    const response = await operation();
    const metrics = [`ssr;dur=${(performance.now() - start).toFixed(1)}`];
    for (const [label, measurement] of measurements) {
      if (!/^[a-z_]+$/.test(label)) continue;
      metrics.push(`${label};dur=${measurement.duration.toFixed(1)};desc="${measurement.count} calls"`);
    }
    // Redirect responses may have immutable headers. They have no article work
    // to profile, so avoid wrapping their stream merely to add instrumentation.
    try { response.headers.set('server-timing', metrics.join(', ')); } catch {}
    return response;
  });
}
