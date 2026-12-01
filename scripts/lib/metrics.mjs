export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function worstCls(previous, value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('Missing or invalid CLS measurement');
  return Math.max(previous ?? 0, value);
}
