import { afterEach, expect, it, vi } from 'vitest';
import type WebSocket from 'ws';
import * as locations from '@/domains/gps/services/current-trip-location';
import { connectionRegistry } from './connection-registry';
import { clearQueue, drainQueue, getQueueSize } from './offline-queue';
import type { Session } from './session-manager';
import { subscriptionManager } from './subscription-manager';
import { routeMessage } from './socket-router';
import { WebSocketServer, wsServer } from './websocket-server';

const uid = 'backpressure-fixture';
const busChannel = 'bus_location_backpressure-test';
const tripChannel = 'trip-status-backpressure-test';
const session: Session = {
  socketId: uid, uid, role: 'student', ip: '127.0.0.1',
  subscriptions: new Set(), connectedSince: 0, lastHeartbeat: 0,
};

afterEach(() => {
  vi.restoreAllMocks();
  subscriptionManager.unsubscribeAll(session.socketId, session);
  connectionRegistry.unregister(session.socketId);
  clearQueue(uid);
});

it('relays a current fix and discards a delayed retired trip publication', async () => {
  const publisher = { ...session, role: 'server' };
  const socket = { OPEN: 1, readyState: 1, send: vi.fn() } as unknown as WebSocket;
  const timestamp = new Date().toISOString();
  const current = {
    bus_id: 'backpressure-test', trip_id: 'successor', driver_id: 'driver-successor',
    ownership_generation: 2, fix_time: timestamp,
    location: { tripId: 'successor', lat: 26.2, lng: 91.7, timestamp },
  };
  const read = vi.spyOn(locations, 'readCurrentTripLocation').mockImplementation(async (_busId, tripId) =>
    tripId === current.trip_id ? current : null);
  const broadcast = vi.spyOn(wsServer, 'broadcastToChannel').mockImplementation(() => {});
  const send = (tripId: string, ownershipGeneration: number) => routeMessage(socket, publisher, {
    type: 'broadcast', channel: busChannel, event: 'bus_location_update',
    payload: { tripId, ownershipGeneration, timestamp },
  });

  await send('retired-trip', 1);
  await send('successor', 1);
  expect(broadcast).not.toHaveBeenCalled();

  await send('successor', 2);
  expect(read).toHaveBeenCalledWith('backpressure-test', 'retired-trip');
  expect(broadcast).toHaveBeenCalledExactlyOnceWith(busChannel, 'bus_location_update',
    expect.objectContaining({ tripId: 'successor', ownershipGeneration: 2, lat: 26.2 }));
});

it('drops positions under pressure and retains the terminal event for reconnect', () => {
  const socket = { OPEN: 1, readyState: 1, bufferedAmount: 32_768, close: vi.fn(), send: vi.fn() };
  const ws = socket as unknown as WebSocket;
  connectionRegistry.register(session.socketId, ws, session);
  subscriptionManager.subscribe(session.socketId, busChannel, ws, session);
  subscriptionManager.subscribe(session.socketId, tripChannel, ws, session);
  const server = new WebSocketServer();

  server.broadcastToChannel(busChannel, 'bus_location_update', { tripId: 'trip-fixture' });
  expect(getQueueSize(uid)).toBe(0);
  expect(socket.close).not.toHaveBeenCalled();

  const payload = { tripId: 'trip-fixture' };
  server.broadcastToChannels([tripChannel, busChannel], 'trip_ended', payload);
  expect(socket.close).toHaveBeenCalledExactlyOnceWith(1013, 'Reconnect to refresh state');
  expect(socket.send).not.toHaveBeenCalled();

  const replay = vi.fn();
  drainQueue(uid, replay);
  expect(replay).toHaveBeenCalledExactlyOnceWith(tripChannel, 'trip_ended', payload);
});
