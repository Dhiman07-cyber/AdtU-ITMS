import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

/** One bounded worker per participant. Missed slots are skipped, never replayed as a burst. */
export async function pace<T>(
  participants: T[], durationMs: number, intervalMs: number, action: (participant: T) => Promise<void>,
) {
  const start = performance.now();
  const end = start + durationMs;
  const driftSamples: number[] = [];
  const workers = participants.map(async (participant, index) => {
    const offset = index / participants.length * intervalMs;
    const scheduled = Math.max(0, Math.ceil((durationMs - offset) / intervalMs));
    let slot = start + offset;
    let submitted = 0;
    while (slot < end) {
      const delay = slot - performance.now();
      if (delay > 0) await sleep(delay);
      const actual = performance.now();
      if (actual >= end) break;
      driftSamples.push(Math.max(0, actual - slot));
      submitted++;
      await action(participant);
      slot += intervalMs;
      const availableAt = Math.min(end, performance.now());
      if (slot < availableAt) slot += Math.ceil((availableAt - slot) / intervalMs) * intervalMs;
    }
    return { submitted, missed: scheduled - submitted };
  });
  const [counts] = await Promise.all([Promise.all(workers), sleep(durationMs)]);
  driftSamples.sort((a, b) => a - b);
  const percentile = (fraction: number) => driftSamples[Math.floor((driftSamples.length - 1) * fraction)] ?? null;
  return {
    scheduledSeconds: durationMs / 1000,
    elapsedSeconds: (performance.now() - start) / 1000,
    submitted: counts.reduce((sum, worker) => sum + worker.submitted, 0),
    missed: counts.reduce((sum, worker) => sum + worker.missed, 0),
    schedulingDriftMs: { p50: percentile(0.50), p95: percentile(0.95), p99: percentile(0.99) },
  };
}
