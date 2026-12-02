type Level = 'debug' | 'info' | 'warn' | 'error';

const SECRET_KEY =
  /(tokens?|passwords?|secrets?|keys?|authorization|encryptedpayload|args|cookies?)$/i;
let state = 'starting';

export function setLogState(s: string): void {
  state = s;
}

export function redact(value: unknown, seen = new WeakSet()): unknown {
  if (typeof value === 'string') return value.replace(/bearer\s+\S+/gi, 'Bearer [redacted]');
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return { name: value.name, message: redact(value.message) };
  if (value && typeof value === 'object') {
    if (seen.has(value)) return '[circular]';
    seen.add(value); // ancestor path only: removed again below so shared (non-circular) refs survive
    const out = Array.isArray(value)
      ? value.map((v) => redact(v, seen))
      : Object.fromEntries(
          Object.entries(value).map(([k, v]) => [
            k,
            SECRET_KEY.test(k) ? '[redacted]' : redact(v, seen),
          ])
        );
    seen.delete(value);
    return out;
  }
  return value;
}

export function log(level: Level, msg: string, fields?: Record<string, unknown>): void {
  const extra = (fields ? redact(fields) : {}) as Record<string, unknown>;
  // core fields last so caller fields cannot forge them
  process.stdout.write(
    `${JSON.stringify({ ...extra, ts: new Date().toISOString(), level, msg: redact(msg), state })}\n`
  );
}
