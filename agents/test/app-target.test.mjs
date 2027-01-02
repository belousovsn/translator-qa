// A persona of the iPhone app (Translator-app#1107) opens the app, not the website.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { goalPool } from '../lib/goals.mjs';
import { isAppPersona, loadPersonas, parsePersona, startUrl } from '../lib/personas.mjs';
import { buildPlannerPrompt } from '../lib/planner.mjs';
import { buildPrompt } from '../lib/prompt.mjs';

const agents = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const STAND = 'https://test.memdecks.com';
const personas = loadPersonas(path.join(agents, 'personas'));
const app = personas.find((p) => p.id === 'novice-ru-app');
const site = personas.find((p) => p.id === 'novice-ru-phone');

assert.deepEqual(personas.filter(isAppPersona).map((p) => p.id), ['novice-ru-app']);
assert.ok(goalPool(app.body).items.length > Number(app.goals));
assert.equal(startUrl(app, STAND), `${STAND}/app-preview`);
assert.equal(startUrl(site, STAND), STAND);

const prompt = (persona, target) => buildPrompt({
  persona, baseUrl: startUrl(persona, STAND), target, rules: '', accepted: '', plan: { events: [] }, maxActions: 10,
});
const notes = readFileSync(path.join(agents, 'app.md'), 'utf8');
assert.match(prompt(app, notes), /Открой https:\/\/test\.memdecks\.com\/app-preview и иди/);
assert.match(prompt(app, notes), /Приложение iPhone →/);
assert.ok(!prompt(site, '').includes('app-preview'));

const planner = buildPlannerPrompt({ diff: 'x', personas, maxPersonas: 2 });
assert.match(planner, /- novice-ru-app \[приложение iPhone\]: /);
assert.match(planner, /- novice-ru-phone: /);

const wrong = path.join(mkdtempSync(path.join(tmpdir(), 'qa-target-')), 'x.md');
writeFileSync(wrong, '---\nid: x\nname: x\ndevice: x\nlocale: x\naccount: guest\ntarget: ipad\n---\nтекст');
assert.throws(() => parsePersona(wrong), /unknown target "ipad"/);
console.log('app target ok');
