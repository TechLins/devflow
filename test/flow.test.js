'use strict';
// Runs the flow against real git repositories with a local remote standing in for GitHub,
// and a stand-in for gh. Nothing reaches the network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-test-'));
process.env.DEVFLOW_GH_SCRIPT = path.join(__dirname, 'fake-gh.js');
process.env.DEVFLOW_FAKE_STORE = path.join(tmp, 'prs.json');
const flow = require('../core/flow');

const sh = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
const ID = ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com'];

// A bare repository as "GitHub", with main and develop, and a clone whose origin looks like github.com.
const origin = path.join(tmp, 'acme-api.git');
const seed = path.join(tmp, 'seed');
const clone = path.join(tmp, 'api');
sh(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
sh(tmp, 'init', '-q', '-b', 'main', seed);
fs.writeFileSync(path.join(seed, 'a.txt'), 'one\n');
fs.mkdirSync(path.join(seed, '.github'));
fs.writeFileSync(path.join(seed, '.github', 'pull_request_template.md'), '## Como testar\n');
sh(seed, 'add', '-A'); sh(seed, ...ID, 'commit', '-qm', 'init');
sh(seed, 'remote', 'add', 'origin', origin);
sh(seed, 'push', '-q', 'origin', 'main');
sh(seed, 'push', '-q', 'origin', 'main:develop');
sh(tmp, 'clone', '-q', origin, clone);
sh(clone, 'config', 'user.name', 'Dev'); sh(clone, 'config', 'user.email', 'dev@example.com');
// gh reads the GitHub name from the remote URL: point "insteadOf" so git still uses the local bare repo.
sh(clone, 'config', `url.${origin}.insteadOf`, 'https://github.com/acme/api.git');
sh(clone, 'remote', 'set-url', 'origin', 'https://github.com/acme/api.git');

const cfg = { jiraUrl: 'https://acme.atlassian.net' };

test('names branches like the Branch field', () => {
  assert.strictEqual(flow.branchName('feature', 'djb-123', 'Ajuste no Bolão!'), 'feature/DJB-123-ajuste-no-bolao');
  assert.strictEqual(flow.readInput('fix', 'DJB-9 erro no extrato').branch, 'fix/DJB-9-erro-no-extrato');
  assert.strictEqual(flow.readInput('hotfix', 'hotfix/DJB-7-ggr-cassino').branch, 'hotfix/DJB-7-ggr-cassino');
  assert.throws(() => flow.readInput('feature', 'fix/DJB-7-x'), /Fix/);
  assert.throws(() => flow.branchName('feature', '123', 'x'), /id do Jira/);
  assert.deepStrictEqual(flow.parseBranch('feature/DJB-10-a-b'), { kind: 'feature', key: 'DJB-10', slug: 'a-b' });
});

test('commit messages follow Conventional Commits with Refs', () => {
  assert.strictEqual(flow.commitMessage({ type: 'feat', scope: 'Bolão', message: 'incluir limite', key: 'DJB-1' }),
    'feat(bolao): incluir limite\n\nRefs: DJB-1');
});

test('feature: start from main, commit, finish opens one PR to develop', async () => {
  const s = await flow.start(clone, 'feature', 'DJB-123', 'ajuste no bolao', cfg);
  assert.strictEqual(s.branch, 'feature/DJB-123-ajuste-no-bolao');
  assert.strictEqual(sh(clone, 'rev-parse', '--abbrev-ref', 'HEAD'), s.branch);
  assert.ok(sh(origin, 'branch', '--list', s.branch), 'branch published');

  fs.writeFileSync(path.join(clone, 'a.txt'), 'two\n');
  const st = await flow.status(clone);
  assert.strictEqual(st.files.length, 1);
  await assert.rejects(flow.start(clone, 'fix', 'DJB-5', 'outra coisa', cfg), /alterado/);
  await assert.rejects(flow.finish(clone, cfg), /sem commit/);

  await flow.commit(clone, { type: 'feat', scope: 'bolao', message: 'ajustar limite' });
  assert.match(sh(clone, 'log', '-1', '--format=%B'), /Refs: DJB-123/);

  const f = await flow.finish(clone, cfg);
  assert.deepStrictEqual(f.results.map((r) => r.base), ['develop']);
  assert.match(f.results[0].url, /acme\/api\/pull\/1/);
  // Finishing again finds the open PR instead of opening a second one.
  const again = await flow.finish(clone, cfg);
  assert.strictEqual(again.results[0].existed, true);
  // Nothing was merged: develop on "GitHub" still has only the first commit.
  assert.strictEqual(sh(origin, 'rev-list', '--count', 'develop'), '1');
  await assert.rejects(flow.close(clone, s.branch, cfg), /falta o merge/);
});

test('hotfix: finish opens one PR, to main only; close after merge', async () => {
  await flow.switchTo(clone, 'main');
  const s = await flow.start(clone, 'hotfix', 'hotfix/DJB-7-ggr-cassino', '', cfg);
  fs.writeFileSync(path.join(clone, 'b.txt'), 'fix\n');
  await flow.commit(clone, { type: 'fix', scope: 'cassino', message: 'corrigir ggr' });
  const f = await flow.finish(clone, cfg);
  assert.deepStrictEqual(f.results.map((r) => r.base), ['main']);
  const store = JSON.parse(fs.readFileSync(process.env.DEVFLOW_FAKE_STORE, 'utf8'));
  const body = store.prs.find((p) => p.headRefName === s.branch && p.baseRefName === 'main').body;
  assert.match(body, /Refs: DJB-7/);
  assert.match(body, /## Como testar/); // the repository's PR template
  assert.match(body, /acme\.atlassian\.net\/browse\/DJB-7/);
  execFileSync(process.execPath, [process.env.DEVFLOW_GH_SCRIPT, 'merge-all'], { env: process.env });
  const c = await flow.close(clone, s.branch, cfg);
  assert.match(c.note, /apagada/);
  assert.strictEqual(sh(clone, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.strictEqual(sh(clone, 'branch', '--list', s.branch), '');
});

test('fix: starts from develop and opens the PR to develop', async () => {
  // develop moves ahead of main on "GitHub": the fix must carry that commit.
  const other = path.join(tmp, 'other');
  sh(tmp, 'clone', '-q', '-b', 'develop', origin, other);
  fs.writeFileSync(path.join(other, 'dev.txt'), 'only on develop\n');
  sh(other, 'add', '-A'); sh(other, ...ID, 'commit', '-qm', 'develop only'); sh(other, 'push', '-q', 'origin', 'develop');
  const devTip = sh(other, 'rev-parse', 'HEAD');

  await flow.switchTo(clone, 'main');
  const s = await flow.start(clone, 'fix', 'DJB-9', 'erro no extrato', cfg);
  assert.strictEqual(s.branch, 'fix/DJB-9-erro-no-extrato');
  assert.strictEqual(sh(clone, 'merge-base', '--is-ancestor', devTip, 'HEAD') === '' ? 'yes' : 'no', 'yes');
  assert.ok(fs.existsSync(path.join(clone, 'dev.txt')), 'fix came from develop');
  assert.strictEqual(flow.baseOf(s.branch, cfg), 'develop');
  fs.writeFileSync(path.join(clone, 'c.txt'), 'fix\n');
  await flow.commit(clone, { type: 'fix', message: 'corrigir extrato' });
  // Finishing from another branch (the Branches view) works without switching.
  await flow.switchTo(clone, 'main');
  const f = await flow.finish(clone, cfg, { branch: s.branch });
  assert.deepStrictEqual(f.results.map((r) => r.base), ['develop']);
  assert.strictEqual(sh(clone, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
});

test('finds the branches of a Jira id and where they stand', async () => {
  const found = await flow.findByKey(clone, 'djb-9', cfg);
  assert.deepStrictEqual(found, ['fix/DJB-9-erro-no-extrato']);
  assert.deepStrictEqual(await flow.findByKey(clone, 'DJB-999', cfg), []);
  const all = await flow.flowBranches(clone, cfg);
  assert.ok(all.includes('fix/DJB-9-erro-no-extrato') && all.includes('feature/DJB-123-ajuste-no-bolao'));
  assert.ok(!all.includes('main') && !all.includes('develop'));
  const st = await flow.branchState(clone, 'fix/DJB-9-erro-no-extrato', cfg);
  assert.strictEqual(st.local, true);
  assert.strictEqual(st.remote, true);
  assert.strictEqual(st.ahead, 0);
  assert.strictEqual(st.current, false);
});

test('only works with repositories of the organization', async () => {
  const techlins = { ...cfg, org: 'TechLins' };
  assert.strictEqual(flow.inOrg('techlins/serverJB', techlins), true);
  assert.strictEqual(flow.inOrg('acme/api', techlins), false);
  assert.strictEqual(flow.inOrg('acme/api', cfg), true); // no organization set: tests only
  await assert.rejects(flow.start(clone, 'feature', 'DJB-1', 'teste org', techlins), /TechLins/);
  await assert.rejects(flow.finish(clone, techlins, { branch: 'fix/DJB-9-erro-no-extrato' }), /TechLins/);
  const repos = require('../core/repos');
  assert.deepStrictEqual((await repos.scan([tmp], techlins)).map((r) => r.name), []);
  assert.deepStrictEqual((await repos.scan([tmp], cfg)).map((r) => r.name), ['api']);
});

test('the PR inbox searches only the organization', async () => {
  process.env.DEVFLOW_FAKE_ARGS = path.join(tmp, 'args.txt');
  const inbox = require('../core/inbox');
  await inbox.getInbox('TechLins');
  const calls = fs.readFileSync(process.env.DEVFLOW_FAKE_ARGS, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(calls.length, 2);
  for (const a of calls) assert.strictEqual(a[a.indexOf('--owner') + 1], 'TechLins');
});

test('never pushes straight to main or develop', async () => {
  await assert.rejects(flow.push(clone, cfg), /PR/);
});

test('Início: lists my flow branches with their PRs, one gh call per repository', async () => {
  const dash = require('../core/dash');
  const data = await dash.work({ ...cfg, folders: [tmp], org: 'acme' });
  assert.ok(data.branches.length, 'has branches');
  for (const b of data.branches) {
    assert.strictEqual(b.repo, 'api');
    assert.ok(['open', 'merged', 'nopr'].includes(dash.stage(b)));
    b.prs.forEach((p) => assert.strictEqual(p.headRefName, b.branch));
  }
  assert.ok(data.branches.some((b) => dash.stage(b) === 'merged'), 'a merged branch is ready to close');
  assert.ok(Array.isArray(data.attention));
});
