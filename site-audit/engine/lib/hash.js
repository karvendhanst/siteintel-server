import { createHash } from 'node:crypto';

export function sha256Hex(text) {
  return createHash('sha256').update(text).digest('hex');
}

export function deterministicId(...parts) {
  return sha256Hex(parts.map(String).join('|')).slice(0, 36);
}
