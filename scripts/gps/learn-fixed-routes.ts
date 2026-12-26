import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { CANONICAL_ROUTE_GEOMETRIES, getCanonicalStopsForRoute, type LatLng } from '../../src/domains/route/data/canonical-route-geometries';
import { haversineMeters, projectPointToPolyline } from '../../src/domains/route/services/route-alignment-engine';

const CAMPUS = { lat: 26.2019, lng: 91.8615 };
const CAMPUS_RADIUS = 180;
const VARIANT_DISTANCE = 60;
const STOP_RADIUS = 35;
const MAX_GAP_MS = 90_000;
type Direction = 'toward_campus' | 'away_from_campus';
interface Sample extends LatLng {
  capturedAt: string;
  accuracy: number;
  routeId: string;
  busId?: string;
}
interface StopEvidence extends LatLng {
  capturedAt: string;
  kind: 'waiting' | 'acknowledged' | 'boarded' | 'dispatch';
}
interface Trip {
  tripId: string;
  samples: Sample[];
  stopEvidence?: StopEvidence[];
}
interface Dataset {
  source: 'synthetic' | 'field';
  trips: Trip[];
}
interface Journey {
  tripId: string;
  routeId: string;
  direction: Direction;
  samples: Sample[];
  observedLine: LatLng[];
  evidence: StopEvidence[];
}
export type MatchJourney = (journey: Journey) => {
  line: LatLng[];
  matcher: string;
  roadDataset: string;
} | null;

const distance = (a: LatLng, b: LatLng) => haversineMeters(a.lat, a.lng, b.lat, b.lng);
const validPoint = (point: LatLng) => Number.isFinite(point.lat) && Math.abs(point.lat) <= 90 &&
  Number.isFinite(point.lng) && Math.abs(point.lng) <= 180;
const time = (point: { capturedAt: string }) => Date.parse(point.capturedAt);
const coordinate = ({ lat, lng }: LatLng) => ({ lat, lng });

function assess(trip: Trip): Journey | string {
  const routeId = trip.samples[0]?.routeId;
  if (!routeId || !Object.hasOwn(CANONICAL_ROUTE_GEOMETRIES, routeId)) return 'Unknown assigned route';
  if (trip.samples.some(sample => sample.routeId !== routeId)) return 'Mixed route IDs';
  const buses = new Set(trip.samples.map(sample => sample.busId).filter(Boolean));
  if (buses.size > 1) return 'Mixed bus IDs';
  const slots = new Set<number>();
  const validSamples = trip.samples.filter(point => validPoint(point) && Number.isFinite(time(point)) &&
    Number.isFinite(point.accuracy) && point.accuracy > 0 && point.accuracy <= 40);
  const samples = validSamples.sort((a, b) => time(a) - time(b)).filter(point => {
    const slot = Math.floor(time(point) / 15_000);
    if (slots.has(slot)) return false;
    slots.add(slot);
    return true;
  });
  if (samples.length < 8 || samples.length < trip.samples.length * 0.75) return 'Insufficient valid samples';
  if (samples.some((point, index) => index > 0 && (
    time(point) - time(samples[index - 1]) > MAX_GAP_MS ||
    distance(point, samples[index - 1]) / ((time(point) - time(samples[index - 1])) / 1000) > 36
  ))) return 'Gap or implausible movement';

  const first = samples[0];
  const last = samples[samples.length - 1];
  const firstNearCampus = distance(first, CAMPUS) <= CAMPUS_RADIUS;
  const lastNearCampus = distance(last, CAMPUS) <= CAMPUS_RADIUS;
  if (firstNearCampus === lastNearCampus) return 'Campus endpoint is ambiguous';
  const route = CANONICAL_ROUTE_GEOMETRIES[routeId].coordinates;
  const townAnchor = route[0];
  if (distance(firstNearCampus ? last : first, townAnchor) > 450) return 'Opposite route endpoint was not observed';
  const direction = firstNearCampus ? 'away_from_campus' : 'toward_campus';
  const evidence = (trip.stopEvidence ?? []).filter(point => validPoint(point) && Number.isFinite(time(point)));
  return { tripId: trip.tripId, routeId, direction, samples, observedLine: samples.map(coordinate), evidence };
}

function separation(points: LatLng[], line: LatLng[]): number {
  const count = Math.min(points.length, 64);
  const errors = Array.from({ length: count }, (_, index) => {
    const point = points[Math.round(index * (points.length - 1) / (count - 1))];
    return projectPointToPolyline(point, line).crossTrackDistanceMeters;
  }).sort((a, b) => a - b);
  return errors[Math.floor(0.9 * (errors.length - 1))];
}

function stopCandidates(journeys: Journey[], line: LatLng[]) {
  const approved = getCanonicalStopsForRoute(journeys[0].routeId);
  const clusters: Array<{
    point: LatLng; progressMeters: number; journeys: Set<string>; supportingEvidence: Set<StopEvidence['kind']>;
  }> = [];
  for (const journey of journeys) {
    const samples = journey.samples;
    for (let start = 0; start < samples.length; start++) {
      const anchor = samples[start];
      let end = start;
      while (end + 1 < samples.length && distance(anchor, samples[end + 1]) <= 22) end++;
      const duration = time(samples[end]) - time(anchor);
      if (duration < 30_000) continue;
      start = end;
      if (duration > 180_000 || distance(anchor, samples[0]) < 65 || distance(anchor, samples.at(-1)!) < 65) continue;
      const progress = projectPointToPolyline(anchor, line);
      if (progress.crossTrackDistanceMeters > STOP_RADIUS) continue;
      let cluster = clusters.find(item => distance(anchor, item.point) <= STOP_RADIUS &&
        Math.abs(item.progressMeters - progress.routeProgressMeters) <= 65);
      if (!cluster) {
        cluster = { point: coordinate(anchor), progressMeters: progress.routeProgressMeters, journeys: new Set(), supportingEvidence: new Set() };
        clusters.push(cluster);
      }
      cluster.journeys.add(journey.tripId);
      for (const evidence of journey.evidence) {
        if (distance(evidence, anchor) <= STOP_RADIUS && Math.abs(time(evidence) - time(anchor)) <= 120_000) {
          cluster.supportingEvidence.add(evidence.kind);
        }
      }
    }
  }
  return clusters.filter(cluster => cluster.journeys.size >= 2).sort((a, b) => a.progressMeters - b.progressMeters)
    .map(({ point, progressMeters, journeys, supportingEvidence }) => {
      const approvedStop = approved.find(stop => distance(stop, point) <= 50);
      return {
        point, progressMeters: Math.round(progressMeters), tripIds: [...journeys],
        evidence: [...supportingEvidence], nearbyApprovedStop: approvedStop?.name ?? null,
        confidence: approvedStop || supportingEvidence.has('boarded') ? 'corroborated' : 'repeated_dwell',
        reviewRequired: true,
      };
    });
}

export function learnFixedRoutes(dataset: Dataset, match?: MatchJourney) {
  if (!['synthetic', 'field'].includes(dataset.source) || dataset.trips.length > 128) throw new Error('Expected a labeled, bounded trace export');
  const seen = new Set<string>();
  const rejected: Array<{ tripId: string; reason: string }> = [];
  const groups = new Map<string, Journey[][]>();
  for (const trip of dataset.trips) {
    if (!trip.tripId || seen.has(trip.tripId) || trip.samples.length > 1200) throw new Error('Duplicate trip or trace limit exceeded');
    seen.add(trip.tripId);
    const journey = assess(trip);
    if (typeof journey === 'string') {
      rejected.push({ tripId: trip.tripId, reason: journey });
      continue;
    }
    const key = `${journey.routeId}:${journey.direction}`;
    const variants = groups.get(key) ?? [];
    const variant = variants.find(cluster => {
      const exemplar = cluster[0].observedLine;
      return Math.max(separation(journey.observedLine, exemplar), separation(exemplar, journey.observedLine)) <= VARIANT_DISTANCE;
    });
    if (variant) variant.push(journey);
    else variants.push([journey]);
    groups.set(key, variants);
  }
  const variants = [...groups.values()].flatMap(groupsByDirection => groupsByDirection.map(journeys => {
    const representative = [...journeys].sort((a, b) => b.samples.length - a.samples.length)[0];
    const { routeId, tripId, direction, observedLine } = representative;
    const proposedMatch = journeys.length >= 2 ? match?.(representative) : undefined;
    const matched = proposedMatch?.matcher && proposedMatch.roadDataset && proposedMatch.line.length > 1 &&
      proposedMatch.line.every(validPoint) && distance(proposedMatch.line[0], observedLine[0]) < 120 &&
      distance(proposedMatch.line.at(-1)!, observedLine.at(-1)!) < 120 &&
      separation(observedLine, proposedMatch.line) <= 70 ? proposedMatch : undefined;
    const line = matched?.line ?? observedLine;
    const existing = CANONICAL_ROUTE_GEOMETRIES[routeId];
    const geometry = { type: 'LineString', coordinates: line.map(({ lat, lng }) => [lng, lat]) };
    return {
      routeId, direction, referenceVersion: existing.sourceVersion, exemplarTripId: tripId,
      candidateVersion: createHash('sha256').update(JSON.stringify({ routeId, direction, geometry })).digest('hex'),
      tripIds: journeys.map(journey => journey.tripId), reviewRequired: true,
      confidence: journeys.length >= 3 ? 'repeated' : journeys.length === 2 ? 'limited' : 'single_journey',
      geometryKind: matched ? 'offline_match_candidate' : 'observed_trace',
      roadDataset: matched?.roadDataset ?? null, matcher: matched?.matcher ?? null,
      geometry,
      p90ReferenceOffsetMeters: Math.round(separation(line, existing.coordinates)),
      candidateStops: stopCandidates(journeys, line),
    };
  }));
  return { source: dataset.source, variants, rejected };
}

if (require.main === module) {
  const inputPath = process.argv[2];
  if (!inputPath) throw new Error('Usage: node --import tsx scripts/gps/learn-fixed-routes.ts trace-export.json');
  const input = JSON.parse(readFileSync(inputPath, 'utf8')) as Dataset;
  process.stdout.write(JSON.stringify(learnFixedRoutes(input), null, 2) + '\n');
}
