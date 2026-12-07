import { vi } from 'vitest';

/**
 * Replaces `globalThis.crypto.randomUUID` (the generator of the op registry,
 * of the app's transfer dialog and of the headless's `transferId`) with a seeded v4 generator; returns the restore.
 */
export function installSeededUuid(seed: number): () => void {
  let a = seed >>> 0; // mulberry32
  const byte = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) & 0xff;
  };
  const spy = vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(() => {
    const b = Array.from({ length: 16 }, byte);
    b[6] = (b[6]! & 0x0f) | 0x40;
    b[8] = (b[8]! & 0x3f) | 0x80;
    const h = b.map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}` as `${string}-${string}-${string}-${string}-${string}`;
  });
  return () => spy.mockRestore();
}
