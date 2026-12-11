// Checks that a file picked for a restore is an SQLite database before any
// migration runs on it (a CSV, OFX or zip otherwise fails deep inside a
// migration with a raw SQLite error).
const SQLITE_HEADER = 'SQLite format 3\u0000';

/** True when the bytes start with SQLite's file header. */
export function hasSqliteHeader(data: Uint8Array): boolean {
  if (data.length < SQLITE_HEADER.length) return false;
  for (let i = 0; i < SQLITE_HEADER.length; i++) {
    if (data[i] !== SQLITE_HEADER.charCodeAt(i)) return false;
  }
  return true;
}
