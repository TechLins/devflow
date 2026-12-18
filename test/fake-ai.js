'use strict';
// Fake "AI command" for the tests: reads the prompt from stdin and answers by FAKE_AI_MODE.
const fs = require('fs');
let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  if (process.env.FAKE_AI_PROMPT) fs.writeFileSync(process.env.FAKE_AI_PROMPT, input);
  const mode = process.env.FAKE_AI_MODE || 'json';
  if (mode === 'fail') { process.stderr.write('modelo não encontrado'); process.exit(3); }
  if (mode === 'slow') { setTimeout(() => {}, 60000); return; }
  if (mode === 'bad') { process.stdout.write('Claro! Aqui vai: feat: algo'); return; }
  process.stdout.write('Aqui está:\n```json\n{"type":"FEAT","scope":"Saque","description":"desativar saque em múltiplos partners.","body":"Bloqueia o saque quando o cliente tem mais de um partner."}\n```\n');
});
