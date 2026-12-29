import { BlockList, isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';

function normalize(value: string): string {
  const trimmed = value.trim();
  const mapped = trimmed.startsWith('::ffff:') ? trimmed.slice(7) : '';
  return isIP(mapped) === 4 ? mapped : trimmed;
}

function isTrustedPeer(peer: string, trustedSpec: string): boolean {
  if (!peer || !trustedSpec) return false;
  const peerType = isIP(peer);
  if (!peerType) return false;

  const blockList = new BlockList();
  for (const rawEntry of trustedSpec.split(',')) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    if (entry.includes('/')) {
      const [netAddrRaw, prefixStr] = entry.split('/');
      const netAddr = normalize(netAddrRaw || '');
      const prefix = Number(prefixStr);
      const netType = isIP(netAddr);
      if (netType === 4 && Number.isInteger(prefix) && prefix >= 0 && prefix <= 32) {
        blockList.addSubnet(netAddr, prefix, 'ipv4');
      } else if (netType === 6 && Number.isInteger(prefix) && prefix >= 0 && prefix <= 128) {
        blockList.addSubnet(netAddr, prefix, 'ipv6');
      }
    } else {
      const ip = normalize(entry);
      const ipType = isIP(ip);
      if (ipType === 4) blockList.addAddress(ip, 'ipv4');
      else if (ipType === 6) blockList.addAddress(ip, 'ipv6');
    }
  }

  return blockList.check(peer, peerType === 4 ? 'ipv4' : 'ipv6');
}

export function getSocketClientIp(request: IncomingMessage, trusted = process.env.WS_TRUSTED_PROXY_IPS || ''): string {
  const peer = normalize(request.socket.remoteAddress || '');
  if (isTrustedPeer(peer, trusted)) {
    const xRealIp = request.headers['x-real-ip'];
    if (typeof xRealIp === 'string') {
      const candidate = normalize(xRealIp);
      if (isIP(candidate)) return candidate;
    }
    const xff = request.headers['x-forwarded-for'];
    if (typeof xff === 'string') {
      const parts = xff.split(',').map((p) => normalize(p)).filter((p) => Boolean(isIP(p)));
      // Walk rightmost to leftmost to pick the first client hop not belonging to a trusted proxy
      for (let i = parts.length - 1; i >= 0; i--) {
        if (!isTrustedPeer(parts[i], trusted)) return parts[i];
      }
      if (parts.length > 0) return parts[parts.length - 1];
    }
  }
  return isIP(peer) ? peer : 'unknown';
}
