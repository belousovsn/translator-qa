// The persona's pace (#747): times from the log of a run, and a scenario slowed down by them.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildSteps, readActions } from '../lib/evidence.mjs';
import { MAX_PAUSE, MAX_PAUSES, totalPause, usualPause, withPauses } from '../lib/pace.mjs';
import { describeStep, validateScenario } from '../lib/replay.mjs';

const file = path.join(mkdtempSync(path.join(tmpdir(), 'qa-pace-')), 'stream.jsonl');
const t0 = Date.parse('2026-12-21T23:10:00Z');
const stamp = (s) => new Date(t0 + s * 1000).toISOString();
let id = 0;
const lines = [];
const line = (m, s) => lines.push(JSON.stringify({ ...m, ...(s == null ? {} : { timestamp: stamp(s) }) }));
const use = (name, s) => (line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${(id += 1)}`, name: `mcp__browser__browser_${name}`, input: {} }] } }, s), `t${id}`);
const result = (call, s, code = 'x') => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: call, content: [{ type: 'text', text: `### Ran Playwright code\n\`\`\`js\n${code}\n\`\`\`` }] }] } }, s);
const act = (name, from, to, code) => result(use(name, from), to, code);

line({ type: 'system', subtype: 'init' });
act('navigate', 0, 2, 'открыть Игры'); // 1
act('snapshot', 3, 4); // 2: no line of its own, its time belongs to the pause
act('click', 10, 11, 'Коллекция'); // 3
// Two calls sent at once: the second starts when the first ends.
const [a, b] = [use('click', 15), use('click', 15)]; // 4, 5
result(a, 16, 'сеть пропала');
result(b, 18, 'Игры');
act('wait_for', 20, 40, 'ждать'); // 6
writeFileSync(file, lines.join('\n'));

const actions = readActions(file);
assert.deepEqual(actions.map((x) => [x.n, x.pause]), [[1, null], [3, 8000], [4, 4000], [5, 0], [6, 2000]]);
assert.match(buildSteps(actions), /^#1 открыть Игры\n#3 \[пауза 8\.0 с\] Коллекция\n#4 \[пауза 4\.0 с\] сеть пропала\n#5 \[пауза 0\.0 с\] Игры\n#6 \[пауза 2\.0 с\] ждать$/);
assert.equal(usualPause(actions), 8000, '40 s for 5 actions');

const on = { role: 'link', name: 'x' };
const check = { expect: 'x', url: '/' };
const slow = (steps, list = actions) => withPauses({ steps, check }, list);
const pauses = (s) => s.steps.map((x) => x.pause ?? 0);
// "from" gives back the time since the last such step, what was left out in between included.
const steps = [{ do: 'signIn', account: 'QA_FRESH' }, { do: 'goto', url: '/', from: 1 }, { do: 'waitFor', on }, { do: 'offline', from: 4 }, { do: 'click', on, from: 5 }];
assert.deepEqual(pauses(slow(steps)), [0, 0, 0, 13_000, 0]);
// A wait written by the model counts, a longer pause of its own stays.
assert.deepEqual(pauses(slow([{ do: 'goto', url: '/', from: 1 }, { do: 'wait', ms: 5000 }, { do: 'offline', from: 4 }])), [0, 0, 8000]);
assert.deepEqual(pauses(slow([{ do: 'goto', url: '/', from: 1 }, { do: 'offline', from: 4, pause: 20_000 }])), [0, 20_000]);
// Without numbers, or with impossible ones, every action gets the usual pause.
assert.deepEqual(pauses(slow([{ do: 'goto', url: '/' }, { do: 'click', on }, { do: 'remember', as: 'n', eval: '1' }, { do: 'click', on, from: 99 }])), [0, 8000, 0, 8000]);
assert.deepEqual(pauses(slow([{ do: 'goto', url: '/', from: 5 }, { do: 'click', on, from: 1 }])), [0, 8000]);
assert.deepEqual(pauses(slow([{ do: 'goto', url: '/' }, { do: 'click', on }], [])), [0, 4000], 'a log without times');
// A persona that thought for minutes does not hold the runner for as long.
const long = Array.from({ length: 12 }, (_, i) => ({ n: i + 1, start: i * 200_000, end: i * 200_000 + 1, pause: 199_999 }));
const capped = slow(long.map((x, i) => (i ? { do: 'click', on, from: x.n } : { do: 'goto', url: '/', from: 1 })), long);
assert.ok(totalPause(capped) <= MAX_PAUSES && totalPause(capped) > MAX_PAUSES / 2);
assert.ok(Math.max(...pauses(capped)) <= MAX_PAUSE);
assert.deepEqual(validateScenario(capped, 'https://test.memdecks.com'), []);
assert.equal(JSON.stringify(withPauses(capped, long)), JSON.stringify(capped), 'slowing down twice changes nothing');
assert.equal(slow(steps).check.settle, 8000);

assert.equal(describeStep({ do: 'offline', pause: 13_000 }), 'через 13 с выключить интернет');
assert.match(validateScenario({ steps: [{ do: 'goto', url: '/', pause: MAX_PAUSE + 1 }], check }, 'https://test.memdecks.com').join(), /"pause" от 0 до/);
assert.match(validateScenario({ steps: Array.from({ length: 6 }, () => ({ do: 'goto', url: '/', pause: MAX_PAUSE })), check }, 'https://test.memdecks.com').join(), /вместе больше 5 мин/);
console.log('pace ok');
