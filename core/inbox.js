'use strict';
// Pull requests waiting for the dev: review requested from them (or their team), and their own.
const { ghJson, exec, why, pool } = require('./run');

const FIELDS = 'number,title,url,author,createdAt,updatedAt,isDraft,repository';
const VIEW = 'headRefName,baseRefName,reviewDecision,latestReviews';

async function search(args, org) {
  const r = await exec('gh', ['search', 'prs', '--state', 'open', '--limit', '100', '--json', FIELDS, ...(org ? ['--owner', org] : []), ...args]);
  if (!r.ok) throw new Error(why(r, 'A busca no GitHub falhou'));
  try { return JSON.parse(r.stdout) || []; } catch { return []; }
}

const login = (a) => (a && (a.login || a.name)) || '';

async function details(list) {
  return pool(list, 6, async (p) => {
    const full = p.repository && (p.repository.nameWithOwner || p.repository.fullName) || '';
    const more = full ? await ghJson(['pr', 'view', String(p.number), '-R', full, '--json', VIEW]) : null;
    const m = more || {};
    return {
      id: `${full}#${p.number}`, repo: full, repoName: full.split('/')[1] || full, number: p.number,
      title: p.title || '', url: p.url, author: login(p.author), createdAt: p.createdAt || '', draft: Boolean(p.isDraft),
      head: m.headRefName || '', base: m.baseRefName || '', decision: m.reviewDecision || '',
      approvedBy: (m.latestReviews || []).filter((r) => r && r.state === 'APPROVED').map((r) => login(r.author)).filter(Boolean),
    };
  });
}

async function me() {
  const r = await exec('gh', ['api', 'user', '--jq', '.login']);
  return r.ok ? r.stdout.trim() : '';
}

// org: only pull requests of the company's GitHub organization.
async function getInbox(org) {
  const [login0, requested, mine] = await Promise.all([me(), search(['--review-requested=@me'], org), search(['--author=@me'], org)]);
  const toReview = (await details(requested)).filter((p) => !p.draft && p.author !== login0);
  const own = await details(mine);
  const byAge = (a, b) => String(a.createdAt).localeCompare(String(b.createdAt));
  toReview.sort(byAge); own.sort(byAge);
  return { me: login0, toReview, mine: own, count: toReview.length, at: new Date().toISOString() };
}

module.exports = { getInbox };
