import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { changelogEntries } from '../docs/changelog/changelog-data.ts';

// The Go server embeds this copy of docs/changelog/changelog-data.ts for the
// "new version" email. It is generated, committed, and checked against the
// source on every CI event (scripts/ci/changes.test.mjs), like the assistant's
// knowledge base. Regenerate after editing the changelog:
//   node --experimental-strip-types scripts/changelog-json.mjs
export const CHANGELOG_JSON = fileURLToPath(
  new URL('../packages/server/internal/changelog/changelog.json', import.meta.url)
);

/** Shipped changelog content only: coming-soon items are plans, not releases. */
export function changelogJson(entries = changelogEntries) {
  const shipped = entries.map((entry) => ({
    version: entry.version,
    date: entry.date,
    summary: entry.summary,
    isLatest: Boolean(entry.isLatest),
    items: entry.items
      .filter((item) => item.type !== 'coming-soon')
      .map(({ type, title, description }) => ({ type, title, description })),
    acknowledgements: (entry.acknowledgements ?? []).map(
      ({ githubUsername, pullRequest, contribution }) => ({
        githubUsername,
        pullRequest,
        contribution,
      })
    ),
  }));
  return `${JSON.stringify(shipped, null, 2)}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const expected = changelogJson();
  if (process.argv.includes('--check')) {
    if (readFileSync(CHANGELOG_JSON, 'utf8') !== expected) {
      console.error(
        `${CHANGELOG_JSON} is stale. Run: node --experimental-strip-types scripts/changelog-json.mjs`
      );
      process.exit(1);
    }
  } else {
    writeFileSync(CHANGELOG_JSON, expected);
    console.log(`Wrote ${CHANGELOG_JSON}`);
  }
}
