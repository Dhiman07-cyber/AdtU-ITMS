import { describe, expect, it } from 'vitest';
import { CANONICAL_ROUTE_GEOMETRIES } from '../../../src/domains/route/data/canonical-route-geometries';
import { learnFixedRoutes } from '../learn-fixed-routes';

const coordinates = CANONICAL_ROUTE_GEOMETRIES.route_1.coordinates;
const first = coordinates[0];
const last = coordinates.at(-1)!;

function journey(tripId: string, reverse = false, offset = 0) {
  const line = Array.from({ length: 75 }, (_, index) => {
    const f = index / 74;
    return { lat: first.lat + f * (last.lat - first.lat) + offset * Math.sin(Math.PI * f), lng: first.lng + f * (last.lng - first.lng) };
  });
  line.splice(35, 0, ...Array(3).fill(line[34]));
  if (reverse) line.reverse();
  const samples = line.map((point, index) => ({
    ...point, routeId: 'route_1', accuracy: 7, capturedAt: new Date(index * 15_000).toISOString(),
  }));
  const stopEvidence = [{ ...samples[35], kind: 'boarded' as const }];
  return { tripId, samples, stopEvidence };
}

describe('offline fixed-route learning', () => {
  it('uses observed endpoint direction and reports repeated dwell with boarding evidence', () => {
    const incomplete = journey('incomplete');
    incomplete.samples = incomplete.samples.slice(15, 40);
    const report = learnFixedRoutes({
      source: 'synthetic',
      trips: [journey('morning-1'), journey('morning-2'), journey('return-1', true, 0.003), incomplete],
    });
    expect(report.rejected).toEqual([{ tripId: 'incomplete', reason: 'Campus endpoint is ambiguous' }]);
    expect(report.variants).toHaveLength(2);
    const [outbound, inbound] = report.variants;
    expect(outbound).toMatchObject({ direction: 'toward_campus', reviewRequired: true, geometryKind: 'observed_trace' });
    expect(outbound.candidateStops).toEqual([expect.objectContaining({ confidence: 'corroborated', tripIds: ['morning-1', 'morning-2'] })]);
    expect(inbound.direction).toBe('away_from_campus');
    expect(inbound.candidateStops).toEqual([]);
    expect(inbound.geometry.coordinates).not.toEqual([...outbound.geometry.coordinates].reverse());
  });

  it('keeps recurring geometry variants apart and validates the matcher boundary', () => {
    const report = learnFixedRoutes({
      source: 'synthetic',
      trips: [journey('a'), journey('b'), journey('c', false, 0.004), journey('d', false, 0.004)],
    }, match => ({
      line: match.tripId === 'a' ? match.observedLine : [...match.observedLine].reverse(),
      matcher: 'synthetic-adapter', roadDataset: 'synthetic-only',
    }));
    expect(report.variants.map(variant => variant.tripIds)).toEqual([['a', 'b'], ['c', 'd']]);
    expect(report.variants.map(variant => variant.geometryKind)).toEqual(['offline_match_candidate', 'observed_trace']);
  });
});
