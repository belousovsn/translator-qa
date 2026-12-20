// Do the planted errors still land on the real app (#747)? Their selectors
// belong to another repository and may move. Walks the test site as a guest and
// prints which plants fired. Run: node test/plants.browser.mjs
import { PLANT_MARK } from '../lib/evidence.mjs';
import { PLANTS, plantScript } from '../lib/selfcheck.mjs';
import { chromium } from 'playwright';

const base = (process.env.TEST_BASE_URL ?? 'https://test.memdecks.com').replace(/\/$/, '');
const ids = Object.keys(PLANTS);
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', acceptDownloads: true })).newPage();
const fired = new Set();
page.on('console', (m) => m.text().startsWith(PLANT_MARK) && fired.add(m.text().slice(PLANT_MARK.length)));
await page.addInitScript(plantScript(ids, new URL(base).host));
for (const name of ['Got it', 'Skip']) {
  await page.addLocatorHandler(page.getByRole('button', { name, exact: true }).filter({ visible: true }).first(), (l) => l.click().catch(() => {}), { noWaitAfter: true });
}
const step = async (what, fn) => {
  try {
    await fn();
  } catch (e) {
    console.log(`  ${what}: ${e.message.split('\n')[0]}`);
  }
};
await step('translator', async () => {
  await page.goto(`${base}/?view=translator&study=el&word=${encodeURIComponent('νερό')}`);
  await page.locator('#saveToLearnBtn').waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1500);
});
await step('decks', async () => {
  await page.locator('[data-page="library"]').click();
  await page.locator('.library-card-count').first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1500);
});
await step('collection', async () => {
  await page.locator('[data-page="dictionary"]').click();
  await page.locator('#dictionarySearchInput').fill('abc', { timeout: 8000 });
  await page.locator('#dictionaryExport').click({ timeout: 8000 });
});
await page.screenshot({ path: process.env.SHOT ?? 'plants.png' }).catch(() => {});
await browser.close();
for (const id of ids) console.log(`${fired.has(id) ? 'ok  ' : 'НЕТ '} ${id}`);
process.exitCode = ids.every((id) => fired.has(id)) ? 0 : 1;
