'use strict';
// Jira reading against a fake Jira on 127.0.0.1, and the encrypted token file with a fake cipher.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const jira = require('../core/jira');
const secret = require('../core/secret');

const AUTH = { email: 'dev@techlins.com', token: 't0k3n' };
const BASIC = 'Basic ' + Buffer.from('dev@techlins.com:t0k3n').toString('base64');
const ISSUES = {
  'DJB-254': { summary: 'Descarga admin condicionada ao super admin', issuetype: { name: 'Bug' }, status: { name: 'Em andamento' }, customfield_10436: 'hotfix/DJB-254-descarga-admin-condicionada-super-admin' },
  'DJB-300': { summary: 'Ajustar limite de aposta no bolão', issuetype: { name: 'História' }, status: { name: 'Pronto para Sprint' }, customfield_10436: 'feature/DJB-300-ajustar-limite-bolao' },
  'DJB-301': { summary: 'Validar limite', issuetype: { name: 'Subtarefa' }, status: { name: 'Pronto para Sprint' }, customfield_10436: null, parent: { key: 'DJB-300' } },
  'DJB-302': { summary: 'Corrigir saldo do cliente após estorno', issuetype: { name: 'Bug' }, status: { name: 'Backlog' }, customfield_10436: null },
};

let server; let base; let lastJql = '';
test.before(async () => {
  server = http.createServer((req, res) => {
    if (req.headers.authorization !== BASIC) { res.writeHead(401); res.end('{}'); return; }
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/rest/api/3/search/jql') {
      // Records the JQL; answers with every issue (the code filters by key prefix).
      lastJql = u.searchParams.get('jql');
      if (req.method !== 'GET') { res.writeHead(405); res.end('{}'); return; }
      res.end(JSON.stringify({ issues: Object.entries(ISSUES).map(([key, fields]) => ({ key, fields })) }));
      return;
    }
    if (u.pathname === '/rest/api/3/myself') { res.end(JSON.stringify({ displayName: 'Dev Teste', emailAddress: AUTH.email })); return; }
    const m = /^\/rest\/api\/3\/issue\/([^/]+)$/.exec(u.pathname);
    const f = m && ISSUES[decodeURIComponent(m[1])];
    if (!f) { res.writeHead(404); res.end(JSON.stringify({ errorMessages: ['não existe'] })); return; }
    res.end(JSON.stringify({ key: decodeURIComponent(m[1]), fields: f }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const cfg = () => ({ jiraUrl: base, jiraBranchField: 'customfield_10436' });

test('lê o campo Branch da issue (hotfix)', async () => {
  const r = await jira.issue(cfg(), AUTH, 'djb-254');
  assert.strictEqual(r.branch, 'hotfix/DJB-254-descarga-admin-condicionada-super-admin');
  assert.strictEqual(r.type, 'Bug');
  assert.strictEqual(r.fromParent, false);
  assert.strictEqual(r.url, `${base}/browse/DJB-254`);
});

test('autocompletar: issues do dev pelo prefixo, por id parcial e por texto', async () => {
  const mine = await jira.search(cfg(), AUTH, 'djb');
  assert.match(lastJql, /project = "DJB" AND assignee = currentUser\(\) AND statusCategory != Done/);
  assert.strictEqual(mine.length, 4);
  const part = await jira.search(cfg(), AUTH, 'DJB-30');
  assert.doesNotMatch(lastJql, /assignee/);
  assert.deepStrictEqual(part.map((x) => x.key), ['DJB-300', 'DJB-301', 'DJB-302']);
  assert.strictEqual(part[0].branch, 'feature/DJB-300-ajustar-limite-bolao');
  assert.strictEqual(part[2].branch, '');
  await jira.search(cfg(), AUTH, 'limite "bolão"');
  assert.match(lastJql, /^text ~ "limite  bolão\*"/);
  assert.deepStrictEqual(await jira.search(cfg(), AUTH, 'd'), []);
});

test('subtarefa sem Branch usa a branch da issue pai', async () => {
  const r = await jira.issue(cfg(), AUTH, 'DJB-301');
  assert.strictEqual(r.branch, 'feature/DJB-300-ajustar-limite-bolao');
  assert.strictEqual(r.fromParent, true);
});

test('sem Branch: sugere fix para Bug', async () => {
  const r = await jira.issue(cfg(), AUTH, 'DJB-302');
  assert.strictEqual(r.branch, '');
  assert.strictEqual(r.suggestedKind, 'fix');
});

test('erros claros: login recusado, issue inexistente, id inválido, sem token', async () => {
  await assert.rejects(jira.issue(cfg(), { email: 'x@y.z', token: 'errado' }, 'DJB-254'), /recusou o login/);
  await assert.rejects(jira.issue(cfg(), AUTH, 'DJB-999'), /DJB-999 não encontrada/);
  await assert.rejects(jira.issue(cfg(), AUTH, 'abc'), /Id do Jira inválido/);
  await assert.rejects(jira.issue(cfg(), null, 'DJB-254'), /token do Jira/);
  await assert.rejects(jira.issue({ jiraUrl: 'http://jira.exemplo.com' }, AUTH, 'DJB-254'), /https/);
  assert.deepStrictEqual(await jira.me(cfg(), AUTH), { name: 'Dev Teste', email: AUTH.email });
});

test('token fica criptografado e vazio mantém o salvo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfsec-'));
  const crypto = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (s) => Buffer.from(s, 'utf8').map((b) => b ^ 0x5a),
    decryptStringAsync: async (b) => ({ result: Buffer.from(b).map((x) => x ^ 0x5a).toString('utf8'), shouldReEncrypt: false }),
  };
  const s = secret.create(() => dir, crypto);
  assert.deepStrictEqual(await s.info(), { email: '', hasToken: false, canEncrypt: true });
  await s.write(AUTH);
  assert.ok(!fs.readFileSync(path.join(dir, 'jira-auth.bin'), 'utf8').includes('t0k3n'), 'token em texto puro');
  await s.write({ email: 'outro@techlins.com', token: '' });
  assert.deepStrictEqual(await s.read(), { email: 'outro@techlins.com', token: 't0k3n' });
  await assert.rejects(secret.create(() => dir, { ...crypto, isAsyncEncryptionAvailable: async () => false }).write({ email: 'a@b.c', token: 'x' }), /cofre/);
  await s.write({ email: '', token: '' });
  assert.strictEqual(await s.read(), null);
});
