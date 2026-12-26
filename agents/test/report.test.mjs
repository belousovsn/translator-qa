// The report survives quotes the model forgot to escape: node test/report.test.mjs
import assert from 'node:assert/strict';
import { REPORT_END, REPORT_START, escapeStrayQuotes, extractReport } from '../lib/prompt.mjs';

const wrap = (json) => `Готово.\n${REPORT_START}\n${json}\n${REPORT_END}`;

// A valid report is read as it is, escaped quotes and brackets in the text included.
const valid = { steps: [{ n: 1, result: 'нажал "Играть", потом "Назад"', ok: true }], findings: [], known: [{ note: 'путь C:\\x' }] };
assert.deepEqual(extractReport(wrap(JSON.stringify(valid, null, 2))), valid);
assert.equal(escapeStrayQuotes(JSON.stringify(valid)), JSON.stringify(valid));

// The report of hy-veteran, 2026-12-26 15:49 UTC.
const stray = '{ "steps": [{ "n": 13, "result": "нашлись три карточки: соседка, «дом / дома», «дом (здание)"», у двух нет описания", "ok": true }], "findings": [] }';
assert.equal(extractReport(wrap(stray)).steps[0].result, 'нашлись три карточки: соседка, «дом / дома», «дом (здание)"», у двух нет описания');
assert.equal(extractReport(wrap(stray)).steps[0].ok, true);

// A quoted word in the middle, one before a comma of the sentence, one at the end.
const words = '{ "a": "слово "дом" и "мост", потом "яма"", "b": ["x", 1, null] }';
assert.deepEqual(extractReport(wrap(words)), { a: 'слово "дом" и "мост", потом "яма"', b: ['x', 1, null] });

// What is broken otherwise is still no report.
assert.equal(extractReport(wrap('{ "steps": [')), null);
assert.equal(extractReport('без отчёта'), null);

console.log('report: ok');
