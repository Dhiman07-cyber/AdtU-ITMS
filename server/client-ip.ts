import { isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';

function normalize(value: string): string {
  const mapped = value.startsWith('::ffff:') ? value.slice(7) : '';
  return isIP(mapped) === 4 ? mapped : value;
}

export function getSocketClientIp(request: IncomingMessage, trusted = process.env.WS_TRUSTED_PROXY_IPS || ''): string {
  const peer = normalize(request.socket.remoteAddress || '');
  const forwarded = request.headers['x-real-ip'];
  if (isIP(peer) && typeof forwarded === 'string' &&
      trusted.split(',').some(ip => normalize(ip.trim()) === peer) && isIP(forwarded)) {
    return normalize(forwarded);
  }
  return isIP(peer) ? peer : 'unknown';
}
