'use strict';
// Devops: merge of main into develop with a temporary worktree, against local bare repositories.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-sync-test-'));
process.env.DEVFLOW_GH_SCRIPT = path.join(__dirname, 'fake-gh.js');
const sync = require('../core/sync');

const sh = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', ...a], { cwd, stdio: 'pipe' }).toString().trim();
const cfg = {};

function setup(name) {
  const origin = path.join(tmp, `${name}.git`);
  const seed = path.join(tmp, `${name}-seed`);
  const clone = path.join(tmp, name);
  sh(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  sh(tmp, 'init', '-q', '-b', 'main', seed);
  fs.writeFileSync(path.join(seed, 'a.txt'), 'one\n');
  sh(seed, 'add', '-A'); sh(seed, 'commit', '-qm', 'init');
  sh(seed, 'remote', 'add', 'origin', origin);
  sh(seed, 'push', '-q', 'origin', 'main', 'main:develop');
  sh(tmp, 'clone', '-q', origin, clone);
  sh(clone, 'config', 'user.name', 'Dev'); sh(clone, 'config', 'user.email', 'dev@example.com');
  // The dev is in the middle of something: another branch with a change not committed.
  sh(clone, 'switch', '-q', '-c', 'feature/DJB-9-x');
  fs.writeFileSync(path.join(clone, 'wip.txt'), 'wip\n');
  return { origin, seed, clone };
}
// A hotfix merged into main on "GitHub".
function hotfix(seed, file, text, name = 'hotfix/DJB-7-ggr') {
  sh(seed, 'switch', '-q', '-c', name);
  fs.writeFileSync(path.join(seed, file), text);
  sh(seed, 'add', '-A'); sh(seed, 'commit', '-qm', `fix: ${name}`);
  sh(seed, 'switch', '-q', 'main');
  sh(seed, 'merge', '-q', '--no-ff', '-m', `Merge pull request #5 from TechLins/${name}`, name);
  sh(seed, 'push', '-q', 'origin', 'main');
}
const worktrees = (clone) => sh(clone, 'worktree', 'list').split('\n').length;

test('merges main into develop without touching the dev branch', async () => {
  const { origin, seed, clone } = setup('ok');
  hotfix(seed, 'b.txt', 'hotfix\n');
  const p = await sync.pending(clone, cfg);
  assert.strictEqual(p.ahead, 2);
  assert.deepStrictEqual(p.items.map((x) => x.branch), ['hotfix/DJB-7-ggr']);
  const r = await sync.mergeMainIntoDevelop(clone, cfg);
  assert.strictEqual(r.merged, true);
  assert.match(sh(origin, 'log', '-1', '--format=%s', 'develop'), /chore: merge da main na develop \(hotfix\/DJB-7-ggr\)/);
  assert.strictEqual(sh(origin, 'rev-list', '--count', 'develop..main'), '0');
  assert.strictEqual(sh(clone, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature/DJB-9-x');
  assert.ok(fs.existsSync(path.join(clone, 'wip.txt')));
  assert.strictEqual(worktrees(clone), 1);
  assert.strictEqual((await sync.pending(clone, cfg)).ahead, 0);
});

test('conflict: aborts and sends nothing', async () => {
  const { origin, seed, clone } = setup('conflict');
  sh(seed, 'switch', '-q', '-c', 'dev', 'origin/develop');
  fs.writeFileSync(path.join(seed, 'a.txt'), 'develop\n');
  sh(seed, 'commit', '-qam', 'dev change'); sh(seed, 'push', '-q', 'origin', 'dev:develop');
  sh(seed, 'switch', '-q', 'main');
  hotfix(seed, 'a.txt', 'main\n');
  const before = sh(origin, 'rev-parse', 'develop');
  await assert.rejects(sync.mergeMainIntoDevelop(clone, cfg), /Conflito: resolva manualmente \(a\.txt\)/);
  assert.strictEqual(sh(origin, 'rev-parse', 'develop'), before);
  assert.strictEqual(worktrees(clone), 1);
});

test('push refused by the protection of develop: clear message', async () => {
  const { origin, seed, clone } = setup('protected');
  hotfix(seed, 'b.txt', 'x\n');
  const hook = path.join(origin, 'hooks', 'pre-receive');
  fs.writeFileSync(hook, '#!/bin/sh\necho "GH006: Protected branch update failed for refs/heads/develop." >&2\nexit 1\n');
  fs.chmodSync(hook, 0o755);
  await assert.rejects(sync.mergeMainIntoDevelop(clone, cfg), /bypass/);
  assert.strictEqual(worktrees(clone), 1);
});

test('only admin, maintain or the devops team may do it', async () => {
  process.env.DEVFLOW_FAKE_ROLE = 'write';
  assert.strictEqual(await sync.canSync('TechLins/api', {}), false);
  process.env.DEVFLOW_FAKE_ROLE = 'maintain';
  assert.strictEqual(await sync.canSync('TechLins/api', {}), true);
  process.env.DEVFLOW_FAKE_TEAM = 'devops';
  assert.strictEqual(await sync.canSync('TechLins/api', { devopsTeam: 'devops' }), true);
  assert.strictEqual(await sync.canSync('TechLins/api', { devopsTeam: 'outro' }), false);
  delete process.env.DEVFLOW_FAKE_ROLE; delete process.env.DEVFLOW_FAKE_TEAM;
});

test('by branch: merges only up to that hotfix; older ones come along, newer stay', async () => {
  const { origin, seed, clone } = setup('two');
  hotfix(seed, 'b.txt', 'b\n', 'hotfix/DJB-1-a');
  hotfix(seed, 'c.txt', 'c\n', 'release/2.12.0');
  hotfix(seed, 'd.txt', 'd\n', 'hotfix/DJB-3-c');
  const p = await sync.pending(clone, cfg);
  assert.deepStrictEqual(p.items.map((x) => x.branch), ['hotfix/DJB-1-a', 'release/2.12.0', 'hotfix/DJB-3-c']);
  const rel = p.items[1];
  const r = await sync.mergeMainIntoDevelop(clone, cfg, { sha: rel.sha, branch: rel.branch });
  assert.deepStrictEqual(r.items, ['hotfix/DJB-1-a', 'release/2.12.0']);
  assert.match(sh(origin, 'log', '-1', '--format=%s', 'develop'), /chore: merge de release\/2\.12\.0 da main na develop \(junto: hotfix\/DJB-1-a\)/);
  const after = await sync.pending(clone, cfg);
  assert.deepStrictEqual(after.items.map((x) => x.branch), ['hotfix/DJB-3-c']);
  assert.strictEqual((await sync.mergeMainIntoDevelop(clone, cfg, { sha: rel.sha, branch: rel.branch })).merged, false);
});

test('same release in two repositories: one merges, the other has a conflict', async () => {
  const a = setup('rel-a');
  const b = setup('rel-b');
  hotfix(a.seed, 'x.txt', 'x\n', 'release/3.0.0');
  sh(b.seed, 'switch', '-q', '-c', 'dev', 'origin/develop');
  fs.writeFileSync(path.join(b.seed, 'a.txt'), 'develop\n');
  sh(b.seed, 'commit', '-qam', 'dev'); sh(b.seed, 'push', '-q', 'origin', 'dev:develop');
  sh(b.seed, 'switch', '-q', 'main');
  hotfix(b.seed, 'a.txt', 'main\n', 'release/3.0.0');
  const pa = await sync.pending(a.clone, cfg);
  const pb = await sync.pending(b.clone, cfg);
  assert.strictEqual(pa.items[0].branch, pb.items[0].branch);
  assert.strictEqual((await sync.mergeMainIntoDevelop(a.clone, cfg, { sha: pa.items[0].sha, branch: 'release/3.0.0' })).merged, true);
  await assert.rejects(sync.mergeMainIntoDevelop(b.clone, cfg, { sha: pb.items[0].sha, branch: 'release/3.0.0' }), /Conflito/);
  assert.strictEqual(sh(a.origin, 'rev-list', '--count', 'develop..main'), '0');
  assert.notStrictEqual(sh(b.origin, 'rev-list', '--count', 'develop..main'), '0');
});

test('marked PR: open waits, merged brings the branch to develop in every repository with it', async () => {
  const store = path.join(tmp, 'watch-store.json');
  process.env.DEVFLOW_FAKE_STORE = store;
  const a = setup('w-a');
  const b = setup('w-b');
  const c = setup('w-c');
  const entry = { repo: 'TechLins/w-a', number: 1, branch: 'release/4.0.0' };
  fs.writeFileSync(store, JSON.stringify({ prs: [{ repo: 'TechLins/w-a', number: 1, state: 'OPEN', headRefName: 'release/4.0.0', baseRefName: 'main' }] }));
  const repos = [{ dir: a.clone, name: 'w-a' }, { dir: b.clone, name: 'w-b' }, { dir: c.clone, name: 'w-c' }];
  assert.strictEqual((await sync.watchStep(entry, repos, cfg)).state, 'open');
  hotfix(a.seed, 'r.txt', 'r\n', 'release/4.0.0');
  hotfix(b.seed, 'r.txt', 'r\n', 'release/4.0.0');
  hotfix(c.seed, 'o.txt', 'o\n', 'hotfix/DJB-99-outro');
  fs.writeFileSync(store, JSON.stringify({ prs: [{ repo: 'TechLins/w-a', number: 1, state: 'MERGED', headRefName: 'release/4.0.0', baseRefName: 'main' }] }));
  const r = await sync.watchStep(entry, repos, cfg);
  assert.strictEqual(r.state, 'merged');
  assert.deepStrictEqual(r.results.map((x) => [x.name, x.ok]), [['w-a', true], ['w-b', true]]);
  assert.strictEqual(sh(a.origin, 'rev-list', '--count', 'develop..main'), '0');
  assert.notStrictEqual(sh(c.origin, 'rev-list', '--count', 'develop..main'), '0');
  fs.writeFileSync(store, JSON.stringify({ prs: [{ repo: 'TechLins/w-a', number: 1, state: 'CLOSED', headRefName: 'release/4.0.0', baseRefName: 'main' }] }));
  assert.strictEqual((await sync.watchStep(entry, repos, cfg)).state, 'closed');
});
