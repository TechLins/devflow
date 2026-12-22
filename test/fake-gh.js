#!/usr/bin/env node
// A stand-in for the GitHub CLI used by the tests. Keeps the PRs it "creates" in a JSON file.
const fs = require('fs');
const path = require('path');
const store = process.env.DEVFLOW_FAKE_STORE;
const read = () => { try { return JSON.parse(fs.readFileSync(store, 'utf8')); } catch { return { prs: [] }; } };
const save = (d) => fs.writeFileSync(store, JSON.stringify(d));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const out = (x) => { process.stdout.write(typeof x === 'string' ? x : JSON.stringify(x)); process.exit(0); };

if (args[0] === 'pr' && args[1] === 'list') {
  const head = opt('--head');
  out(read().prs.filter((p) => p.repo === opt('-R') && (!head || p.headRefName === head)));
}
if (args[0] === 'pr' && args[1] === 'view' && opt('-R')) {
  const pr = read().prs.find((p) => p.repo === opt('-R') && String(p.number) === args[2]);
  if (!pr) { process.stderr.write('no pull requests found'); process.exit(1); }
  out(pr);
}
if (args[0] === 'pr' && args[1] === 'create') {
  const d = read();
  const number = d.prs.length + 1;
  const pr = { number, repo: opt('-R'), headRefName: opt('--head'), baseRefName: opt('--base'), title: opt('--title'), body: opt('--body'), state: 'OPEN', url: `https://github.com/${opt('-R')}/pull/${number}` };
  d.prs.push(pr); save(d);
  out(pr.url + '\n');
}
// Releases: DEVFLOW_FAKE_RELEASE holds the "latest release" JSON; files are written with their name as content.
if (args[0] === 'release' && args[1] === 'view') {
  if (!process.env.DEVFLOW_FAKE_RELEASE) { process.stderr.write('release not found'); process.exit(1); }
  out(fs.readFileSync(process.env.DEVFLOW_FAKE_RELEASE, 'utf8'));
}
if (args[0] === 'release' && args[1] === 'download') {
  const name = opt('--pattern');
  fs.writeFileSync(path.join(opt('--dir'), name), name);
  out('');
}
if (args[0] === 'search' && args[1] === 'prs') {
  // Records the arguments, so the tests can check the organization filter.
  if (process.env.DEVFLOW_FAKE_ARGS) fs.appendFileSync(process.env.DEVFLOW_FAKE_ARGS, JSON.stringify(args) + '\n');
  out([]);
}
if (args[0] === 'api' && args[1] === 'user') out('dev\n');
// Permission of the dev on a repository, and devops team membership (DEVFLOW_FAKE_ROLE / DEVFLOW_FAKE_TEAM).
if (args[0] === 'api' && /\/collaborators\/dev\/permission$/.test(args[1] || '')) out({ permission: 'write', role_name: process.env.DEVFLOW_FAKE_ROLE || 'write' });
if (args[0] === 'api' && /^orgs\/[^/]+\/teams\/([^/]+)\/memberships\/dev$/.test(args[1] || '')) {
  if (process.env.DEVFLOW_FAKE_TEAM && args[1].includes(`/teams/${process.env.DEVFLOW_FAKE_TEAM}/`)) out({ state: 'active' });
  process.stderr.write('Not Found'); process.exit(1);
}
if (args[0] === 'merge-all') { const d = read(); d.prs.forEach((p) => { p.state = 'MERGED'; }); save(d); out('ok'); }
process.stderr.write('fake gh: unknown ' + args.join(' ')); process.exit(1);
