'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const ai = require('../core/ai');

const FAKE = path.join(__dirname, 'fake-ai.js');
const CMD = `"${process.execPath}" "${FAKE}"`;

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-ai-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir });
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'saque.js'), 'module.exports = 1;\n');
  g('add', '.'); g('commit', '-qm', 'init');
  fs.writeFileSync(path.join(dir, 'saque.js'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(dir, 'novo.js'), 'const segredo = "fora";\n');
  fs.writeFileSync(path.join(dir, 'outro.js'), 'nao deve ir\n');
  return dir;
}

test('parses the command with quotes', () => {
  assert.deepStrictEqual(ai.parseCommand(`ollama run "llama 3" 'a b'`), ['ollama', 'run', 'llama 3', 'a b']);
});

test('suggests the fields from the AI answer, sending only the marked files', async () => {
  const dir = repo();
  const promptFile = path.join(dir, '..', `prompt-${path.basename(dir)}.txt`);
  process.env.FAKE_AI_PROMPT = promptFile;
  process.env.FAKE_AI_MODE = 'json';
  const r = await ai.suggest(dir, { command: CMD, files: ['saque.js', 'novo.js'], branch: 'feature/DJB-99-desativar-saque' });
  assert.deepStrictEqual([r.type, r.scope, r.description], ['feat', 'saque', 'desativar saque em múltiplos partners']);
  assert.match(r.body, /mais de um partner/);
  const sent = fs.readFileSync(promptFile, 'utf8');
  assert.match(sent, /Issue: DJB-99/);
  assert.match(sent, /\+module\.exports = 2;/);
  assert.match(sent, /arquivo novo: novo\.js/);
  assert.doesNotMatch(sent, /nao deve ir/);
  delete process.env.FAKE_AI_PROMPT;
});

test('cuts a big diff and says so', async () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'grande.txt'), 'x'.repeat(ai.MAX_DIFF + 500));
  process.env.FAKE_AI_MODE = 'json';
  const r = await ai.suggest(dir, { command: CMD, files: ['grande.txt'], branch: 'fix/DJB-1-a' });
  assert.strictEqual(r.cut, true);
});

test('clear errors: bad answer, failure, missing program, timeout and cancel', async () => {
  const dir = repo();
  process.env.FAKE_AI_MODE = 'bad';
  await assert.rejects(ai.suggest(dir, { command: CMD, files: ['saque.js'] }), /formato esperado/);
  process.env.FAKE_AI_MODE = 'fail';
  await assert.rejects(ai.suggest(dir, { command: CMD, files: ['saque.js'] }), /código 3.*modelo não encontrado/);
  await assert.rejects(ai.suggest(dir, { command: 'nao-existe-ia-xyz -p', files: ['saque.js'] }), /Não encontrei "nao-existe-ia-xyz"/);
  process.env.FAKE_AI_MODE = 'slow';
  await assert.rejects(ai.suggest(dir, { command: CMD, files: ['saque.js'], timeoutMs: 1500 }), /não respondeu em 2 segundos/);
  const p = ai.suggest(dir, { command: CMD, files: ['saque.js'], id: 'x' });
  setTimeout(() => ai.cancel('x'), 800);
  await assert.rejects(p, /Cancelado/);
});

test('rejects a type that does not exist', () => {
  assert.throws(() => ai.parseAnswer('{"type":"feature","description":"x"}'), /tipo que não existe/);
});
