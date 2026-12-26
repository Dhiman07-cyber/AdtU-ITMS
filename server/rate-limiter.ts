function limit(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

const PER_IP_LIMIT = limit('RATE_LIMIT_PER_IP', 100);
const PER_IP_CONTROL_LIMIT = limit('RATE_LIMIT_PER_IP_CONTROL', 3000);
const PER_IP_HANDSHAKE_LIMIT = limit('RATE_LIMIT_PER_IP_HANDSHAKE', 600);
const PER_USER_LIMIT = limit('RATE_LIMIT_PER_USER', 200);
const PER_SOCKET_LIMIT = limit('RATE_LIMIT_PER_SOCKET', 60);
const WINDOW_MS = limit('RATE_LIMIT_WINDOW_MS', 10_000);

interface Bucket {
  count: number;
  resetAt: number;
}

const ipBuckets = new Map<string, Bucket>();
const controlIpBuckets = new Map<string, Bucket>();
const handshakeIpBuckets = new Map<string, Bucket>();
const userBuckets = new Map<string, Bucket>();
const socketBuckets = new Map<string, Bucket>();

function checkBucket(map: Map<string, Bucket>, key: string, limit: number): boolean {
  const now = Date.now();
  const bucket = map.get(key);
  if (!bucket || now > bucket.resetAt) {
    if (map.size >= 10_000) {
      const oldestKey = map.keys().next().value;
      if (oldestKey) map.delete(oldestKey);
    }
    map.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  if (bucket.count >= limit) return false;
  bucket.count++;
  return true;
}

export function allowSocketHandshake(ip: string): boolean {
  return checkBucket(handshakeIpBuckets, ip, PER_IP_HANDSHAKE_LIMIT);
}

export function checkRateLimit(ip: string, uid: string, socketId: string, type?: string): string[] {
  const rejected: string[] = [];
  // One campus address can carry 500 students (four join frames each),
  // 50 drivers (two each), and a burst of up to 550 heartbeat responses.
  const control = type === 'presence' || type === 'subscribe' || type === 'unsubscribe' || type === 'pong';
  if (!checkBucket(control ? controlIpBuckets : ipBuckets, ip, control ? PER_IP_CONTROL_LIMIT : PER_IP_LIMIT)) {
    rejected.push(control ? 'ip_control' : 'ip');
  }
  if (!checkBucket(userBuckets, uid, PER_USER_LIMIT)) rejected.push('user');
  if (!checkBucket(socketBuckets, socketId, PER_SOCKET_LIMIT)) rejected.push('socket');
  return rejected;
}

export function clearRateLimitsFor(socketId: string): void {
  socketBuckets.delete(socketId);
}

const bucketCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const buckets of [ipBuckets, controlIpBuckets, handshakeIpBuckets, userBuckets, socketBuckets]) {
    for (const [key, bucket] of buckets) {
      if (now > bucket.resetAt) buckets.delete(key);
    }
  }
}, 60000);
if (bucketCleanupTimer && typeof bucketCleanupTimer.unref === 'function') {
  bucketCleanupTimer.unref();
}

export function stopRateLimiter(): void {
  clearInterval(bucketCleanupTimer);
}

/** Clear all rate limiter state — used in tests between burst scenarios. */
export function clearAllRateLimits(): void {
  ipBuckets.clear();
  controlIpBuckets.clear();
  handshakeIpBuckets.clear();
  userBuckets.clear();
  socketBuckets.clear();
}
