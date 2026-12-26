import { describe, expect, it } from 'vitest';
import { projectPointToPolyline, haversineMeters } from '@/domains/route/services/route-alignment-engine';
import { getOrCreateCachedRoute, haversineDistance } from '../route-alignment-engine';

const points = [
  { lat: 26.148, lng: 91.738 },
  { lat: 26.149, lng: 91.740 },
  { lat: 26.150, lng: 91.739 },
  { lat: 26.148, lng: 91.738 },
];

describe('assigned-route distance parity', () => {
  it('shares identical geodesic distances in either direction across a loop', () => {
    const cached = getOrCreateCachedRoute('phase1-loop-distance-fixture', points);
    expect(cached).not.toBeNull();
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i];
      const b = points[i + 1];
      expect(haversineDistance(a, b)).toBe(haversineMeters(a.lat, a.lng, b.lat, b.lng));
      expect(haversineDistance(a, b)).toBe(haversineDistance(b, a));
    }
  });

  it('preserves the direction-independent corridor distance for a nearby fix', () => {
    const fix = { lat: 26.149, lng: 91.7394 };
    expect(projectPointToPolyline(fix, points).crossTrackDistanceMeters)
      .toBeCloseTo(projectPointToPolyline(fix, [...points].reverse()).crossTrackDistanceMeters, 6);
    expect(haversineDistance(fix, fix)).toBe(0);
  });
});
