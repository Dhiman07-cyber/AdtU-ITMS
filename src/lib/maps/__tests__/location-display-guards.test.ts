import { describe,expect,it } from 'vitest';
import {
	getDriverGpsStatus,
	haversineMeters,
	isImpossibleJump,
	isNewerTimestamp,
	isValidLatLng,
    isFreshBusFix,
    isWithinGuwahatiBounds,
	shouldEmitDisplayUpdate,
} from '../location-display-guards';
import { engineFromMapProvider } from '../map-provider-types';

describe('location-display-guards', () => {
    it('marks driver GPS live only with an accepted, fresh fix and no current failure', () => {
        const accepted = Date.parse('2026-12-21T07:15:00Z');
        expect(getDriverGpsStatus(undefined, null, accepted)).toBe('waiting');
        expect(getDriverGpsStatus(accepted, 'rejected', accepted)).toBe('rejected');
        expect(getDriverGpsStatus(accepted, 'offline', accepted)).toBe('offline');
        expect(getDriverGpsStatus(accepted, null, accepted + 29_999)).toBe('live');
        expect(getDriverGpsStatus(accepted, null, accepted + 30_000)).toBe('stale');
    });
    it('expires a silent driver fix even while the student remains connected', () => {
        const captured = Date.parse('2026-10-18T07:15:00Z');
        expect(isFreshBusFix(captured, captured + 29_999)).toBe(true);
        expect(isFreshBusFix(captured, captured + 30_000)).toBe(false);
        expect(isFreshBusFix(NaN, captured)).toBe(false);
        expect(isFreshBusFix(captured + 60_000, captured)).toBe(false);
    });

    it('isValidLatLng rejects out of range', () => {
        expect(isValidLatLng(91, 0)).toBe(false);
        expect(isValidLatLng(26, 190)).toBe(false);
        expect(isValidLatLng(26.14, 91.73)).toBe(true);
    });

    it('isWithinGuwahatiBounds enforces Guwahati PMTiles boundary', () => {
        expect(isWithinGuwahatiBounds(26.2019, 91.8615)).toBe(true); // ADTU Campus
        expect(isWithinGuwahatiBounds(26.00, 91.45)).toBe(true); // SW corner
        expect(isWithinGuwahatiBounds(26.35, 92.05)).toBe(true); // NE corner
        expect(isWithinGuwahatiBounds(26.44, 91.43)).toBe(false); // Nalbari (outside)
        expect(isWithinGuwahatiBounds(25.57, 91.89)).toBe(false); // Shillong (outside)
        expect(isWithinGuwahatiBounds(0, 0)).toBe(false);
        expect(isWithinGuwahatiBounds(NaN, 91.86)).toBe(false);
    });

    it('haversineMeters is small for nearby points', () => {
        const a = { lat: 26.144, lng: 91.736 };
        const b = { lat: 26.1441, lng: 91.7361 };
        const m = haversineMeters(a, b);
        expect(m).toBeGreaterThan(0);
        expect(m).toBeLessThan(50);
    });

    it('isNewerTimestamp allows slight skew', () => {
        const t0 = '2026-04-02T10:00:00.000Z';
        const t1 = '2026-04-02T10:00:00.200Z';
        expect(isNewerTimestamp(t1, t0)).toBe(true);
        expect(isNewerTimestamp(t0, t1)).toBe(true);

        const tooOld = '2026-04-02T09:59:59.000Z';
        expect(isNewerTimestamp(tooOld, t1)).toBe(false);
    });

    it('isImpossibleJump flags teleports', () => {
        const prev = { lat: 26.14, lng: 91.73, atMs: Date.now() };
        const next = {
            lat: 28.0,
            lng: 95.0,
            atMs: prev.atMs + 2000,
        };
        expect(isImpossibleJump(prev, next, 80)).toBe(true);
    });

    it('shouldEmitDisplayUpdate throttles until move or interval', () => {
        const opts = {
            minIntervalMs: 2000,
            minMoveMeters: 20,
            hiddenIntervalMs: 5000,
        };
        const p = { lat: 26.144, lng: 91.736 };
        const t0 = shouldEmitDisplayUpdate(p, 1000, null, opts, false);
        expect(t0.emit).toBe(true);
        const t1 = shouldEmitDisplayUpdate(p, 1500, t0.nextState, opts, false);
        expect(t1.emit).toBe(false);
    });
});

describe('map-provider-types', () => {
    it('engineFromMapProvider', () => {
        expect(engineFromMapProvider('guwahati')).toBe('guwahati');
        expect(engineFromMapProvider(undefined)).toBe('guwahati');
    });
});
