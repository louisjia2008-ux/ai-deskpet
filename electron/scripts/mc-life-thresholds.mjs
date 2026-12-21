export const thresholdOptions = {
  'max-deaths-per-15': { type: 'string' },
  'max-failed-runs': { type: 'string' },
  'max-model-calls': { type: 'string' },
};

export const defaultThresholds = { maxDeathsPer15: 1, maxFailedRuns: 0, maxModelCalls: 0 };

export function parseThresholds(values) {
  const thresholds = { ...defaultThresholds };
  for (const [flag, key] of [
    ['max-deaths-per-15', 'maxDeathsPer15'], ['max-failed-runs', 'maxFailedRuns'], ['max-model-calls', 'maxModelCalls'],
  ]) {
    if (values[flag] === undefined) continue;
    const n = Number(values[flag]);
    if (String(values[flag]).trim() === '' || !Number.isFinite(n) || n < 0 || (key !== 'maxDeathsPer15' && !Number.isSafeInteger(n))) {
      throw new Error(`--${flag} 的数值无效`);
    }
    thresholds[key] = n;
  }
  return thresholds;
}
