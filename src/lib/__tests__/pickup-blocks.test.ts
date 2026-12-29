import { describe, it, expect } from 'vitest';
import {
  ALLOWED_BLOCK_DURATION_HOURS,
  BLOCK_DURATION_OPTIONS,
  DEFAULT_BLOCK_DURATION_HOURS,
  formatBlockRemaining,
  getPickupBlockStatus,
  isPickupBlockActive,
  isValidBlockDurationHours,
} from '../pickup-blocks';

describe('pickup-blocks constants and helpers', () => {
  it('defines default duration as 3 hours with exact allowlisted options', () => {
    expect(DEFAULT_BLOCK_DURATION_HOURS).toBe(3);
    expect(BLOCK_DURATION_OPTIONS.map((o) => o.hours)).toEqual([3, 5, 24, 72, 120, 168]);
    for (const h of [3, 5, 24, 72, 120, 168]) {
      expect(ALLOWED_BLOCK_DURATION_HOURS.has(h)).toBe(true);
      expect(isValidBlockDurationHours(h)).toBe(true);
    }
    expect(isValidBlockDurationHours(0)).toBe(false);
    expect(isValidBlockDurationHours(-3)).toBe(false);
    expect(isValidBlockDurationHours(10)).toBe(false);
    expect(isValidBlockDurationHours(3.5)).toBe(false);
    expect(isValidBlockDurationHours('3')).toBe(false);
  });

  it('computes active/expired/unblocked statuses deterministically', () => {
    const now = Date.parse('2026-12-27T12:00:00.000Z');
    const future = '2026-12-27T15:00:00.000Z';
    const past = '2026-12-27T11:59:59.000Z';

    expect(isPickupBlockActive({ active: true, expires_at: future }, now)).toBe(true);
    expect(getPickupBlockStatus({ active: true, expires_at: future }, now)).toBe('active');

    expect(isPickupBlockActive({ active: true, expires_at: past }, now)).toBe(false);
    expect(getPickupBlockStatus({ active: true, expires_at: past }, now)).toBe('expired');

    expect(isPickupBlockActive({ active: false, expires_at: future }, now)).toBe(false);
    expect(getPickupBlockStatus({ active: false, expires_at: future }, now)).toBe('unblocked');

    expect(isPickupBlockActive({ active: true, expires_at: null }, now)).toBe(true);
    expect(getPickupBlockStatus({ active: true, expires_at: null }, now)).toBe('active');
  });

  it('formats remaining durations concisely', () => {
    const now = Date.parse('2026-12-27T12:00:00.000Z');
    expect(formatBlockRemaining('2026-12-27T12:45:00.000Z', now)).toBe('45m left');
    expect(formatBlockRemaining('2026-12-27T14:30:00.000Z', now)).toBe('2h 30m left');
    expect(formatBlockRemaining('2026-12-27T15:00:00.000Z', now)).toBe('3h left');
    expect(formatBlockRemaining('2026-12-30T12:00:00.000Z', now)).toBe('3d left');
    expect(formatBlockRemaining('2026-12-30T14:00:00.000Z', now)).toBe('3d 2h left');
    expect(formatBlockRemaining('2026-12-27T11:00:00.000Z', now)).toBe('Expired');
  });
});
