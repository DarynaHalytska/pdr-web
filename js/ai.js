// AI explanation pipeline ported from PDRTests (AiPromptBuilder, AiExplanationService, Gemini/OpenAI clients):
// cache by (question, selected option) → user's key → provider with a 30 s deadline → clause check → cache of
// verified answers only. Any failure ends in the official clause text (fallback). Requests go straight from the
// browser to the provider of the user's key; the key never leaves this device otherwise.
import { clauseRefs, imageUrl, topicById } from './data.js';
import * as store from './store.js';

export const LETTERS = 'АБВГДЕЖ';

export const AI_TIMEOUT_MS = 30000;
const MAX_RULES = 8;
const MAX_CLAUSE_TEXT = 4000;

export const MODELS = [
  ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite (рекомендовано)'],
  ['gemini-2.5-flash', 'Gemini 2.5 Flash'],
  ['gemini-2.5-flash-lite', 'Gemini 2.5 Flash-Lite (швидка)'],
  ['gemini-flash-latest', 'Gemini Flash Latest'],
  ['gemini-3.5-flash', 'Gemini 3.5 Flash'],
  ['gemma-3-27b-it', 'Gemma 3 27B (високий ліміт)'],
  ['gpt-4o-mini', 'OpenAI GPT-4o mini (для ключа sk-…)'],
];

const NO_CLAUSE_NOTICE =
  'Офіційного пункту ПДР для цього питання немає: воно стосується суміжної теми поза текстом Правил. ' +
  'Не посилайся на номери пунктів ПДР і не вигадуй норм; якщо не впевнений, так і скажи.';

export function provider(key) {
  return key.trim().startsWith('sk-') ? 'openai' : 'gemini';
}

export function hasKey() {
  return !!store.get().ai.key.trim();
}

/** Definitions carry synthetic numbers («1.94.трамвайна колія»); officially they are all clause 1.10. */
const citedNumber = r => (/^1\.\d+\.\p{L}/u.test(r.n) ? '1.10' : r.n);
const citedNumbers = rules => [...new Set(rules.map(citedNumber))].join(', ');
const citesRule = (text, rules) => rules.some(r => text.toLowerCase().includes(citedNumber(r).toLowerCase()));

function truncate(text) {
  const t = (text || '').trim();
  return t.length <= MAX_CLAUSE_TEXT ? t : `${t.slice(0, MAX_CLAUSE_TEXT)}…`;
}

function rulesOf(q) {
  const seen = new Set();
  return clauseRefs(q).filter(r => {
    if (!/\d/.test(r.n) || seen.has(r.n.toLowerCase())) return false;
    seen.add(r.n.toLowerCase());
    return true;
  }).slice(0, MAX_RULES);
}

// Bump when the explanation prompt changes: explanations cached from older prompts are then asked for again.
const PROMPT_VERSION = 2;

const STYLE = 'Пиши як терплячий інструктор автошколи до учня-початківця: просто, на «ви», короткими реченнями, без канцеляриту. ' +
  'Складний термін одразу поясни звичайними словами.';

function explainRules(answered, hasImage) {
  const image = hasImage
    ? ' Прив\'яжи пояснення до зображення: які знаки, розмітка, сигнали чи положення машин тут вирішальні. ' +
      'Описуй лише те, що чітко видно; якщо деталь нерозбірлива, не вигадуй її.'
    : '';
  const first = answered
    ? '**Де помилка.** Назви конкретну деталь обраного варіанта (умову, число, слово чи учасника руху), яка суперечить нормі, ' +
      'і поясни, з чим її легко сплутати або в якій ситуації цей варіант був би доречний, якщо це випливає з норм.\n'
    : '';
  return `${STYLE}${image}\n` +
    `Побудуй відповідь ${answered ? 'з трьох коротких абзаців' : 'з двох коротких абзаців'}, кожен починай із заголовка жирним:\n` +
    first +
    `**${answered ? 'Чому правильно інакше' : 'Чому саме ця відповідь'}.** ` +
    'Проведи міркування крок за кроком: що відбувається в умові → що вимагає норма (своїми словами, ' +
    'з посиланням «пункт N») → який висновок для цієї ситуації. Якщо логіка правила очевидна (безпека, видимість, гальмівний шлях), поясни і її.\n' +
    '**Як запам\'ятати.** Одне речення: просте правило або ознака, за якою таке питання легко впізнати на іспиті.\n' +
    'Заборонено: пояснювати по колу («правильно, бо так сказано в правилах», «неправильно, бо не відповідає ПДР»), просто переписувати ' +
    'варіанти чи текст пункту, починати зі вступу або похвали. Кожне твердження має відповідати на питання «чому?».\n' +
    'Правильну відповідь визначено офіційно: не став її під сумнів. Якщо надані норми не пояснюють якоїсь частини, чесно скажи про це. ' +
    'Варіанти називай літерами (А, Б, В…) і нагадуй їхню суть кількома словами. ' +
    'Обсяг: 80–150 слів. Крім жирних заголовків, іншого форматування не використовуй.';
}

function systemInstruction(rules, { chat = false, answered = true, hasImage = false } = {}) {
  const allowed = citedNumbers(rules);
  const grounding = rules.length === 0
    ? NO_CLAUSE_NOTICE
    : 'Спирайся лише на надані офіційні норми ПДР і зображення питання (якщо воно додане); не вигадуй правил. ' +
      `Дозволені номери пунктів ПДР для посилань: ${allowed}. Не згадуй інших номерів пунктів.`;
  const role = 'Ти AI-помічник для підготовки до теоретичного іспиту з ПДР України. Відповідай українською';
  return chat
    ? `${role} на запитання користувача про тестове питання. ${grounding} ${STYLE} Відповідай саме на поставлене запитання й пояснюй причину, ` +
      'а не лише висновок (2–6 речень). Якщо користувач не зрозумів, не повторюй попереднє пояснення тими самими словами: ' +
      'поясни простіше або на прикладі з дороги.'
    : `${role}. ${grounding}\n${explainRules(answered, hasImage)}`;
}

function context(q, selected, rules, hasImage) {
  const lines = [];
  const topic = topicById.get(q.t);
  if (topic) lines.push(`Тема ${topic.code}: ${topic.title}`);
  lines.push(`Питання: ${q.q}`);
  if (hasImage) lines.push('До питання додано зображення (дорожня ситуація).');
  lines.push('Варіанти відповіді:');
  q.o.forEach((text, i) => {
    let line = `${LETTERS[i]}. ${text}`;
    if (i === q.a) line += ' — правильна відповідь';
    if (i === selected) line += i === q.a ? ' — обрана користувачем' : ' — обрана користувачем (неправильна)';
    lines.push(line);
  });
  lines.push('');
  if (rules.length === 0) {
    lines.push(NO_CLAUSE_NOTICE);
    return lines.join('\n');
  }
  lines.push('Офіційні норми ПДР:');
  for (const r of rules) {
    lines.push(`Пункт ${citedNumber(r)}${r.term ? ` (визначення терміна «${r.term}»)` : ''}:`);
    lines.push(truncate(r.x));
    if (r.fragment) lines.push(`Ключовий фрагмент: ${truncate(r.fragment)}`);
    lines.push('');
  }
  lines.push(`Дозволені номери пунктів для посилань: ${citedNumbers(rules)}`);
  return lines.join('\n').trim();
}

/** Official text of the question's clauses, shown without AI and as the fallback (S3-06, S4-05). */
export function clauseInfo(q) {
  const rules = rulesOf(q);
  if (rules.length === 0) return null;
  // Definitions in pdr-guide.json carry synthetic numbers like «1.94.трамвайна колія»; officially they are clause 1.10.
  const label = n => {
    const def = /^(\d+(?:\.\d+)*)\.(\p{L}.*)$/u.exec(n);
    if (def) return `пункт ${n.startsWith('1.') ? '1.10' : def[1]} («${def[2]}»)`;
    return /^\d/.test(n) ? `пункт ${n}` : n;
  };
  return {
    number: rules.map(r => r.n).join(', '),
    label: rules.map(r => label(r.n)).join(', '),
    short: label(rules[0].n).replace(/ \(«.*»\)$/, '') + (rules.length > 1 ? ` +${rules.length - 1}` : ''),
    items: rules.map(r => ({ label: label(r.n), section: r.s, term: r.term, text: r.x, img: r.img })),
    text: rules.map(r => `${label(r.n).replace(/^п/, 'П')}${r.term ? ` (${r.term})` : ''}:\n${r.x}`).join('\n\n'),
  };
}

const CLAUSE_REF = /(?:пункт[а-яіїєґ']*|п\.|пп\.)\s*(\d{1,2}\.\d{1,2}(?:\.\d{1,2})?)(?!\d)/giu;
const BARE_NUMBER = /(?<!\d)\d{1,2}\.\d{1,2}(?:\.\d{1,2})?(?!\d)/g;

/** T-06: an answer that cites a clause not linked to the question is rejected. */
export function hasMismatchedClause(text, rules) {
  const allowed = new Set(rules.map(r => r.n.toLowerCase()));
  for (const r of rules) {
    for (const m of r.n.matchAll(BARE_NUMBER)) allowed.add(m[0]);
    if (r.n.startsWith('1.') && /\p{L}/u.test(r.n)) allowed.add('1.10');
  }
  for (const m of text.matchAll(CLAUSE_REF)) {
    if (!allowed.has(m[1].toLowerCase())) return true;
  }
  return false;
}

async function loadImage(q) {
  if (!q.i?.length) return null;
  try {
    const res = await fetch(imageUrl(q.i[0]));
    if (!res.ok) return null;
    const blob = await res.blob();
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    return { mime: blob.type || (q.i[0].endsWith('.png') ? 'image/png' : 'image/jpeg'), data };
  } catch {
    return null;
  }
}

class AiError extends Error {
  constructor(kind, status) {
    super(kind);
    this.kind = kind;
    this.status = status;
  }
}

function classify(status, body) {
  if (status === 400 && /API_KEY_INVALID|API key not valid/i.test(body)) return new AiError('invalid_key', status);
  if (status === 401 || status === 403) return new AiError('invalid_key', status);
  if (status === 429) return new AiError('quota', status);
  if (status === 404) return new AiError('model', status);
  return new AiError('unavailable', status);
}

async function callGemini({ key, model, system, turns, image, signal }) {
  const isGemma = model.startsWith('gemma-');
  const contents = turns.map((t, i) => {
    const parts = [{ text: i === 0 && isGemma ? `${system}\n\n${t.text}` : t.text }];
    if (i === 0 && image) parts.push({ inlineData: { mimeType: image.mime, data: image.data } });
    return { role: t.user ? 'user' : 'model', parts };
  });
  const thinking = model.startsWith('gemini-2.5-flash')
    ? { thinkingBudget: 1024 }
    : model.startsWith('gemini-3') ? { thinkingLevel: 'low' } : null;
  const payload = withThinking => {
    const generationConfig = { temperature: 0.2 };
    if (withThinking && thinking && !isGemma) generationConfig.thinkingConfig = thinking;
    return isGemma
      ? { contents, generationConfig }
      : { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig };
  };
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const send = body => fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body),
    signal,
  });
  let res = await send(payload(true));
  if (res.status === 400 && thinking) res = await send(payload(false));
  if (!res.ok) throw classify(res.status, await res.text());
  const json = await res.json();
  const parts = json?.candidates?.[0]?.content?.parts || [];
  return parts.filter(p => !p.thought && typeof p.text === 'string').map(p => p.text.trim()).filter(Boolean).join('\n');
}

async function callOpenAi({ key, system, turns, image, signal }) {
  const messages = [{ role: 'system', content: system }];
  turns.forEach((t, i) => {
    if (i === 0 && image) {
      messages.push({
        role: 'user',
        content: [
          { type: 'text', text: t.text },
          { type: 'image_url', image_url: { url: `data:${image.mime};base64,${image.data}` } },
        ],
      });
    } else {
      messages.push({ role: t.user ? 'user' : 'assistant', content: t.text });
    }
  });
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: 'gpt-4o-mini', temperature: 0.2, messages }),
    signal,
  });
  if (!res.ok) throw classify(res.status, await res.text());
  const json = await res.json();
  return (json?.choices?.[0]?.message?.content || '').trim();
}

async function callProvider(system, turns, image) {
  const { key, model } = store.get().ai;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
  try {
    const args = { key: key.trim(), model, system, turns, image, signal: controller.signal };
    return provider(key) === 'openai' ? await callOpenAi(args) : await callGemini(args);
  } catch (e) {
    if (e instanceof AiError) throw e;
    if (e.name === 'AbortError') throw new AiError('timeout');
    throw new AiError(navigator.onLine === false ? 'offline' : 'network');
  } finally {
    clearTimeout(timer);
  }
}

export const FAILURE_TEXT = {
  no_key: 'Додайте свій API-ключ Gemini або OpenAI в «Налаштуваннях», щоб отримувати пояснення від AI.',
  invalid_key: 'Ключ AI не прийнято. Перевірте його в «Налаштуваннях».',
  quota: 'Ліміт запитів до AI вичерпано. Спробуйте пізніше або оберіть іншу модель у «Налаштуваннях».',
  model: 'Обрана модель AI недоступна. Оберіть іншу в «Налаштуваннях».',
  timeout: 'AI не відповів за 30 секунд.',
  offline: 'Немає підключення до інтернету.',
  network: 'Не вдалося з\'єднатися з AI.',
  unavailable: 'Сервіс AI зараз не відповідає.',
  mismatch: 'Відповідь AI послалася на пункт ПДР, не пов\'язаний із питанням, тому її не показано.',
  empty: 'AI повернув порожню відповідь.',
  no_clause: 'Для цього питання немає пункту ПДР, тож AI-пояснення не формується.',
};

/** A saved explanation made with the current prompt, or null. */
export function cachedExplanation(q, selected) {
  const hit = store.cachedAi(q.id, selected);
  return hit?.v === PROMPT_VERSION ? hit : null;
}

/** Asks the provider; an answer that cites an unrelated clause gets one chance to be corrected (T-06). */
async function askGrounded(system, turns, image, rules) {
  const text = await callProvider(system, turns, image);
  if (!text || !hasMismatchedClause(text, rules)) return { text };
  const fix = rules.length
    ? `Ти послався на пункт, якого немає серед дозволених (${citedNumbers(rules)}).`
    : 'Ти послався на номер пункту ПДР, хоча для цього питання пункту немає.';
  const second = await callProvider(system, [...turns, { user: false, text },
    { user: true, text: `${fix} Напиши відповідь ще раз у тому самому форматі без сторонніх номерів пунктів і не згадуй про це виправлення.` }], image);
  return second && hasMismatchedClause(second, rules) ? { text: null, mismatch: true } : { text: second };
}

/**
 * Explains a wrong answer (S4-01). Returns { text, clause, fallback, reason }.
 * text is the verified AI answer or null; clause is the official text to show when there is no AI answer.
 */
export async function explainMistake(q, selected, { force = false } = {}) {
  const rules = rulesOf(q);
  const clause = clauseInfo(q);
  if (rules.length === 0) return { text: null, clause, fallback: true, reason: 'no_clause' };
  if (!force) {
    const hit = cachedExplanation(q, selected);
    if (hit) return { text: hit.text, clause, fallback: false };
  }
  if (!hasKey()) return { text: null, clause, fallback: true, reason: 'no_key' };
  try {
    const image = await loadImage(q);
    const system = systemInstruction(rules, { answered: selected >= 0, hasImage: !!image });
    const res = await askGrounded(system, [{ user: true, text: context(q, selected, rules, !!image) }], image, rules);
    let text = res.text;
    if (!text) return { text: null, clause, fallback: true, reason: res.mismatch ? 'mismatch' : 'empty' };
    if (!citesRule(text, rules)) text += `\n\nПункт(и) ПДР: ${citedNumbers(rules)}.`;
    store.cacheAi(q.id, selected, { text, v: PROMPT_VERSION });
    return { text, clause, fallback: false };
  } catch (e) {
    return { text: null, clause, fallback: true, reason: e.kind || 'unavailable' };
  }
}

/**
 * Follow-up question about a test question (S4-03). history: [{ user, text }] of earlier turns; explanation is the
 * answer already on the screen, so that «поясни простіше» has something to refer to.
 */
export async function askAboutQuestion(q, selected, question, history = [], explanation = '') {
  const rules = rulesOf(q);
  const clause = clauseInfo(q);
  if (!hasKey()) return { text: null, clause, fallback: true, reason: 'no_key' };
  try {
    const image = await loadImage(q);
    const shown = explanation ? `\n\nПояснення, яке користувач уже прочитав:\n${explanation}` : '';
    const ctx = context(q, selected ?? -1, rules, !!image) + shown;
    const turns = history.length
      ? [{ user: true, text: `${ctx}\n\nЗапитання користувача: ${history[0].text}` }, ...history.slice(1), { user: true, text: question }]
      : [{ user: true, text: `${ctx}\n\nЗапитання користувача: ${question}` }];
    const res = await askGrounded(systemInstruction(rules, { chat: true }), turns, image, rules);
    let text = res.text;
    if (!text) return { text: null, clause, fallback: true, reason: res.mismatch ? 'mismatch' : 'empty' };
    if (rules.length && !citesRule(text, rules)) text += `\n\nПункт(и) ПДР: ${citedNumbers(rules)}.`;
    return { text, clause, fallback: false };
  } catch (e) {
    return { text: null, clause, fallback: true, reason: e.kind || 'unavailable' };
  }
}

/** A tiny request to check that the key and model work. */
export async function testKey() {
  try {
    const text = await callProvider('Відповідай одним словом.', [{ user: true, text: 'Скажи «готово».' }], null);
    return text ? { ok: true } : { ok: false, reason: 'empty' };
  } catch (e) {
    return { ok: false, reason: e.kind || 'unavailable' };
  }
}
