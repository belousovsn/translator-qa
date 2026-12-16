// Browser check of draw-strokes.js (not part of `npm run check`: needs Chromium
// and the test stand). Ink Garden from the stand runs in an iframe of a fake
// host on the app's origin, as in the app. The code traces the first lesson's
// characters and then writes them from memory; each one must move the lesson on.
// SHOTS=<folder> saves a screenshot after every character. BROWSER=webkit runs
// it as an iPhone 15 with touch, like the iPhone personas.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DRAW_STROKES_CODE } from '../lib/games.mjs';

const require = createRequire(import.meta.url);
const { chromium, webkit, devices } = require('playwright');

const HOST = 'https://test.memdecks.com';
const GAME = 'https://test.ink-garden.memdecks.com';
const hostHtml = `<!doctype html><body style="margin:0"><iframe id="g" src="${GAME}/" style="width:100%;height:640px;border:3px solid #000"></iframe><script>
const reply = (m) => document.getElementById('g').contentWindow.postMessage(m, '*');
addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.type === 'game:ready') reply({ type: 'translator:init', apiBase: location.origin, targetLang: 'ja', sourceLang: 'en', uiLocale: 'en', cards: [], capabilities: { progress: true } });
  if (d.type === 'game:load-progress') reply({ type: 'translator:progress', requestId: d.requestId, ok: true, slot: d.slot, state: null, version: null, updatedAt: null });
  if (d.type === 'game:save-progress') reply({ type: 'translator:progress-saved', requestId: d.requestId, ok: true, slot: d.slot, updatedAt: new Date().toISOString() });
});
</script></body>`;

const iphone = process.env.BROWSER === 'webkit';
const browser = await (iphone ? webkit : chromium).launch();
const page = await browser.newPage(iphone ? devices['iPhone 15'] : { viewport: { width: 1000, height: 900 } });
await page.context().route(`${HOST}/**`, (r) => {
  if (new URL(r.request().url()).pathname.startsWith('/api/')) return r.fulfill({ status: 401, json: {} });
  return r.fulfill({ contentType: 'text/html', body: hostHtml });
});
await page.goto(`${HOST}/`);
const draw = () => new Function(`return (${DRAW_STROKES_CODE})`)()(page);
let n = 0;
const shot = () => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${++n}.png` });
const game = page.frameLocator('iframe');
const heading = () => game.locator('body').innerText().then((t) => t.replace(/\s+/g, ' ').slice(0, 80));

await game.getByRole('button', { name: 'Start' }).first().waitFor();
assert.match(await draw(), /доски для письма не видно/);
await game.getByRole('button', { name: 'Start' }).first().click();

for (let i = 0; i < 3; i += 1) {
  await game.getByRole('button', { name: 'Trace it' }).click();
  await page.waitForTimeout(1000);
  const before = await heading();
  assert.match(await draw(), /^написано черт: \d+$/);
  await page.waitForTimeout(2000);
  await shot();
  assert.notEqual(await heading(), before, `traced character ${i + 1} did not move the lesson on`);
}
for (let i = 0; i < 3; i += 1) {
  await game.getByText('Write it from memory').waitFor();
  const before = await heading();
  assert.match(await draw(), /^написано черт: \d+$/);
  await page.waitForTimeout(2000);
  await shot();
  assert.notEqual(await heading(), before, `written character ${i + 1} did not move the lesson on`);
}
await browser.close();
console.log('draw strokes ok');
