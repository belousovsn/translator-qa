// The runner walks one persona end to end with a stub in place of Claude (#747):
// guards the order of setup in runPersona, which no other test reaches.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(path.join(tmpdir(), 'qa-run-'));
try {
  const stub = path.join(tmp, 'claude-stub.mjs');
  const report = { summary: 'ok', goals: [{ goal: 'g', reached: true }], steps: [], findings: [], known: [] };
  const result = { type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: `done\n<<<REPORT\n${JSON.stringify(report)}\nREPORT>>>` };
  writeFileSync(stub, `process.stdout.write(${JSON.stringify(JSON.stringify(result) + '\n')});\n`);
  const data = path.join(tmp, 'data');
  execFileSync(process.execPath, [path.join(here, '..', 'run.mjs'), 'guest-el-games-dark', '--no-probe', '--no-notify', '--no-verify', '--seed=5'], {
    env: { ...process.env, CLAUDE_BIN: stub, QA_AGENTS_HOME: data, QA_AGENTS_GITHUB_TOKEN: '', TELEGRAM_BOT_TOKEN: '' },
    stdio: 'pipe',
  });
  const runs = path.join(data, 'runs', 'guest-el-games-dark');
  const [dir] = readdirSync(runs);
  const meta = JSON.parse(readFileSync(path.join(runs, dir, 'meta.json'), 'utf8'));
  assert.equal(meta.status, "ok", meta.error);
  assert.equal(meta.browser, 'webkit');
  assert.equal(meta.goals.length, 3);
  assert.ok(existsSync(path.join(runs, dir, 'report.json')));
  const prompt = readFileSync(path.join(runs, dir, 'prompt.md'), 'utf8');
  assert.match(prompt, /iPhone 15 \(движок Safari\)/);
  assert.ok(!prompt.includes('(всегда)'));
  const mcp = JSON.parse(readFileSync(path.join(runs, dir, 'playwright-mcp.json'), 'utf8'));
  assert.equal(mcp.browser.browserName, 'webkit');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log('run-persona ok');
