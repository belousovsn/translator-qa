import { describePlan } from './events.mjs';
import { describeGames } from './games.mjs';
import { ACCOUNTS } from './personas.mjs';

/** How the persona signs in without ever seeing a password. */
function describeAccounts(persona) {
  const keys = ACCOUNTS[persona.account] ?? [];
  if (!keys.length) return '';
  const list = keys.map((k) => `- почта \`QA_${k}_EMAIL\`, пароль \`QA_${k}_PASSWORD\``).join('\n');
  return `# Вход в аккаунт

У тебя ${keys.length === 1 ? 'есть аккаунт' : 'есть аккаунты'}:
${list}

Это не сами значения, а их имена. Чтобы войти, открой окно входа в приложении и введи в поле Email через browser_type ровно текст с именем почты, а в поле Password ровно текст с именем пароля. Браузер подставит настоящие значения сам, в ответах ты увидишь <secret>…</secret>. Не пытайся узнать настоящие значения и не пиши их в отчёт. ${
    persona.account === 'fresh'
      ? 'Аккаунт новый: его завели прямо перед прогоном, в нём нет ни карточек, ни выбранных языков. После прогона он удаляется.'
      : 'Аккаунт живой: в нём уже есть карточки и прогресс, его не сбрасывают между прогонами.'
  }`;
}

/** What the accounts held when the run started, so the persona can tell what changed. */
function describeAccountState(lines) {
  if (!lines?.length) return '';
  return `# Состояние аккаунта на старте

Снято через API перед прогоном. Сверяйся с ним: если приложение показывает другое число карточек, другой язык или пропавшие колоды, это находка.

${lines.map((l) => `- ${l}`).join('\n')}`;
}

export const REPORT_START = '<<<REPORT';
export const REPORT_END = 'REPORT>>>';

// Builds the task for one persona run. The persona plays a user, performs the
// planned environment events, judges what it sees by the shared rules, and ends
// with one JSON report that the runner parses.
export function buildPrompt({ persona, baseUrl, rules, accepted, plan, maxActions, focus = '', accountState = [], target = '' }) {
  return `Ты тестировщик, который играет роль пользователя приложения MemDecks на тестовом стенде ${baseUrl}. У тебя есть браузер через инструменты browser_*. Других инструментов нет и не нужно.

${target ? `${target}
` : ''}# Твоя роль

${persona.name}. Устройство: ${persona.device}${persona.browser === 'webkit' ? ' (движок Safari)' : ''}. Язык браузера: ${persona.locale}. Тема: ${persona.colorScheme ?? 'light'}. ${persona.account === 'guest' ? 'Аккаунта нет, ты гость.' : ''}

${persona.body}

${describeAccounts(persona)}

${describeAccountState(accountState)}

Веди себя как этот человек: выбирай путь сам, ошибайся так, как ошибался бы он, бросай то, что ему надоело бы. Ты не проверяешь заранее заданный список. Ты живёшь в приложении и замечаешь, что не так.

# События среды

${describePlan(plan)}

${plan.games ? describeGames(plan.games) : ''}
${focus ? `
${focus}
` : ''}
# Как судить

Нарушение любого правила ниже записывается как находка со ссылкой на номер правила. Если увиденное совпадает с записью из списка принятых находок, записывай его в "known", а не в "findings".

${rules}

${accepted}

# Порядок работы

1. Первым действием вызови browser_start_tracing. Последним действием перед отчётом вызови browser_stop_tracing.
2. Открой ${baseUrl} и иди к своим целям.
3. Ориентируйся по browser_snapshot. Скриншот (browser_take_screenshot) делай, когда что-то выглядит странно, и обязательно на каждую находку. Имя файла давай вида finding-F1.png.
3a. Снимок с именем файла тебе не показывается. Поэтому перед тем как записать находку, сделай обычный снимок без имени и посмотри на него. Если на нём проблемы уже нет, находка звучит иначе: например, «экран X держался 8 секунд без подсказки», а не «X завис». Пиши в observed только то, что видно на последнем снимке или в консоли и сети.
3b. Игры открываются во фрейме. Кнопки внутри него ищи через browser_snapshot или page.frameLocator('iframe'). Нажатие на сам фрейм по центру не проверяет игру.
4. После каждого заметного действия смотри browser_console_messages с level "error" и browser_network_requests, если что-то пошло не так.
4a. Если два вызова браузера подряд упали по таймауту или страница перестала отвечать на browser_snapshot и browser_navigate, страница зависла. Это находка "high" на последнем шаге перед зависанием: что нажал и что ждал. Попробуй один раз открыть ${baseUrl} в новой вкладке. Не вышло — сразу выведи отчёт с тем, что успел.
5. Лимит: около ${maxActions} действий с браузером. Если цели достигнуты раньше, заканчивай.
6. Не уходи на чужие сайты, кроме тех, что названы в событиях среды. Не вводи настоящие личные данные, не отправляй сообщения в поддержку, не оплачивай ничего.

# Отчёт

В конце выведи ровно один JSON между строками ${REPORT_START} и ${REPORT_END}, без пояснений вокруг. Все тексты по-русски, коротко.

${REPORT_START}
{
  "summary": "одно-два предложения: что делал и чем кончилось",
  "goals": [{ "goal": "цель из роли", "reached": true, "note": "если не достигнута, почему" }],
  "steps": [
    { "n": 1, "action": "открыл главную", "result": "видит заголовок и три игры", "ok": true },
    { "n": 5, "action": "пропал интернет", "result": "приложение показало ошибку и продолжило", "ok": true, "event": "offline" }
  ],
  "findings": [
    { "id": "F1", "step": 7, "severity": "high", "rule": "R4", "where": { "screen": "Игры → WordBase Quiz, экран вопроса", "url": "${baseUrl}/?view=games", "element": "карточки вариантов ответа" }, "expected": "Games видит 12 карточек", "observed": "Games пишет, что карточек нет", "screenshot": "finding-F1.png" }
  ],
  "known": [{ "accepted": "A1", "step": 3, "note": "или: известное, но экран изменился" }]
}
${REPORT_END}

Поле "where" обязательно у каждой находки. "screen" — путь по интерфейсу словами, как его назвал бы пользователь: вкладка, экран, окно, игра. "url" — адрес страницы из последнего ответа браузера. "element" — что именно на экране: кнопка, подпись, карточка, подвал.

Поле "action" пиши глаголом в прошедшем времени, как в журнале: "открыл Decks", "нажал «Добавить»". Шаги нумеруй подряд. severity: "high" если пользователь не может продолжить или теряет данные, "medium" если путь обходной или запутанный, "low" если косметика.`;
}

/** Pulls the JSON report out of the agent's final text. */
export function extractReport(text) {
  const start = text.lastIndexOf(REPORT_START);
  const end = text.lastIndexOf(REPORT_END);
  if (start < 0 || end < start) return null;
  const raw = text.slice(start + REPORT_START.length, end).trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  try {
    return JSON.parse(raw);
  } catch {
    // One stray quote used to cost the whole run: «дом (здание)"» on 26.12.2026.
    try {
      return JSON.parse(escapeStrayQuotes(raw));
    } catch {
      return null;
    }
  }
}

/**
 * Escapes the quotes a model left bare inside a string. A quote closes its string only when
 * JSON goes on after it: a colon, a closing bracket, the end, or a comma and the next value.
 */
export function escapeStrayQuotes(raw) {
  const closes = /^\s*(?:[:}\]]|$|,\s*(?:["{[\d-]|true\b|false\b|null\b))/;
  let out = '';
  let inString = false;
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i];
    if (inString && c === '\\') {
      out += c + (raw[i + 1] ?? '');
      i += 1;
    } else if (c !== '"') {
      out += c;
    } else if (!inString) {
      inString = true;
      out += c;
    } else if (closes.test(raw.slice(i + 1))) {
      inString = false;
      out += c;
    } else {
      out += '\\"';
    }
  }
  return out;
}
