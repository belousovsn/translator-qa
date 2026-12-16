// Games in a persona run (#747). Games are always the real ones: the persona
// plays them in the app and leaves them in the planned ways.
//
// A mock stand-in used to replace every game in 60% of runs. It was dropped:
// most games bring their own content and never take cards in translator:init,
// so the mock reported "0 cards" and "no result screen" for them as findings,
// while the real games test the same seams around them and the games as well.
//
// What the persona cannot do with a click is drawing: Ink Garden wants the
// strokes of a character. The runner writes draw-strokes.js into the run
// folder; the persona calls browser_run_code_unsafe with
// {"filename": "draw-strokes.js"} and the code traces every stroke of the
// character on the board in order, with the mouse, as a learner would.

import { writeFileSync } from 'node:fs';
import path from 'node:path';

/** Code for browser_run_code_unsafe: write the character on the visible Ink Garden board. */
export const DRAW_STROKES_CODE = `async (page) => {
  const SELECTOR = 'svg.board';
  for (const frame of page.frames()) {
    const boards = frame.locator(SELECTOR);
    const count = await boards.count().catch(() => 0);
    let board = null;
    for (let i = count - 1; i >= 0; i -= 1) {
      if (await boards.nth(i).isVisible().catch(() => false)) { board = boards.nth(i); break; }
    }
    if (!board) continue;
    // Stroke points in the frame's viewport, along each guide path from its start.
    const strokes = await board.evaluate((svg) => {
      const m = svg.getScreenCTM();
      return [...svg.querySelectorAll('.board__guide path')].map((p) => {
        const len = p.getTotalLength();
        const steps = Math.max(8, Math.ceil(len / 3));
        const points = [];
        for (let i = 0; i <= steps; i += 1) {
          const q = p.getPointAtLength((len * i) / steps);
          points.push([m.a * q.x + m.c * q.y + m.e, m.b * q.x + m.d * q.y + m.f]);
        }
        return points;
      });
    });
    if (!strokes.length) return 'доска есть, но черт на ней нет';
    let dx = 0;
    let dy = 0;
    if (frame !== page.mainFrame()) {
      const el = await frame.frameElement();
      const box = await el.boundingBox();
      const inset = await el.evaluate((f) => [f.clientLeft, f.clientTop]);
      dx = box.x + inset[0];
      dy = box.y + inset[1];
    }
    for (const points of strokes) {
      const [x0, y0] = points[0];
      await page.mouse.move(x0 + dx, y0 + dy);
      await page.mouse.down();
      for (const [x, y] of points.slice(1)) await page.mouse.move(x + dx, y + dy);
      await page.mouse.up();
      await page.waitForTimeout(400);
    }
    return 'написано черт: ' + strokes.length;
  }
  return 'доски для письма не видно: открой шаг, где игра ждёт, что ты напишешь знак';
}`;

export function writeGameFiles(runDir) {
  writeFileSync(path.join(runDir, 'draw-strokes.js'), DRAW_STROKES_CODE);
}

export const GAME_EXITS = {
  complete: 'доиграть до конца: пройти раунд или урок до экрана итога',
  early: 'выйти раньше: закрыть игру посреди раунда её кнопкой выхода или кнопкой приложения',
  reload: 'выйти обновлением страницы посреди игры: browser_navigate на текущий адрес приложения, пока игра открыта',
};

/** The games section of the persona prompt. */
export function describeGames(games) {
  const exits = games.exits.map((k, i) => `${i + 1}. ${GAME_EXITS[k]} (код "game-${k}")`).join('\n');
  return `# Игры

Игры настоящие. Играй в них так, как играл бы этот человек: читай задание, отвечай, ошибайся.

Запусти игры столько раз, сколько нужно, чтобы выйти из них такими способами, по порядку:
${exits}

Отметь шаг каждого выхода в отчёте полем "event" с его кодом. После каждого выхода проверь, что приложение в понятном состоянии и что можно запустить игру снова.

Не каждая игра играет твоими карточками. Уроки и игры со своим набором слов (Phrase Builder, Count Up, Ink Garden, Signveil и другие) приносят свои слова, это не находка.

В Ink Garden знак пишут чертами. Когда игра ждёт, что ты обведёшь или напишешь знак, вызови browser_run_code_unsafe с {"filename": "draw-strokes.js"}: код проведёт мышью все черты знака на видимой доске по порядку и в нужном направлении. Чтобы посмотреть, как игра встречает ошибку, нарисуй одну черту сам через browser_run_code_unsafe и page.mouse не там, где она должна быть.

Если в игре другое управление, которое кликом не сделать (перетащить, прицелиться), делай его через browser_run_code_unsafe и page.mouse. Если раунд не дался из-за того, что ты не справился с управлением, это не находка: запиши это в шагах, а «доиграть» сделай в другой игре.`;
}
