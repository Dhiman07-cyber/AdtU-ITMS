// Measures the real post-auth fan-out on loopback sockets. Synthetic subscribers
// are registered directly. No Firebase, PostgREST, Redis, or production traffic.
import { once } from 'node:events';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { setTimeout } from 'node:timers/promises';
import WebSocket, { WebSocketServer as FixtureServer } from 'ws';
import { connectionRegistry } from '../../server/connection-registry';
import { clearQueue, getQueueSize } from '../../server/offline-queue';
import type { Session } from '../../server/session-manager';
import { subscriptionManager } from '../../server/subscription-manager';
import { wsServer } from '../../server/websocket-server';
import { computeDistribution } from '../gps/gps-metrics';

async function main() {
  const server = new FixtureServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  const socketUrl = 'ws://127.0.0.1:' + address.port;

  const buses = Array.from({ length: 50 }, (_, i) => 'benchmark-bus-' + i);
  const connections: Array<{ client: WebSocket; socket: WebSocket; session: Session }> = [];
  let received = 0;
  let payloadBytes = 0;
  const latency: number[] = [];

  async function addSubscriber(bus: string, index: number) {
    const connection = once(server, 'connection');
    const client = new WebSocket(socketUrl);
    client.on('message', data => {
      if (!Buffer.isBuffer(data)) throw new Error('Expected a buffer');
      received++;
      payloadBytes += data.byteLength;
      const message = JSON.parse(data.toString());
      latency.push(performance.now() - message.payload.sentAt);
    });
    const [[socket]] = await Promise.all([connection, once(client, 'open')]);
    const socketId = bus + '-' + index;
    const session: Session = {
      uid: socketId, socketId, role: 'student', ip: '127.0.0.1', busId: bus,
      subscriptions: new Set(), connectedSince: Date.now(), lastHeartbeat: Date.now(),
    };
    connectionRegistry.register(socketId, socket, session);
    subscriptionManager.subscribe(socketId, 'bus_location_' + bus, socket, session);
    connections.push({ client, socket, session });
  }

  try {
    for (const bus of buses) for (let i = 0; i < 10; i++) await addSubscriber(bus, i);
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    const cpuStart = process.cpuUsage();
    const start = performance.now();
    await Promise.all(buses.map(async (bus, i) => {
      for (let fix = 0; fix < 5; fix++) {
        await setTimeout(Math.max(0, start + i * 60 + fix * 3000 - performance.now()));
        wsServer.broadcastToChannel('bus_location_' + bus, 'bus_location_update', {
          busId: bus, driverUid: 'fixture-driver', tripId: 'trip-' + bus, lat: 26.14, lng: 91.73,
          speed: 0, accuracy: 10, heading: 0, timestamp: new Date().toISOString(), sentAt: performance.now(),
        });
      }
    }));
    const deadline = performance.now() + 3000;
    while (received < 2500 && performance.now() < deadline) await setTimeout(10);
    const elapsedMs = performance.now() - start;
    delay.disable();
    const queueDepth = connections.reduce((sum, entry) => sum + getQueueSize(entry.session.uid), 0);
    console.log(JSON.stringify({
      buses: buses.length, sockets: connections.length, publications: 250, received, payloadBytes,
      elapsedMs, applicationLatencyMs: computeDistribution(latency), queueDepth,
      cpuUs: process.cpuUsage(cpuStart), rssBytes: process.memoryUsage().rss,
      eventLoopP95Ms: delay.percentile(95) / 1e6,
    }));
    if (received !== 2500) throw new Error('Unexpected synthetic delivery count');
    if (process.argv.includes('--pressure')) {
      const saturated = connections[0];
      const bus = saturated.session.busId;
      const previousReceived = received;
      const previousBytes = payloadBytes;
      // Explicit saturation injection exercises the real queue policy without
      // pretending that this is a measured network slowdown or TCP threshold.
      Object.defineProperty(saturated.socket, 'bufferedAmount', { value: Number.MAX_SAFE_INTEGER });
      for (let fix = 0; fix < 600; fix++) {
        wsServer.broadcastToChannel('bus_location_' + bus, 'bus_location_update', {
          busId: bus, tripId: 'trip-' + bus, lat: 26.14, lng: 91.73,
          timestamp: new Date().toISOString(), sentAt: performance.now(),
        });
      }
      const pressureDeadline = performance.now() + 3000;
      while (received - previousReceived < 5400 && performance.now() < pressureDeadline) await setTimeout(10);
      console.log(JSON.stringify({
        case: '600-frame burst, ten subscribers, one injected saturated socket',
        ordinarySocketDeliveries: received - previousReceived,
        ordinarySocketPayloadBytes: payloadBytes - previousBytes,
        saturatedSocketQueueDepth: getQueueSize(saturated.session.uid),
      }));
    }
  } finally {
    for (const { client, socket, session } of connections) {
      subscriptionManager.unsubscribeAll(session.socketId, session);
      connectionRegistry.unregister(session.socketId);
      clearQueue(session.uid);
      client.terminate();
      socket.terminate();
    }
    server.close();
  }
}

main().then(() => process.exit(0), error => {
  console.error(error);
  process.exit(1);
});
