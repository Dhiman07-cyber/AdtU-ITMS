// Run with Node 22 and --import tsx. Uses loopback WebSocket peers and
// the production fan-out path, with synthetic post-auth registration.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { setImmediate as yieldTurn } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const { WebSocket, WebSocketServer } = require('ws');
const { wsServer } = require('../../server/websocket-server.ts');
const { connectionRegistry } = require('../../server/connection-registry.ts');
const { subscriptionManager } = require('../../server/subscription-manager.ts');
const { clearQueue, drainQueue, getQueueSize } = require('../../server/offline-queue.ts');

const server = createServer();
const websocket = new WebSocketServer({ server, path: '/ws' });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = `ws://127.0.0.1:${server.address().port}/ws`;
const client = new WebSocket(address);
const [socket] = await once(websocket, 'connection');
if (client.readyState !== WebSocket.OPEN) await once(client, 'open');

const uid = 'slow-socket-fixture';
const channel = 'bus_location_slow-socket-fixture';
const session = {
  uid, socketId: uid, role: 'student', ip: '127.0.0.1',
  subscriptions: new Set(), connectedSince: Date.now(), lastHeartbeat: Date.now(),
};
connectionRegistry.register(uid, socket, session);
subscriptionManager.subscribe(uid, channel, socket, session);

try {
  client.pause();
  const filler = 'x'.repeat(8192);
  const payload = { tripId: 'fixture-trip', fixturePadding: filler };
  for (let batch = 0; batch < 100 && socket.bufferedAmount < 16 * 1024; batch++) {
    for (let i = 0; i < 64; i++) wsServer.broadcastToChannel(channel, 'bus_location_update', payload);
    await yieldTurn();
  }
  assert.ok(socket.bufferedAmount >= 16 * 1024, 'Loopback peer did not reach real socket backpressure');
  assert.equal(getQueueSize(uid), 0);

  const closed = once(client, 'close', { signal: AbortSignal.timeout(8000) });
  wsServer.broadcastToChannel(channel, 'trip_ended', { tripId: 'fixture-trip' });
  assert.equal(getQueueSize(uid), 1);
  client.resume();
  const [code] = await closed;
  assert.equal(code, 1013);

  const recovered = [];
  drainQueue(uid, (queuedChannel, event, data) => recovered.push({ queuedChannel, event, data }));
  assert.deepEqual(recovered, [{ queuedChannel: channel, event: 'trip_ended', data: { tripId: 'fixture-trip' } }]);
  console.log('PASS real loopback backpressure sheds positions and retains terminal state in the reconnect queue');
} finally {
  clearQueue(uid);
  subscriptionManager.unsubscribeAll(uid, session);
  connectionRegistry.unregister(uid);
  client.terminate();
  socket.terminate();
  websocket.close();
  server.close();
}
