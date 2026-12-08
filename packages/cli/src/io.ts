// All terminal output goes through here. Under `budgero mcp` (stdio) stdout is the protocol stream,
// so that command only ever writes to stderr.

export interface Io {
  out(text: string): void;
  err(text: string): void;
  stdin: NodeJS.ReadStream;
  isTTY: boolean;
}

export const processIo = (): Io => ({
  out: (t) => void process.stdout.write(t.endsWith('\n') ? t : `${t}\n`),
  err: (t) => void process.stderr.write(t.endsWith('\n') ? t : `${t}\n`),
  stdin: process.stdin,
  isTTY: Boolean(process.stdin.isTTY && process.stderr.isTTY),
});

export interface Column<T> {
  title: string;
  value: (row: T) => string;
  align?: 'left' | 'right';
  max?: number;
}

const clip = (s: string, max?: number) => (max && s.length > max ? `${s.slice(0, max - 1)}…` : s);

export function table<T>(rows: T[], cols: Column<T>[]): string {
  const cells = rows.map((r) => cols.map((c) => clip(c.value(r).replace(/\s+/g, ' '), c.max)));
  const widths = cols.map((c, i) =>
    Math.max(c.title.length, ...cells.map((row) => row[i]!.length))
  );
  const line = (vals: string[]) =>
    vals
      .map((v, i) => (cols[i]!.align === 'right' ? v.padStart(widths[i]!) : v.padEnd(widths[i]!)))
      .join('  ')
      .trimEnd();
  return [
    line(cols.map((c) => c.title)),
    line(widths.map((w) => '-'.repeat(w))),
    ...cells.map(line),
  ].join('\n');
}

/** Reads one line; on a TTY the typed characters show as `*`. */
export function promptHidden(io: Io, question: string): Promise<string> {
  const { stdin } = io;
  process.stderr.write(question);
  if (!stdin.isTTY) {
    return new Promise((resolve) => {
      let buf = '';
      const onData = (d: Buffer) => {
        buf += d.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl >= 0) {
          stdin.off('data', onData);
          stdin.pause();
          process.stderr.write('\n');
          resolve(buf.slice(0, nl).replace(/\r$/, ''));
        }
      };
      stdin.on('data', onData);
      stdin.once('end', () => resolve(buf.trim()));
      stdin.resume();
    });
  }
  return new Promise((resolve, reject) => {
    let value = '';
    stdin.setRawMode(true);
    stdin.resume();
    const done = (fn: () => void) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      process.stderr.write('\n');
      fn();
    };
    const onData = (d: Buffer) => {
      for (const ch of d.toString('utf8')) {
        if (ch === '\r' || ch === '\n') return done(() => resolve(value));
        if (ch === '\u0003') return done(() => reject(new Error('cancelled')));
        if (ch === '\u007f' || ch === '\b') {
          if (value.length) {
            value = value.slice(0, -1);
            process.stderr.write('\b \b');
          }
        } else if (ch >= ' ') {
          value += ch;
          process.stderr.write('*');
        }
      }
    };
    stdin.on('data', onData);
  });
}

export async function confirm(io: Io, question: string): Promise<boolean> {
  process.stderr.write(`${question} [y/N] `);
  return new Promise((resolve) => {
    io.stdin.once('data', (d: Buffer) => {
      io.stdin.pause();
      resolve(/^y(es)?$/i.test(d.toString('utf8').trim()));
    });
    io.stdin.resume();
  });
}
