import { getServerWsUrl } from '../ws-config';

function getPrivilegedToken(): string {
  const token = process.env.WS_PRIVILEGED_TOKEN;
  const isProd = process.env.NODE_ENV === 'production';
  return token || (isProd ? '' : '__server__');
}

function isPrivilegedAuthEnabled(): boolean {
  const token = process.env.WS_PRIVILEGED_TOKEN;
  const isProd = process.env.NODE_ENV === 'production';
  return isProd
    ? Boolean(token && token.trim() !== '' && token !== '__server__')
    : Boolean(token || true);
}

const MAX_QUEUE = 500;
/** GPS coalescing cap (one slot per channel). Fleet scale is ~50 buses. */
const MAX_GPS_CHANNELS = 500;
/** Cap for the client-side ws buffer before we queue instead of send. At ~200
 *  bytes/msg, 16KB = ~80 buffered broadcasts — well above a single tick's
 *  volume, so this only engages under real backpressure. */
const BACKPRESSURE_BYTES = 16 * 1024;

export class WebSocketTransport {
  readonly name = 'websocket';

  private ws: any | null = null;
  private connected = false;
  private connecting: Promise<void> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private sendQueue: string[] = [];
  // GPS coalescing lane: only the latest bus_location_update frame per channel
  // is kept. A stale position is worthless once a newer one exists, and without
  // this, 0.5Hz/bus GPS traffic evicts lifecycle (trip_started/ended) frames
  // from the shared 500-frame FIFO during bridge outages. Other event types —
  // including per-student waiting-flag events that share a channel — are never
  // merged and always go through the FIFO lane.
  private gpsLatest = new Map<string, string>();

  async connect(): Promise<void> {
    if (!isPrivilegedAuthEnabled()) {
      console.warn('[WebSocketTransport] WS_PRIVILEGED_TOKEN is missing or insecure in production; server bridge disabled. Events will queue.');
      return;
    }
    if (this.connected) return;
    if (!this.connecting) this.connecting = this.open().finally(() => { this.connecting = null; });
    await this.connecting;
  }

  private async open(): Promise<void> {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    try {
      const { default: WebSocket } = await import('ws');
      this.ws?.terminate?.();
      const socket = new WebSocket(getServerWsUrl());
      this.ws = socket;

      await new Promise<void>((resolve, reject) => {
        const fail = (error: Error) => {
          clearTimeout(timeout);
          reject(error);
        };
        const timeout = setTimeout(() => fail(new Error('WS authentication timeout')), 5000);
        const disconnected = (error?: Error) => {
          if (this.ws !== socket) return;
          this.connected = false;
          fail(error || new Error('WS disconnected before authentication completed'));
          this.scheduleReconnect();
        };

        socket.on('open', () => {
          if (this.ws === socket) this.unsafeSend(JSON.stringify({ type: 'auth', token: getPrivilegedToken() }));
        });
        socket.on('message', data => {
          if (this.ws !== socket || this.connected) return;
          try {
            const msg = JSON.parse(data.toString());
            if (msg.type === 'auth_ok' && msg.data?.role === 'server') {
              clearTimeout(timeout);
              this.connected = true;
              this.sendPresence();
              this.drainQueueSync();
              this.drainQueue();
              resolve();
            } else if (msg.type === 'auth_required' || msg.type === 'error') {
              fail(new Error('WS internal authentication rejected'));
            }
          } catch {
            fail(new Error('Invalid WS authentication response'));
          }
        });
        socket.on('close', () => disconnected());
        socket.on('error', disconnected);
      });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'unknown';
      console.warn(`[WebSocketTransport] Connect failed: ${msg}. Events will queue.`);
      this.ws?.terminate?.();
      if (this.ws) this.scheduleReconnect();
    }
  }

  async broadcast(channel: string, event: string, payload: Record<string, unknown>): Promise<void> {
    const msg = JSON.stringify({ type: 'broadcast', channel, event, payload });
    // Queue unless the socket is genuinely OPEN. Critical: when the socket is
    // CONNECTING or CLOSING, `connected` is still true but unsafeSend() would
    // silently drop the frame (readyState !== OPEN). Queuing here gives the
    // message a retry path on reconnect (drainQueueSync after authentication).
    const socketOpen = this.ws?.readyState === 1;
    const saturated = this.ws?.bufferedAmount !== undefined && this.ws.bufferedAmount > BACKPRESSURE_BYTES;
    if (!this.connected || !this.ws || !socketOpen || saturated) {
      if (event === 'bus_location_update') {
        // Coalesce: one slot per channel, newest wins. Bounded by channel
        // count, not message rate — a long outage can no longer evict
        // lifecycle frames or flood the reconnect with stale positions.
        if (!this.gpsLatest.has(channel) && this.gpsLatest.size >= MAX_GPS_CHANNELS) {
          const oldest = this.gpsLatest.keys().next().value;
          if (oldest) this.gpsLatest.delete(oldest);
        }
        this.gpsLatest.set(channel, msg);
        return;
      }
      if (this.sendQueue.length >= MAX_QUEUE) this.sendQueue.shift();
      this.sendQueue.push(msg);
      return;
    }
    this.unsafeSend(msg);
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const socket = this.ws;
    this.ws = null;
    socket?.close();
    this.sendQueue = [];
    this.gpsLatest.clear();
  }

  private sendPresence(): void {
    if (this.ws?.readyState === 1) {
      this.ws.send(JSON.stringify({ type: 'presence', role: 'server' }));
    }
  }

  private unsafeSend(msg: string): void {
    if (this.ws?.readyState === 1) {
      this.ws.send(msg, (err: Error | undefined) => {
        if (err) {
          console.warn('[WebSocketTransport] send error:', err.message);
        }
      });
    }
  }

  private drainQueueSync(): void {
    // Flush a small burst of urgent non-GPS events synchronously (up to 10).
    // All GPS snapshots and remaining events are yielded in 20-frame ticks by drainQueue()
    // to avoid saturating the socket or event loop on reconnect.
    let n = 0;
    while (this.sendQueue.length > 0 && n < 10) {
      const msg = this.sendQueue.shift();
      if (msg) {
        this.unsafeSend(msg);
        n++;
      }
    }
  }

  private drainQueue(): void {
    // ponytail: batch drain — 20 frames per tick avoids saturating server on reconnect
    const sendBatch = () => {
      if (!this.connected || this.ws?.readyState !== 1) return;
      let n = 0;
      while (this.sendQueue.length > 0 && n < 20) {
        const msg = this.sendQueue.shift();
        if (msg) { this.unsafeSend(msg); n++; }
      }
      // GPS snapshots after queued events; delete each channel slot as sent.
      // A newer frame arriving mid-drain simply re-populates the slot.
      for (const [channel, msg] of this.gpsLatest) {
        if (n >= 20) break;
        if (this.gpsLatest.get(channel) !== msg) continue;
        this.gpsLatest.delete(channel);
        this.unsafeSend(msg);
        n++;
      }
      if (this.sendQueue.length > 0 || this.gpsLatest.size > 0) setImmediate(sendBatch);
    };
    if (this.sendQueue.length > 0 || this.gpsLatest.size > 0) setImmediate(sendBatch);
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 3000);
  }
}