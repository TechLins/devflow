'use strict';
// Reads an issue from Jira Cloud with the dev's own e-mail and API token
// (https://id.atlassian.com/manage-profile/security/api-tokens). Read-only.

const https = require('https');
const http = require('http');
const { URL } = require('url');

const DEFAULT_BRANCH_FIELD = 'customfield_10436';
const KEY = /^[A-Z][A-Z0-9]+-\d+$/;

function request(base, path, auth, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(path, base.replace(/\/+$/, '') + '/'); } catch { reject(new Error('Endereço do Jira inválido.')); return; }
    // Only https, except a local address (used by the tests).
    const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) { reject(new Error('O endereço do Jira precisa ser https://')); return; }
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: 'Basic ' + Buffer.from(`${auth.email}:${auth.token}`).toString('base64'),
      },
      timeout: timeoutMs,
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; if (body.length > 2e6) req.destroy(); });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(body); } catch { /* not json */ }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('O Jira demorou para responder.')));
    req.on('error', (e) => reject(new Error(`Não deu para falar com o Jira: ${e.message}`)));
    req.end();
  });
}

function explain(status, json, key) {
  if (status === 401) return 'O Jira recusou o login. Confira o e-mail e o token em Configurações.';
  if (status === 403) return 'Seu usuário do Jira não tem acesso a essa issue.';
  if (status === 404) return key ? `Issue ${key} não encontrada (ou sem acesso).` : 'Não encontrado.';
  const msg = json && (json.errorMessages || []).join(' ');
  return msg || `O Jira respondeu ${status}.`;
}

function ready(cfg, auth) {
  if (!cfg.jiraUrl) throw new Error('Informe o endereço do Jira em Configurações.');
  if (!auth || !auth.email || !auth.token) throw new Error('Informe o seu e-mail e token do Jira em Configurações.');
}

async function me(cfg, auth) {
  ready(cfg, auth);
  const r = await request(cfg.jiraUrl, 'rest/api/3/myself', auth);
  if (r.status !== 200) throw new Error(explain(r.status, r.json));
  return { name: r.json.displayName || '', email: r.json.emailAddress || auth.email };
}

// The issue's summary, type, status and planned branch (the Branch field).
async function issue(cfg, auth, rawKey) {
  ready(cfg, auth);
  const key = String(rawKey || '').trim().toUpperCase();
  if (!KEY.test(key)) throw new Error('Id do Jira inválido, ex.: DJB-123.');
  const field = cfg.jiraBranchField || DEFAULT_BRANCH_FIELD;
  const r = await request(cfg.jiraUrl, `rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,issuetype,status,parent,${encodeURIComponent(field)}`, auth);
  if (r.status !== 200) throw new Error(explain(r.status, r.json, key));
  const f = (r.json && r.json.fields) || {};
  let branch = typeof f[field] === 'string' ? f[field].trim() : '';
  let fromParent = false;
  // A subtask uses its parent's branch (team rule).
  if (!branch && f.parent && f.parent.key) {
    const p = await request(cfg.jiraUrl, `rest/api/3/issue/${encodeURIComponent(f.parent.key)}?fields=${encodeURIComponent(field)}`, auth);
    const pb = p.status === 200 && p.json && p.json.fields && p.json.fields[field];
    if (typeof pb === 'string' && pb.trim()) { branch = pb.trim(); fromParent = true; }
  }
  const type = (f.issuetype && f.issuetype.name) || '';
  return {
    key: r.json.key || key,
    summary: f.summary || '',
    type,
    status: (f.status && f.status.name) || '',
    branch,
    fromParent,
    // Without a Branch field, a suggestion by the issue type: Bug -> fix, others -> feature.
    suggestedKind: /bug/i.test(type) ? 'fix' : 'feature',
    url: `${cfg.jiraUrl.replace(/\/+$/, '')}/browse/${r.json.key || key}`,
  };
}

// Issues for the autocomplete (read-only): "DJB" or "DJB-" lists the dev's open issues in the project;
// "DJB-25" the open issues of the project whose key starts with it; other text searches the issues' text.
async function search(cfg, auth, rawQuery, max = 8) {
  ready(cfg, auth);
  const q = String(rawQuery || '').trim();
  if (q.length < 2) return [];
  const field = cfg.jiraBranchField || DEFAULT_BRANCH_FIELD;
  const proj = /^([A-Za-z][A-Za-z0-9]+)(-\d*)?$/.exec(q);
  const mine = proj && !/\d/.test(proj[2] || '');
  const jql = proj
    ? `project = "${proj[1].toUpperCase()}"${mine ? ' AND assignee = currentUser()' : ''} AND statusCategory != Done ORDER BY updated DESC`
    : `text ~ "${q.replace(/["\\]/g, ' ').trim()}*" AND statusCategory != Done ORDER BY updated DESC`;
  const r = await request(cfg.jiraUrl, `rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=50&fields=summary,issuetype,status,${encodeURIComponent(field)}`, auth);
  if (r.status === 400 && proj) return []; // not a project key: nothing to suggest
  if (r.status !== 200) throw new Error(explain(r.status, r.json));
  const prefix = q.toUpperCase();
  return ((r.json && r.json.issues) || [])
    .filter((i) => !proj || i.key.toUpperCase().startsWith(prefix))
    .slice(0, max)
    .map((i) => {
      const f = i.fields || {};
      return { key: i.key, summary: f.summary || '', type: (f.issuetype && f.issuetype.name) || '', status: (f.status && f.status.name) || '', branch: typeof f[field] === 'string' ? f[field].trim() : '' };
    });
}

module.exports = { issue, me, search, DEFAULT_BRANCH_FIELD };
