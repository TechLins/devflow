'use strict';
// Checks the tools the app uses on this machine: git and the GitHub CLI login (gh auth).
const { exec } = require('./run');

// org: the company's GitHub organization; tells whether the dev's account can see it.
async function check(org) {
  const [g, h] = await Promise.all([exec('git', ['--version']), exec('gh', ['--version'])]);
  const out = {
    git: g.ok ? g.stdout.trim() : '', gh: h.ok ? h.stdout.split(/\r?\n/)[0].trim() : '',
    login: '', loggedIn: false, problem: '',
  };
  if (!g.ok) { out.problem = 'git'; return out; }
  if (!h.ok) { out.problem = 'gh'; return out; }
  const who = await exec('gh', ['api', 'user', '--jq', '.login']);
  out.loggedIn = who.ok && Boolean(who.stdout.trim());
  out.login = out.loggedIn ? who.stdout.trim() : '';
  if (!out.loggedIn) { out.problem = 'login'; return out; }
  if (org) {
    const o = await exec('gh', ['api', `orgs/${org}`, '--jq', '.login']);
    out.org = org;
    out.orgAccess = o.ok && o.stdout.trim().toLowerCase() === org.toLowerCase();
    if (!out.orgAccess) out.problem = 'org';
  }
  return out;
}

module.exports = { check };
