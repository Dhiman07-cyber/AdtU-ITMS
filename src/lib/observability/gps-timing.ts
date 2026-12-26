import { metrics } from './metrics';

export function sampleGpsRequest(requestId?: string): boolean {
  return Boolean(requestId && /^[0-9a-f-]{36}$/i.test(requestId) && Number.parseInt(requestId.slice(-1), 16) === 0);
}

export function startGpsTimer(stage: string, requestId?: string): () => void {
  if (!sampleGpsRequest(requestId)) return () => {};
  const startedAt = performance.now();
  return () => metrics.timer('gps_stage_duration_seconds', 'Sampled GPS stage latency', performance.now() - startedAt, { stage });
}
