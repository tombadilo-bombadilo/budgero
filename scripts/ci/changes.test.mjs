import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  alreadyPassed,
  changedPaths,
  isVersionOnlyChange,
  passedArtifactName,
  planChanges,
  planEvent,
  treeOf,
} from './changes.mjs';
import { CHANGELOG_JSON, changelogJson } from '../changelog-json.mjs';

const none = { app: false, server: false };
const all = { app: true, server: true };

for (const [name, paths, expected] of [
  ['user docs and changelog (checked by the changes job itself)', ['docs/user/push-api.mdx', 'docs/user/de/push-api.mdx', 'docs/changelog/changelog-data.ts'], none],
  ['app and shared libraries', ['packages/app/src/app.ts', 'packages/core/src/index.ts', 'packages/runtime/src/index.ts', 'packages/ops/src/index.ts', 'packages/eslint-config/index.js'], { ...none, app: true }],
  ['headless client', ['packages/headless/src/main.ts'], { ...none, app: true }],
  ['cli and MCP', ['packages/cli/src/main.ts'], { ...none, app: true }],
  ['app catalogs', ['scripts/i18n/check-catalogs.mjs', 'packages/app/src/locales/de/messages.po'], { ...none, app: true }],
  ['Go server', ['packages/server/internal/application/push.go', 'packages/server/go.sum'], { ...none, server: true }],
  ['server build script consumed by app build', ['packages/server/package.json'], { ...none, app: true, server: true }],
  ['mixed changes', ['packages/server/go.mod', 'packages/app/src/app.ts'], { ...none, server: true, app: true }],
  ['repository prose', ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'docs/development.md', '.github/ISSUE_TEMPLATE/bug_report.yml'], none],
  ['repository metadata', ['LICENSE', '.github/FUNDING.yml'], none],
  ['other workflows, including deletions', ['.github/workflows/release.yml', '.github/workflows/dco.yml'], none],
  ['ci workflow changes', ['.github/workflows/ci.yml'], all],
  ['ci workflow alongside other workflows', ['.github/workflows/release.yml', '.github/workflows/ci.yml'], all],
  ['classifier changes (tested by the changes job itself)', ['scripts/ci/changes.mjs', 'scripts/ci/changes.test.mjs'], none],
  ['govulncheck gate (tested by the changes job itself)', ['scripts/ci/govulncheck.mjs', 'scripts/ci/govulncheck.test.mjs'], none],
  ['govulncheck ignore list', ['packages/server/govulncheck-ignore.json', 'packages/server/osv-scanner.toml'], { ...none, server: true }],
  ['release-only files', ['packages/server/internal/appmeta/version.txt', 'packages/app/src/features/ai/lib/knowledge/knowledge-base.generated.ts', 'packages/server/internal/changelog/changelog.json'], none],
  ['changelog code next to its data still runs server checks', ['packages/server/internal/changelog/changelog.json', 'packages/server/internal/changelog/changelog.go'], { ...none, server: true }],
  ['manifests without line info still run checks', ['package.json'], all],
  ['app manifest without line info', ['packages/app/package.json'], { ...none, app: true }],
  ['shared lockfile', ['pnpm-lock.yaml'], all],
  ['workspace manifest', ['pnpm-workspace.yaml'], all],
  ['unknown consumer', ['new-package/build.sh'], all],
  ['empty diff', [], none],
]) {
  test(name, () => assert.deepEqual(planChanges(paths), expected));
}

const version = ['  "version": "1.20.4",', '  "version": "1.20.5",'];
for (const [name, paths, lines, expected] of [
  ['release version bump', ['package.json', 'packages/app/package.json', 'packages/server/package.json', 'packages/server/internal/appmeta/version.txt', 'docs/changelog/changelog-data.ts', 'packages/server/internal/changelog/changelog.json'], version, none],
  ['dependency next to a version bump', ['packages/app/package.json'], [...version, '    "react": "19.1.1",'], { ...none, app: true }],
  ['server manifest script change', ['packages/server/package.json'], ['    "build": "go build ./..."'], { ...none, app: true, server: true }],
]) {
  test(name, () => assert.deepEqual(planChanges(paths, () => lines), expected));
}

test('version-only detection', () => {
  assert.equal(isVersionOnlyChange(version), true);
  assert.equal(isVersionOnlyChange([]), false);
  assert.equal(isVersionOnlyChange(null), false);
  assert.equal(isVersionOnlyChange(['  "name": "x",']), false);
});

test('the server changelog copy matches docs/changelog', () => {
  // The Go server embeds this file for the new-version email. Regenerate with
  // node --experimental-strip-types scripts/changelog-json.mjs
  assert.equal(readFileSync(CHANGELOG_JSON, 'utf8'), changelogJson());
});

test('the assistant knowledge base matches the docs it is generated from', () => {
  // Release builds fail on a stale file; catch it on the PR instead. This job
  // has no node_modules, so run the generator on a scratch copy of its inputs
  // with a no-op prettier and compare the generated docs, not the formatting.
  const repo = new URL('../../', import.meta.url).pathname;
  const file = 'packages/app/src/features/ai/lib/knowledge/knowledge-base.generated.ts';
  const cwd = mkdtempSync(join(tmpdir(), 'budgero-kb-'));
  const docsOf = (source) => {
    const literal = source.split('KNOWLEDGE_DOCS: KnowledgeDoc[] =')[1].trim().replace(/;\s*$/, '');
    return new Function(`return ${literal}`)();
  };
  try {
    for (const dir of ['packages/app/scripts', 'docs/user']) {
      cpSync(join(repo, dir), join(cwd, dir), { recursive: true });
    }
    const stub = join(cwd, 'packages/app/node_modules/prettier');
    mkdirSync(stub, { recursive: true });
    writeFileSync(join(stub, 'package.json'), '{"name":"prettier","type":"module","main":"index.js"}');
    writeFileSync(join(stub, 'index.js'), 'export const format = (s) => s;\nexport const resolveConfig = async () => null;\n');
    execFileSync('node', [join(cwd, 'packages/app/scripts/build-knowledge.mjs')], { stdio: 'ignore' });
    assert.deepEqual(
      docsOf(readFileSync(join(repo, file), 'utf8')),
      docsOf(readFileSync(join(cwd, file), 'utf8')),
      'knowledge-base.generated.ts is stale: run pnpm --dir packages/app run build:knowledge'
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('version-only manifest bumps are read from real git diffs', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'budgero-ci-test-'));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const commit = () => {
    git('add', '-A');
    git('-c', 'user.name=CI Test', '-c', 'user.email=ci@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  const manifest = (v, extra = '') => `{\n  "name": "app",\n  "version": "${v}",\n  "scripts": {}${extra}\n}\n`;
  try {
    git('init', '-q');
    mkdirSync(join(cwd, 'packages/app'), { recursive: true });
    writeFileSync(join(cwd, 'packages/app/package.json'), manifest('1.0.0'));
    const base = commit();
    writeFileSync(join(cwd, 'packages/app/package.json'), manifest('1.0.1'));
    const bump = commit();
    assert.deepEqual(planEvent({ pull_request: { base: { sha: base }, head: { sha: bump } } }, cwd), none);
    assert.deepEqual(planEvent({ before: base, after: bump }, cwd), none);
    writeFileSync(join(cwd, 'packages/app/package.json'), manifest('1.0.1', ',\n  "type": "module"'));
    const real = commit();
    assert.deepEqual(planEvent({ before: base, after: real }, cwd), { ...none, app: true });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('real git ranges include every PR commit, deletions, and both sides of renames', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'budgero-ci-test-'));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const commit = () => {
    git('add', '-A');
    git('-c', 'user.name=CI Test', '-c', 'user.email=ci@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '-q');
    mkdirSync(join(cwd, 'packages/app'), { recursive: true });
    writeFileSync(join(cwd, 'packages/app/old.ts'), 'export const old = 1;\n');
    const base = commit();
    mkdirSync(join(cwd, 'packages/core'), { recursive: true });
    git('mv', 'packages/app/old.ts', 'packages/core/new.ts');
    commit();
    mkdirSync(join(cwd, 'packages/server'), { recursive: true });
    writeFileSync(join(cwd, 'packages/server/new.go'), 'package server\n');
    const head = commit();
    const expected = ['packages/app/old.ts', 'packages/core/new.ts', 'packages/server/new.go'];
    assert.deepEqual(changedPaths(base, head, true, cwd), expected);
    assert.deepEqual(changedPaths(base, head, false, cwd), expected);
    assert.deepEqual(planEvent({ pull_request: { base: { sha: base }, head: { sha: head } } }, cwd), all);
    assert.deepEqual(planEvent({ before: base, after: head }, cwd), all);
    assert.deepEqual(planEvent({ before: '0'.repeat(40), after: head }, cwd), all);
    assert.deepEqual(planEvent({ before: 'a'.repeat(40), after: head }, cwd), all);
    assert.deepEqual(planEvent({}, cwd), all);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});


test('actual required gate scripts reject failed, cancelled, and unexpectedly skipped builds', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  for (const name of ['web', 'server']) {
    const job = workflow.split(`\n  ${name}:\n`)[1].split(/\n  [a-z-]+:\n/)[0];
    const script = job.split('        run: |\n')[1].split('\n').map((line) => line.replace(/^          /, '')).join('\n');
    for (const changes of ['success', 'failure', 'cancelled', 'skipped']) {
      for (const checks of ['success', 'failure', 'cancelled', 'skipped']) {
        for (const selected of ['true', 'false']) {
          const result = spawnSync('bash', ['-e', '-c', script], {
            env: { ...process.env, CHANGES_RESULT: changes, CHECKS_RESULT: checks, SELECTED: selected },
          });
          const shouldPass = changes === 'success' && checks === (selected === 'true' ? 'success' : 'skipped');
          assert.equal(result.status === 0, shouldPass, `${name}: changes=${changes}, checks=${checks}, selected=${selected}`);
        }
      }
    }
  }
});

test('record-pass runs after skipped checks jobs but only marks fully successful runs', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const job = workflow.split('\n  record-pass:\n')[1].split(/\n  [a-z-]+:\n/)[0];
  const condition = job.match(/^    if: (.*)$/m)[1];
  // Without a status function a skipped server-checks or web job skips this job.
  assert.match(condition, /!cancelled\(\)/);
  for (const need of ['changes', 'web', 'server']) {
    assert.ok(condition.includes(`needs.${need}.result == 'success'`), `record-pass must require ${need} success`);
  }
  assert.ok(condition.includes("github.event_name == 'pull_request'"));
});

test('a tree that passed on its pull request is recognised, anything doubtful is not', async () => {
  const tree = 'a'.repeat(40);
  const base = { tree, repository: 'o/r', repositoryId: 42, token: 't' };
  const respond = (artifacts, ok = true) => async () => ({ ok, json: async () => ({ artifacts }) });
  const marker = (extra = {}) => ({
    name: passedArtifactName(tree),
    expired: false,
    workflow_run: { head_repository_id: 42 },
    ...extra,
  });
  assert.equal(await alreadyPassed({ ...base, fetchImpl: respond([marker()]) }), true);
  assert.equal(await alreadyPassed({ ...base, fetchImpl: respond([]) }), false);
  assert.equal(await alreadyPassed({ ...base, fetchImpl: respond([marker({ expired: true })]) }), false);
  // A fork's run could have edited ci.yml; only this repository's runs count.
  assert.equal(
    await alreadyPassed({ ...base, fetchImpl: respond([marker({ workflow_run: { head_repository_id: 7 } })]) }),
    false
  );
  assert.equal(await alreadyPassed({ ...base, fetchImpl: respond([marker({ name: 'ci-passed-other' })]) }), false);
  assert.equal(await alreadyPassed({ ...base, fetchImpl: respond([marker()], false) }), false);
  assert.equal(
    await alreadyPassed({
      ...base,
      fetchImpl: async () => {
        throw new Error('network');
      },
    }),
    false
  );
  assert.equal(await alreadyPassed({ ...base, token: '', fetchImpl: respond([marker()]) }), false);
  assert.equal(await alreadyPassed({ ...base, tree: null, fetchImpl: respond([marker()]) }), false);
});

test('a merge commit has the same tree as the merge its pull request tested', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'budgero-ci-tree-'));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const id = ['-c', 'user.name=CI Test', '-c', 'user.email=ci@example.invalid', '-c', 'commit.gpgsign=false'];
  try {
    git('init', '-q', '-b', 'master');
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    git('add', '-A');
    git(...id, 'commit', '-qm', 'base');
    git('checkout', '-q', '-b', 'feature');
    writeFileSync(join(cwd, 'b.txt'), 'b\n');
    git('add', '-A');
    git(...id, 'commit', '-qm', 'feature');
    git('checkout', '-q', 'master');
    git(...id, 'merge', '-q', '--no-ff', '-m', 'tested merge', 'feature');
    const tested = treeOf('HEAD', cwd);
    git('reset', '-q', '--hard', 'HEAD~1');
    git(...id, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #1', 'feature');
    assert.match(tested, /^[a-f0-9]{40}$/);
    assert.equal(treeOf('HEAD', cwd), tested);
    assert.equal(treeOf('not-a-ref', cwd), null);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

