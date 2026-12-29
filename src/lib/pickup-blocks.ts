/**
 * Shared Alpha V1 Pickup Block constants & pure helpers.
 *
 * Block durations are strictly allowlisted and expires_at is always computed
 * server-side from PostgreSQL clock_timestamp(). Maximum block duration (7d)
 * aligns cleanly with the 7-day Fleet Map retention window.
 */

export const DEFAULT_BLOCK_DURATION_HOURS = 3;
export const BLOCK_RETENTION_DAYS = 7;

export interface BlockDurationOption {
  hours: number;
  label: string;
  shortLabel: string;
}

export const BLOCK_DURATION_OPTIONS: readonly BlockDurationOption[] = [
  { hours: 3, label: '3 hours', shortLabel: '3h' },
  { hours: 5, label: '5 hours', shortLabel: '5h' },
  { hours: 24, label: '24 hours', shortLabel: '24h' },
  { hours: 72, label: '3 days', shortLabel: '3d' },
  { hours: 120, label: '5 days', shortLabel: '5d' },
  { hours: 168, label: '7 days', shortLabel: '7d' },
] as const;

export const ALLOWED_BLOCK_DURATION_HOURS = new Set<number>(
  BLOCK_DURATION_OPTIONS.map((o) => o.hours)
);

export type PickupBlockStatus = 'active' | 'expired' | 'unblocked';

export function isValidBlockDurationHours(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && ALLOWED_BLOCK_DURATION_HOURS.has(value);
}

export function isPickupBlockActive(
  block: { active?: boolean | null; expires_at?: string | null },
  nowMs: number = Date.now()
): boolean {
  if (!block.active) return false;
  if (!block.expires_at) return true;
  const expiresMs = Date.parse(block.expires_at);
  return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

export function getPickupBlockStatus(
  block: { active?: boolean | null; expires_at?: string | null },
  nowMs: number = Date.now()
): PickupBlockStatus {
  if (!block.active) return 'unblocked';
  if (!block.expires_at) return 'active';
  const expiresMs = Date.parse(block.expires_at);
  if (!Number.isFinite(expiresMs)) return 'active';
  return expiresMs > nowMs ? 'active' : 'expired';
}

export function formatBlockRemaining(
  expiresAt?: string | null,
  nowMs: number = Date.now()
): string {
  if (!expiresAt) return 'Active';
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs)) return 'Active';
  const diffMs = expiresMs - nowMs;
  if (diffMs <= 0) return 'Expired';
  const totalMinutes = Math.ceil(diffMs / 60_000);
  if (totalMinutes < 60) return `${totalMinutes}m left`;
  const totalHours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (totalHours < 24) {
    return remMinutes > 0 ? `${totalHours}h ${remMinutes}m left` : `${totalHours}h left`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${days}d ${remHours}h left` : `${days}d left`;
}
