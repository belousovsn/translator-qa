// What a replay ran on besides the app (#747). On 21.12.2026 fonts-noto-core
// was installed on the runner, texts became narrower and #947 went green with
// no fix. So a scenario keeps the fonts and the browser version it was proved
// with, and a green replay on others is not called a fix.

import { execFileSync } from 'node:child_process';

let fonts;
/** Installed fonts as "family|style|version", or null where fontconfig is missing (Windows). */
export function readFonts() {
  if (fonts !== undefined) return fonts;
  try {
    const out = execFileSync('fc-list', ['--format', '%{family[0]}|%{style[0]}|%{fontversion}\\n'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 });
    fonts = [...new Set(out.split('\n').map((l) => l.trim()).filter(Boolean))].sort();
    if (!fonts.length) fonts = null;
  } catch {
    fonts = null;
  }
  return fonts;
}

const families = (list) => {
  const out = new Map();
  for (const f of list) {
    const [family, ...rest] = f.split('|');
    out.set(family, `${out.get(family) ?? ''}${rest.join('|')};`);
  }
  return out;
};
const names = (list) => `${list.slice(0, 5).join(', ')}${list.length > 5 ? ` и ещё ${list.length - 5}` : ''}`;

/**
 * What differs between two environments, in words, or null when nothing does.
 * A part that was not recorded on either side is not compared.
 */
export function environmentChange(before, now) {
  if (!before || !now) return null;
  const out = [];
  if (before.browser && now.browser && before.browser !== now.browser) out.push(`браузер ${before.browser} → ${now.browser}`);
  if (before.fonts && now.fonts) {
    const a = families(before.fonts);
    const b = families(now.fonts);
    const added = [...b.keys()].filter((f) => !a.has(f));
    const removed = [...a.keys()].filter((f) => !b.has(f));
    const updated = [...b.keys()].filter((f) => a.has(f) && a.get(f) !== b.get(f));
    if (added.length) out.push(`добавлены шрифты ${names(added)}`);
    if (removed.length) out.push(`удалены шрифты ${names(removed)}`);
    if (updated.length) out.push(`обновлены шрифты ${names(updated)}`);
  }
  return out.length ? out.join('; ') : null;
}
