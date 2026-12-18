'use strict';
// Data of the "Início" tab: the dev's flow branches in every repository, with their pull requests (one
// `gh pr list` per repository, not one per branch) and what needs attention in each repository.
const repos = require('./repos');
const flow = require('./flow');
const { git, ghJson, pool } = require('./run');

const PR_FIELDS = 'number,url,headRefName,baseRefName,state,isDraft,reviewDecision,title';

async function work(cfg) {
  const c = flow.defaults(cfg);
  const list = (await repos.scan(cfg.folders, cfg)).filter((r) => !r.error);
  const branches = [];
  const attention = [];
  await pool(list, 4, async (r) => {
    const names = (await flow.localBranches(r.dir)).filter((b) => flow.parseBranch(b));
    const prs = names.length ? (await ghJson(['pr', 'list', '-R', r.full, '--author', '@me', '--state', 'all', '--limit', '200', '--json', PR_FIELDS], r.dir)) || [] : [];
    for (const b of names) {
      const st = await flow.branchState(r.dir, b, cfg);
      branches.push({ ...flow.parseBranch(b), branch: b, repo: r.name, dir: r.dir, ...st, prs: (Array.isArray(prs) ? prs : []).filter((p) => p.headRefName === b) });
    }
    // Attention: conflicts, current flow branch not published or behind its base.
    const conflicts = (r.files || []).filter((f) => f.state === 'U').length;
    if (conflicts) attention.push({ dir: r.dir, repo: r.name, kind: 'conflict', text: `${conflicts} arquivo(s) com conflito em ${r.branch}` });
    if (r.flow && !r.upstream) attention.push({ dir: r.dir, repo: r.name, kind: 'unpublished', text: `${r.branch} não está publicada no GitHub` });
    if (r.behind) attention.push({ dir: r.dir, repo: r.name, kind: 'behind', text: `${r.behind} commit(s) do GitHub para baixar em ${r.branch}` });
    if (r.flow) {
      const base = flow.baseOf(r.branch, c);
      const x = await git(r.dir, ['rev-list', '--count', `HEAD..refs/remotes/${c.remote}/${base}`]);
      const n = x.ok ? Number(x.stdout.trim()) || 0 : 0;
      if (n) attention.push({ dir: r.dir, repo: r.name, kind: 'base', text: `${r.branch} está ${n} commit(s) atrás da ${base}` });
    }
  });
  branches.sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }) || a.repo.localeCompare(b.repo));
  return { branches, attention, at: new Date().toISOString() };
}

// Where a flow branch is: merged (ready to close), open PR, or no PR yet.
function stage(b) {
  const open = b.prs.filter((p) => p.state === 'OPEN');
  if (open.length) return 'open';
  if (b.prs.length && b.prs.some((p) => p.state === 'MERGED')) return 'merged';
  return 'nopr';
}

module.exports = { work, stage };
