import assert from 'node:assert/strict';
import { environmentChange, readFonts } from '../lib/environment.mjs';

const env = (browser, ...fonts) => ({ browser, fonts });
const sans = 'DejaVu Sans|Book|151257';
assert.equal(environmentChange(env('chromium 140', sans), env('chromium 140', sans)), null);
// 21.12.2026: fonts-noto-core on droplet-b.
assert.equal(environmentChange(env('chromium 140', sans), env('chromium 140', sans, 'Noto Sans|Bold|1', 'Noto Sans|Regular|1', 'Noto Serif|Regular|1')), 'добавлены шрифты Noto Sans, Noto Serif');
assert.equal(environmentChange(env('chromium 140', sans, 'Arimo|Regular|1'), env('chromium 141', 'DejaVu Sans|Book|2')), 'браузер chromium 140 → chromium 141; удалены шрифты Arimo; обновлены шрифты DejaVu Sans');
assert.match(environmentChange(env('b'), env('b', ...'1234567'.split(''))), /1, 2, 3, 4, 5 и ещё 2$/);
// What was not recorded cannot differ.
assert.equal(environmentChange(null, env('chromium 140', sans)), null);
assert.equal(environmentChange({ browser: 'chromium 140', fonts: null }, env('chromium 140', sans)), null);
const here = readFonts();
assert.ok(here === null || (here.length && here.every((f) => f.split('|').length >= 3)), JSON.stringify(here?.slice(0, 3)));
console.log('environment ok');
