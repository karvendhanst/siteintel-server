import ipaddr from 'ipaddr.js';
import { isIP } from 'node:net';

export function normalizeIp(value) {
  const raw = String(value || '').trim();
  if (!isIP(raw)) return null;
  return ipaddr.process(raw).toString();
}

export function publicIp(value) {
  const ip = normalizeIp(value);
  return ip && ipaddr.parse(ip).range() === 'unicast' ? ip : null;
}

// Express walks X-Forwarded-For according to the server's trust proxy setting.
export function getClientIp(req) {
  return normalizeIp(req.ip) || normalizeIp(req.socket?.remoteAddress);
}

