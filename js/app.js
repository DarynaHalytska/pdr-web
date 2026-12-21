import * as store from './store.js';
import * as ai from './ai.js';
import {
  loadBase, base, byId, topicById, categoryTopics, buildTicket, shuffle, imageUrl,
  CATEGORIES, EXAM_QUESTIONS, EXAM_SECONDS, MAX_MISTAKES, BLOCK_SIZE,
} from './data.js';

const view = document.getElementById('view');
const sheet = document.getElementById('sheet');
const SESSION_KEY = 'pdrtests:session';

// ---------- helpers ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);
const mmss = sec => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
const plural = (n, one, few, many) => {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
};

function toast(text, ms = 2600) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

function applyTheme() {
  const t = store.get().theme;
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);

function openSheet(html, { viewer = false } = {}) {
  sheet.className = viewer ? 'sheet viewer' : 'sheet';
  sheet.innerHTML = viewer ? html : `<div class="panel" role="dialog" aria-modal="true">${html}</div>`;
  sheet.hidden = false;
}
function closeSheet() {
  sheet.hidden = true;
  sheet.innerHTML = '';
}
sheet.addEventListener('click', e => {
  if (e.target === sheet || e.target.closest('[data-close]')) closeSheet();
});

function confirmSheet(text, okLabel, onOk, { danger = false } = {}) {
  openSheet(`<div class="stack">
    <p style="font-weight:600">${esc(text)}</p>
    <button class="btn block ${danger ? 'danger' : 'primary'}" id="confirm-ok">${esc(okLabel)}</button>
    <button class="btn block" data-close>Скасувати</button></div>`);
  document.getElementById('confirm-ok').onclick = () => { closeSheet(); onOk(); };
}

function topicStats(topicId) {
  const qs = base.byTopic.get(topicId) || [];
  const p = store.get().progress;
  let answered = 0, correct = 0;
  for (const q of qs) {
    const pr = p[q.id];
    if (pr) { answered++; if (pr.ok) correct++; }
  }
  return { total: qs.length, answered, correct, percent: pct(correct, qs.length) };
}

function mistakeIds() {
  const p = store.get().progress;
  const topics = new Set(categoryTopics(store.get().category).map(t => t.id));
  return Object.keys(p)
    .filter(id => p[id].ok === false && byId.has(id) && topics.has(byId.get(id).t))
    .sort((a, b) => p[b].t - p[a].t);
}

function setTabs(active) {
  document.body.classList.toggle('no-tabs', !active);
  document.querySelectorAll('#tabs a').forEach(a => a.classList.toggle('active', a.dataset.tab === active));
}

// ---------- session (training / exam in progress) ----------
let session = null;
let timerHandle = null;

function saveSession() {
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch { /* ignore */ }
}
function loadSession() {
  try { session = JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { session = null; }
  if (session && !session.ids?.every(id => byId.has(id))) session = null;
}
function clearSession() {
  session = null;
  localStorage.removeItem(SESSION_KEY);
}

function startSession(mode, ids, extra = {}) {
  session = { mode, ids, answers: {}, cur: 0, startedAt: Date.now(), ...extra };
  if (mode === 'exam') session.expiresAt = Date.now() + EXAM_SECONDS * 1000;
  saveSession();
  location.hash = '#/quiz';
}

function startTopic(topicId, { repeat = false } = {}) {
  const p = store.get().progress;
  const qs = base.byTopic.get(topicId) || [];
  let ids = qs.filter(q => !p[q.id]?.ok).map(q => q.id).slice(0, BLOCK_SIZE);
  if (repeat || ids.length === 0) ids = shuffle(qs.map(q => q.id)).slice(0, BLOCK_SIZE);
  startSession('train', ids, { topicId });
}

function startMistakes() {
  const ids = shuffle(mistakeIds()).slice(0, BLOCK_SIZE);
  if (!ids.length) return toast('У вас немає невиправлених помилок');
  startSession('mistakes', ids);
}

function startExam() {
  const ids = buildTicket(store.get().category);
  if (ids.length < EXAM_QUESTIONS) return toast('Недостатньо питань для білета цієї категорії.');
  startSession('exam', ids, { category: store.get().category });
}

// ---------- views ----------
const routes = [
  [/^#?\/?$/, renderHome],
  [/^#\/topics$/, renderTopics],
  [/^#\/mistakes$/, renderMistakes],
  [/^#\/history$/, renderHistory],
  [/^#\/settings$/, renderSettings],
  [/^#\/quiz$/, renderQuiz],
  [/^#\/result$/, renderResult],
  [/^#\/exam-result\/(\d+)$/, m => renderExamResult(Number(m[1]))],
  [/^#\/q\/([^/?]+)(?:\?s=(-?\d+))?$/, m => renderReview(decodeURIComponent(m[1]), m[2] === undefined ? null : Number(m[2]))],
];

function route() {
  clearInterval(timerHandle);
  closeSheet();
  const hash = location.hash || '#/';
  for (const [re, fn] of routes) {
    const m = hash.match(re);
    if (m) {
      fn(m);
      view.focus({ preventScroll: true });
      return;
    }
  }
  location.hash = '#/';
}

function renderHome() {
  setTabs('home');
  const s = store.get();
  const topics = categoryTopics(s.category);
  let total = 0, correct = 0, answered = 0;
  for (const t of topics) {
    const st = topicStats(t.id);
    total += st.total; correct += st.correct; answered += st.answered;
  }
  const mistakes = mistakeIds().length;
  const lastExam = [...s.exams].reverse().find(e => e.category === s.category);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const resume = session && session.mode !== 'review';

  view.innerHTML = `
    <div class="head"><h1>PDRTests</h1><span class="chip on" aria-label="Категорія">Категорія ${esc(s.category)}</span></div>
    <div class="stack">
      ${resume ? `<a class="card tap row" href="#/quiz"><div class="grow"><h3>${session.mode === 'exam' ? 'Продовжити іспит' : 'Продовжити тренування'}</h3>
        <p class="muted small">Питання ${session.cur + 1} з ${session.ids.length}</p></div><span class="chev">›</span></a>` : ''}
      <div class="hero stack">
        <p class="muted small">Пробний іспит як у ГСЦ МВС</p>
        <h2>20 питань · 20 хвилин · до 2 помилок</h2>
        <div class="row" style="gap:12px">
          <div class="grow"><div class="bar"><i style="width:${pct(correct, total)}%"></i></div></div>
          <b>${pct(correct, total)}%</b>
        </div>
        <p class="muted small">Опрацьовано правильно ${correct} з ${total} питань категорії ${esc(s.category)}</p>
        <button class="btn primary block" data-action="exam">Почати іспит</button>
      </div>
      <div class="stat-grid">
        <div class="stat"><b>${answered}</b><span class="muted small">відповідей</span></div>
        <div class="stat"><b>${mistakes}</b><span class="muted small">помилок</span></div>
        <div class="stat"><b>${lastExam ? `${lastExam.correct}/${lastExam.total}` : '—'}</b><span class="muted small">останній іспит</span></div>
      </div>
      <a class="card tap row" href="#/topics"><div class="grow"><h3>Тренування за темами</h3><p class="muted small">${topics.length} тем, блоки по ${BLOCK_SIZE} питань з поясненнями</p></div><span class="chev">›</span></a>
      <button class="card tap row" style="border:0;text-align:left;width:100%" data-action="mistakes"><div class="grow"><h3>Мої помилки</h3><p class="muted small">${mistakes ? `${mistakes} ${plural(mistakes, 'питання', 'питання', 'питань')} на повторення` : 'У вас немає невиправлених помилок'}</p></div><span class="chev">›</span></button>
      <a class="card tap row" href="#/history"><div class="grow"><h3>Історія іспитів</h3><p class="muted small">${s.exams.length ? `Спроб: ${s.exams.length}` : 'Ви ще не проходили пробний іспит'}</p></div><span class="chev">›</span></a>
      ${ai.hasKey() ? '' : `<a class="card tap" href="#/settings" style="background:var(--ai-card)"><h3>AI-пояснення помилок</h3><p class="small muted">Додайте безкоштовний ключ Gemini в «Налаштуваннях», щоб AI пояснював кожну помилку з посиланням на пункт ПДР.</p></a>`}
      ${standalone ? '' : `<div class="notice">На iPhone: у Safari натисніть «Поділитися» → «На початковий екран», і PDRTests відкриватиметься як застосунок, навіть без інтернету.</div>`}
    </div>`;
  view.querySelector('[data-action="exam"]').onclick = () => {
    if (session?.mode === 'exam') return (location.hash = '#/quiz');
    startExam();
  };
  view.querySelector('[data-action="mistakes"]').onclick = startMistakes;
}

function renderTopics() {
  setTabs('topics');
  const s = store.get();
  const items = categoryTopics(s.category).map(t => {
    const st = topicStats(t.id);
    return `<button class="card tap topic" style="border:0;width:100%;text-align:left" data-topic="${t.id}">
      <span class="num">${esc(t.code)}</span>
      <span class="grow stack" style="gap:6px">
        <span class="title">${esc(t.title)}</span>
        <span class="bar"><i style="width:${st.percent}%"></i></span>
        <span class="muted small">${st.correct} з ${st.total} правильно · відповідей: ${st.answered}</span>
      </span>
      <span class="pct">${st.percent}%</span></button>`;
  }).join('');
  view.innerHTML = `<div class="head"><h1>Теми</h1></div>
    <p class="muted small" style="margin:-8px 4px 12px">Блок — ${BLOCK_SIZE} питань, на які ви ще не відповіли правильно. Категорія ${esc(s.category)}.</p>
    <div class="stack">${items}</div>`;
  view.querySelectorAll('[data-topic]').forEach(b => {
    b.onclick = () => {
      const id = Number(b.dataset.topic);
      const st = topicStats(id);
      if (st.correct === st.total) {
        confirmSheet('Усі питання теми вже опрацьовано правильно. Повторити 10 випадкових питань?', 'Повторити', () => startTopic(id, { repeat: true }));
      } else {
        startTopic(id);
      }
    };
  });
}

function renderMistakes() {
  setTabs('mistakes');
  const ids = mistakeIds();
  const list = ids.map(id => {
    const q = byId.get(id);
    const t = topicById.get(q.t);
    return `<a class="list-item" style="display:block;color:inherit;text-decoration:none" href="#/q/${encodeURIComponent(id)}?s=${store.get().progress[id].s ?? -1}">
      <p class="small muted">Тема ${esc(t.code)} · питання ${q.n}</p>
      <p style="font-weight:600">${esc(q.q.length > 140 ? `${q.q.slice(0, 140)}…` : q.q)}</p></a>`;
  }).join('');
  view.innerHTML = `<div class="head"><h1>Мої помилки</h1></div>
    ${ids.length ? `<div class="stack">
      <button class="btn primary block" data-action="train">Тренувати помилки (${Math.min(ids.length, BLOCK_SIZE)})</button>
      <p class="muted small" style="margin:0 4px">Питання зникає зі списку, щойно ви відповісте на нього правильно.</p>
      <div class="card" style="padding:4px 16px">${list}</div></div>`
    : '<div class="empty card">У вас немає невиправлених помилок</div>'}`;
  view.querySelector('[data-action="train"]')?.addEventListener('click', startMistakes);
}

function renderHistory() {
  setTabs('home');
  const exams = [...store.get().exams].map((e, i) => ({ ...e, i })).reverse();
  view.innerHTML = `<div class="head"><a class="icon-btn" href="#/" aria-label="Назад">‹</a><h1>Історія іспитів</h1></div>
    ${exams.length ? `<div class="card" style="padding:4px 16px">${exams.map(e => `
      <a class="list-item row" style="color:inherit;text-decoration:none" href="#/exam-result/${e.i}">
        <div class="grow"><p style="font-weight:700;color:${e.passed ? 'var(--ok)' : 'var(--bad)'}">${e.passed ? 'СКЛАДЕНО' : 'НЕ СКЛАДЕНО'}</p>
        <p class="muted small">${new Date(e.at).toLocaleString('uk-UA', { dateStyle: 'medium', timeStyle: 'short' })} · категорія ${esc(e.category)} · ${mmss(e.seconds)}</p></div>
        <b>${e.correct}/${e.total}</b></a>`).join('')}</div>`
    : '<div class="empty card">Ви ще не проходили пробний іспит</div>'}`;
}

// ---------- quiz (training, mistakes, exam) ----------
function renderQuiz() {
  if (!session) return (location.hash = '#/');
  setTabs(null);
  const exam = session.mode === 'exam';
  if (exam && Date.now() >= session.expiresAt) return finishExam(true);

  const q = byId.get(session.ids[session.cur]);
  const sel = session.answers[session.cur];
  const answered = sel !== undefined;
  const title = exam ? 'Іспит' : session.mode === 'mistakes' ? 'Мої помилки' : `Тема ${topicById.get(session.topicId)?.code ?? ''}`;

  const cells = session.ids.map((id, i) => {
    const a = session.answers[i];
    let cls = '';
    if (a !== undefined) cls = exam ? 'done' : (a === byId.get(id).a ? 'ok' : 'bad');
    return `<button class="cell ${cls} ${i === session.cur ? 'cur' : ''}" data-cell="${i}" aria-label="Питання ${i + 1}">${i + 1}</button>`;
  }).join('');

  const opts = q.o.map((text, i) => {
    let cls = '';
    if (answered) {
      if (exam) cls = i === sel ? 'sel' : '';
      else if (i === q.a) cls = 'ok';
      else if (i === sel) cls = 'bad';
    }
    return `<button class="opt ${cls}" data-opt="${i}" ${answered ? 'disabled' : ''}><span class="n">${i + 1}</span><span>${esc(text)}</span></button>`;
  }).join('');

  const last = session.cur === session.ids.length - 1;
  const wrong = answered && !exam && sel !== q.a;

  view.innerHTML = `
    <div class="head">
      <button class="icon-btn" data-action="quit" aria-label="Вийти">✕</button>
      <div class="grow"><h3>${esc(title)}</h3><p class="muted small">Питання ${session.cur + 1} з ${session.ids.length}</p></div>
      ${exam ? `<span class="timer" id="timer">--:--</span>` : ''}
    </div>
    <div class="cells">${cells}</div>
    <div class="stack">
      ${(q.i || []).map(n => `<img class="qimg" src="${imageUrl(n)}" alt="Ілюстрація до питання" data-zoom="${esc(n)}">`).join('')}
      <p class="qtext">${esc(q.q)}</p>
      <div class="opts">${opts}</div>
      ${answered && !exam ? `<div class="verdict ${wrong ? 'bad' : 'ok'}">${wrong ? `Неправильно. Правильна відповідь — ${q.a + 1}.` : 'Правильно!'}</div>` : ''}
      ${answered && !exam ? helpBlock(q, sel, wrong) : ''}
    </div>
    <div class="footer-actions">
      ${exam ? `<button class="btn" data-action="prev" ${session.cur === 0 ? 'disabled' : ''}>Назад</button>
                <button class="btn ${last ? 'primary' : 'dark'}" data-action="${last ? 'finish' : 'next'}">${last ? 'Завершити іспит' : 'Далі'}</button>`
      : `<button class="btn ${answered ? 'primary' : ''}" data-action="${last ? 'finish' : 'next'}" ${answered ? '' : 'disabled'}>${last ? 'Завершити' : 'Далі'}</button>`}
    </div>
    ${exam && !last ? '<button class="btn block" style="margin-top:8px;background:transparent" data-action="finish">Завершити іспит</button>' : ''}`;

  view.querySelector('.cell.cur')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  view.querySelectorAll('[data-cell]').forEach(b => {
    b.onclick = () => { session.cur = Number(b.dataset.cell); saveSession(); renderQuiz(); };
  });
  view.querySelectorAll('[data-opt]').forEach(b => {
    b.onclick = () => answer(Number(b.dataset.opt));
  });
  bindZoom();
  bindHelp(q, sel);
  view.querySelector('[data-action="quit"]').onclick = () => {
    if (exam) {
      confirmSheet('Перервати іспит? Результат не буде збережено.', 'Перервати', () => { clearSession(); location.hash = '#/'; }, { danger: true });
    } else {
      clearSession();
      history.length > 1 ? history.back() : (location.hash = '#/');
    }
  };
  view.querySelector('[data-action="next"]')?.addEventListener('click', () => {
    session.cur = exam ? nextUnanswered(session.cur) : session.cur + 1;
    saveSession();
    renderQuiz();
    scrollTo(0, 0);
  });
  view.querySelector('[data-action="prev"]')?.addEventListener('click', () => {
    session.cur = Math.max(0, session.cur - 1);
    saveSession();
    renderQuiz();
  });
  view.querySelectorAll('[data-action="finish"]').forEach(b => b.addEventListener('click', () => {
    if (!exam) return finishTraining();
    const missing = session.ids.length - Object.keys(session.answers).length;
    if (missing > 0) confirmSheet('У вас залишилися запитання без відповіді. Завершити тест?', 'Завершити', () => finishExam(false));
    else finishExam(false);
  }));

  if (exam) {
    const tick = () => {
      if (!session || session.mode !== 'exam') { clearInterval(timerHandle); return; }
      const left = Math.max(0, Math.round((session.expiresAt - Date.now()) / 1000));
      const el = document.getElementById('timer');
      if (el) { el.textContent = mmss(left); el.classList.toggle('low', left < 120); }
      if (left <= 0) { clearInterval(timerHandle); finishExam(true); }
    };
    tick();
    timerHandle = setInterval(tick, 500);
  }
}

function nextUnanswered(from) {
  const n = session.ids.length;
  for (let k = 1; k <= n; k++) {
    const i = (from + k) % n;
    if (session.answers[i] === undefined) return i;
  }
  return Math.min(from + 1, n - 1);
}

function answer(i) {
  if (session.answers[session.cur] !== undefined) return;
  session.answers[session.cur] = i;
  const q = byId.get(session.ids[session.cur]);
  if (session.mode !== 'exam') store.recordAnswer(q.id, i, i === q.a);
  saveSession();
  if (session.mode === 'exam') {
    renderQuiz();
    if (Object.keys(session.answers).length < session.ids.length) {
      setTimeout(() => {
        if (!session || session.mode !== 'exam') return;
        session.cur = nextUnanswered(session.cur);
        saveSession();
        renderQuiz();
        scrollTo(0, 0);
      }, 350);
    }
  } else {
    renderQuiz();
  }
}

function finishTraining() {
  const results = session.ids.map((id, i) => ({ id, s: session.answers[i], ok: session.answers[i] === byId.get(id).a }));
  sessionStorage.setItem('pdrtests:last', JSON.stringify({ mode: session.mode, topicId: session.topicId, results }));
  clearSession();
  location.hash = '#/result';
}

function finishExam(timeUp) {
  clearInterval(timerHandle);
  if (!session || session.mode !== 'exam') return;
  const results = session.ids.map((id, i) => {
    const s = session.answers[i];
    const q = byId.get(id);
    if (s !== undefined) store.recordAnswer(id, s, s === q.a);
    return { id, s: s ?? -1, ok: s === q.a };
  });
  const correct = results.filter(r => r.ok).length;
  const seconds = Math.min(EXAM_SECONDS, Math.round((Date.now() - session.startedAt) / 1000));
  const entry = {
    at: Date.now(), category: session.category, correct, total: results.length,
    passed: results.length - correct <= MAX_MISTAKES, seconds, timeUp,
    questions: results.map(r => ({ id: r.id, s: r.s })),
  };
  store.update(s => { s.exams.push(entry); if (s.exams.length > 100) s.exams.shift(); });
  clearSession();
  location.hash = `#/exam-result/${store.get().exams.length - 1}`;
}

function renderResult() {
  setTabs(null);
  let last;
  try { last = JSON.parse(sessionStorage.getItem('pdrtests:last')); } catch { last = null; }
  if (!last) return (location.hash = '#/');
  const ok = last.results.filter(r => r.ok).length;
  const wrong = last.results.filter(r => !r.ok && r.s !== undefined);
  view.innerHTML = `<div class="head"><a class="icon-btn" href="#/" aria-label="На головну">✕</a><h1>Результат</h1></div>
    <div class="stack">
      <div class="card center stack"><p class="result-big ${wrong.length ? 'bad' : 'ok'}">${ok} з ${last.results.length}</p>
        <p class="muted">${wrong.length ? `Помилок: ${wrong.length}. Вони вже в «Моїх помилках».` : 'Без жодної помилки!'}</p></div>
      ${wrong.length ? `<div class="card" style="padding:4px 16px">${wrong.map(r => questionRow(r)).join('')}</div>` : ''}
      ${last.topicId ? `<button class="btn primary block" data-action="again">Наступний блок теми</button>` : ''}
      ${mistakeIds().length ? '<button class="btn block" data-action="mistakes">Тренувати помилки</button>' : ''}
      <a class="btn block" href="#/topics">До тем</a>
    </div>`;
  view.querySelector('[data-action="again"]')?.addEventListener('click', () => startTopic(last.topicId));
  view.querySelector('[data-action="mistakes"]')?.addEventListener('click', startMistakes);
}

function questionRow(r) {
  const q = byId.get(r.id);
  const mark = r.ok ? '<b style="color:var(--ok)">✓</b>' : '<b style="color:var(--bad)">✕</b>';
  return `<a class="list-item row" style="color:inherit;text-decoration:none" href="#/q/${encodeURIComponent(r.id)}?s=${r.s ?? -1}">
    ${mark}<p class="grow small" style="font-weight:600">${esc(q.q.length > 120 ? `${q.q.slice(0, 120)}…` : q.q)}${r.s === -1 ? ' <span class="muted">(без відповіді)</span>' : ''}</p><span class="chev">›</span></a>`;
}

function renderExamResult(index) {
  setTabs(null);
  const e = store.get().exams[index];
  if (!e) return (location.hash = '#/');
  const rows = e.questions.map(r => ({ ...r, ok: r.s === byId.get(r.id)?.a })).filter(r => byId.has(r.id));
  const bad = rows.filter(r => !r.ok);
  view.innerHTML = `<div class="head"><a class="icon-btn" href="#/" aria-label="На головну">✕</a><h1>Пробний іспит</h1></div>
    <div class="stack">
      ${e.timeUp ? '<div class="notice"><b>Час вичерпано!</b></div>' : ''}
      <div class="card center stack">
        <p class="result-big ${e.passed ? 'ok' : 'bad'}">${e.passed ? 'ІСПИТ СКЛАДЕНО' : 'ІСПИТ НЕ СКЛАДЕНО'}</p>
        <p><b>${e.correct} з ${e.total}</b> правильних · помилок: ${e.total - e.correct} (дозволено ${MAX_MISTAKES})</p>
        <p class="muted small">Час: ${mmss(e.seconds)} · категорія ${esc(e.category)}</p>
      </div>
      ${bad.length ? `<p class="section-title">Помилки — натисніть, щоб розібрати з AI</p><div class="card" style="padding:4px 16px">${bad.map(questionRow).join('')}</div>` : ''}
      <p class="section-title">Усі питання білета</p>
      <div class="card" style="padding:4px 16px">${rows.map(questionRow).join('')}</div>
      <button class="btn primary block" data-action="exam">Новий іспит</button>
    </div>`;
  view.querySelector('[data-action="exam"]').onclick = startExam;
}

function renderReview(id, sel) {
  setTabs(null);
  const q = byId.get(id);
  if (!q) return (location.hash = '#/');
  const answered = sel !== null && sel >= 0;
  const wrong = answered && sel !== q.a;
  const opts = q.o.map((text, i) => {
    const cls = i === q.a ? 'ok' : i === sel ? 'bad' : '';
    return `<div class="opt ${cls}"><span class="n">${i + 1}</span><span>${esc(text)}</span></div>`;
  }).join('');
  const t = topicById.get(q.t);
  view.innerHTML = `<div class="head"><button class="icon-btn" data-action="back" aria-label="Назад">‹</button>
      <div class="grow"><h3>Розбір питання</h3><p class="muted small">Тема ${esc(t.code)} · питання ${q.n}</p></div></div>
    <div class="stack">
      ${(q.i || []).map(n => `<img class="qimg" src="${imageUrl(n)}" alt="Ілюстрація до питання" data-zoom="${esc(n)}">`).join('')}
      <p class="qtext">${esc(q.q)}</p>
      <div class="opts">${opts}</div>
      ${answered ? `<div class="verdict ${wrong ? 'bad' : 'ok'}">${wrong ? `Ваша відповідь — ${sel + 1}, правильна — ${q.a + 1}.` : 'Ви відповіли правильно.'}</div>`
        : '<div class="verdict bad">Без відповіді. Правильна відповідь — ' + (q.a + 1) + '.</div>'}
      ${helpBlock(q, answered ? sel : -1, wrong || !answered)}
    </div>`;
  view.querySelector('[data-action="back"]').onclick = () => (history.length > 1 ? history.back() : (location.hash = '#/'));
  bindZoom();
  bindHelp(q, answered ? sel : -1);
}

// ---------- clause + AI help ----------
function helpBlock(q, sel, wrong) {
  const clause = ai.clauseInfo(q);
  return `<div class="stack" id="help">
    <div class="row" style="flex-wrap:wrap">
      ${wrong && sel >= 0 ? '<button class="btn ai grow" data-action="explain">✦ Пояснити з AI</button>' : ''}
      ${clause ? `<button class="btn grow" data-action="clause">${esc(clause.label.length > 28 ? 'Пункт ПДР' : `ПДР: ${clause.label}`)}</button>` : ''}
    </div>
    <div id="ai-out"></div>
  </div>`;
}

function bindHelp(q, sel) {
  view.querySelector('[data-action="clause"]')?.addEventListener('click', () => {
    const c = ai.clauseInfo(q);
    openSheet(`<div class="stack"><h2>ПДР: ${esc(c.label)}</h2><div class="clause">${esc(c.text)}</div>
      <p class="hint">Офіційний текст Правил дорожнього руху (постанова КМУ № 1306).</p>
      <button class="btn block" data-close>Закрити</button></div>`);
  });
  const btn = view.querySelector('[data-action="explain"]');
  if (!btn) return;
  const cached = store.cachedAi(q.id, sel);
  if (cached) {
    btn.remove();
    showAi(q, sel, { text: cached.text, clause: ai.clauseInfo(q), fallback: false });
    return;
  }
  btn.onclick = () => runExplain(q, sel, btn);
}

async function runExplain(q, sel, btn, force = false) {
  const out = document.getElementById('ai-out');
  if (btn) btn.remove();
  out.innerHTML = '<div class="ai-card row"><span class="spinner" style="color:var(--accent)"></span><span>Готуємо пояснення…</span></div>';
  const res = await ai.explainMistake(q, sel, { force });
  if (!document.body.contains(out)) return;
  showAi(q, sel, res);
}

function showAi(q, sel, res, chat = []) {
  const out = document.getElementById('ai-out');
  if (!out) return;
  if (res.fallback) {
    const reason = ai.FAILURE_TEXT[res.reason] || '';
    const retry = !['no_key', 'no_clause', 'invalid_key', 'model'].includes(res.reason);
    out.innerHTML = `<div class="ai-card stack">
      ${res.reason === 'no_clause' ? `<p class="small">${esc(reason)}</p>`
        : `<p class="label">AI-помічник тимчасово недоступний</p><p class="small">${esc(reason)}</p>`}
      ${res.clause ? `<p class="small muted">Офіційна норма ПДР:</p><div class="clause">${esc(res.clause.text)}</div>` : ''}
      <div class="row">
        ${retry ? '<button class="btn small ai" data-action="retry">Спробувати знову</button>' : ''}
        ${['no_key', 'invalid_key', 'model', 'quota'].includes(res.reason) ? '<a class="btn small" href="#/settings">Налаштування</a>' : ''}
      </div></div>`;
    out.querySelector('[data-action="retry"]')?.addEventListener('click', () => runExplain(q, sel, null, true));
    return;
  }
  out.innerHTML = `<div class="ai-card stack">
    <p class="label">✦ Пояснення AI</p>
    <p class="ai-text">${esc(res.text)}</p>
    <div class="stack" id="chat">${chat.map(m => `<div class="chat-msg ${m.user ? 'user' : 'ai'}">${esc(m.text)}</div>`).join('')}</div>
    <form class="row" id="ask" autocomplete="off">
      <input class="input grow" name="q" placeholder="Запитати AI про це питання…" maxlength="500" enterkeyhint="send">
      <button class="btn small ai" aria-label="Надіслати">➤</button>
    </form>
    <p class="hint">AI може помилятися — звіряйтеся з текстом пункту ПДР.</p>
  </div>`;
  out.querySelector('#ask').onsubmit = async e => {
    e.preventDefault();
    const input = e.target.q;
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    const turns = [...chat, { user: true, text }];
    const box = out.querySelector('#chat');
    box.insertAdjacentHTML('beforeend', `<div class="chat-msg user">${esc(text)}</div><div class="chat-msg ai row" id="typing"><span class="spinner"></span></div>`);
    const answerRes = await ai.askAboutQuestion(q, sel, text, chat);
    const reply = answerRes.text || `Пояснення тимчасово недоступне. ${ai.FAILURE_TEXT[answerRes.reason] || ''}`;
    showAi(q, sel, res, [...turns, { user: false, text: reply }]);
    document.querySelector('#ask input')?.focus();
  };
}

function bindZoom() {
  view.querySelectorAll('[data-zoom]').forEach(img => {
    img.onclick = () => openSheet(`<button class="icon-btn close" data-close aria-label="Закрити">✕</button><img src="${imageUrl(img.dataset.zoom)}" alt="">`, { viewer: true });
  });
}

// ---------- settings ----------
function renderSettings() {
  setTabs('settings');
  const s = store.get();
  view.innerHTML = `<div class="head"><h1>Налаштування</h1></div>
    <div class="stack">
      <div class="card stack">
        <h3>Категорія посвідчення</h3>
        <div class="chips">${CATEGORIES.map(c => `<button class="chip ${c === s.category ? 'on' : ''}" data-cat="${c}">${c}</button>`).join('')}</div>
        <p class="hint">Від категорії залежать теми, «Мої помилки» і білет пробного іспиту.</p>
      </div>

      <div class="card stack">
        <h3>Авторизація AI</h3>
        <div class="field"><label for="key">API-ключ Gemini або OpenAI</label>
          <input class="input" id="key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="AIza… або sk-…" value="${esc(s.ai.key)}"></div>
        <div class="field"><label for="model">Модель AI</label>
          <select class="input" id="model">${ai.MODELS.map(([id, name]) => `<option value="${id}" ${id === s.ai.model ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></div>
        <p class="hint">Безкоштовний ключ Gemini: aistudio.google.com/apikey. Ключ зберігається лише в цьому браузері й надсилається тільки до Google або OpenAI разом із запитом.</p>
        <div class="row">
          <button class="btn primary grow" data-action="save-key">Зберегти</button>
          <button class="btn grow" data-action="test-key">Перевірити</button>
        </div>
        ${s.ai.key ? '<button class="btn danger block" data-action="clear-key">Очистити ключ</button>' : ''}
        <p id="key-status" class="small"></p>
      </div>

      <div class="card stack">
        <h3>Тема оформлення</h3>
        <div class="chips">${[['auto', 'Як у системі'], ['light', 'Світла'], ['dark', 'Темна']].map(([id, n]) => `<button class="chip ${id === s.theme ? 'on' : ''}" data-theme="${id}">${n}</button>`).join('')}</div>
      </div>

      <div class="card stack">
        <h3>Робота без інтернету</h3>
        <p class="small muted">Питання й тексти ПДР уже працюють офлайн. Зображення до питань зберігаються, коли ви їх переглядаєте; можна завантажити всі одразу (~28 МБ).</p>
        <button class="btn block" data-action="cache-images">Завантажити всі зображення</button>
        <p id="cache-status" class="small"></p>
      </div>

      <div class="card stack">
        <h3>Прогрес</h3>
        <p class="small muted">Прогрес зберігається лише на цьому пристрої. Збережіть копію, щоб перенести його або не втратити.</p>
        <div class="row">
          <button class="btn grow" data-action="export">Експорт</button>
          <label class="btn grow" style="cursor:pointer">Імпорт<input type="file" accept="application/json,.json" hidden id="import"></label>
        </div>
        <button class="btn danger block" data-action="reset">Скинути статистику</button>
      </div>

      <p class="hint center">База: офіційні питання ГСЦ МВС (2332 питання, 65 тем) і текст ПДР (постанова КМУ № 1306).<br>Вебверсія командного проєкту PDRTests.</p>
    </div>`;

  view.querySelectorAll('[data-cat]').forEach(b => b.onclick = () => {
    store.update(st => { st.category = b.dataset.cat; });
    if (session?.mode === 'exam') clearSession();
    renderSettings();
    toast(`Категорія ${b.dataset.cat}`);
  });
  view.querySelectorAll('[data-theme]').forEach(b => b.onclick = () => {
    store.update(st => { st.theme = b.dataset.theme; });
    applyTheme();
    renderSettings();
  });
  const status = view.querySelector('#key-status');
  const saveKey = () => {
    const key = view.querySelector('#key').value.trim();
    let model = view.querySelector('#model').value;
    if (key && ai.provider(key) === 'openai') model = 'gpt-4o-mini';
    if (key && ai.provider(key) === 'gemini' && model === 'gpt-4o-mini') model = 'gemini-3.5-flash-lite';
    store.update(st => { st.ai = { key, model }; });
    return key;
  };
  view.querySelector('[data-action="save-key"]').onclick = () => {
    saveKey();
    toast('Збережено');
    renderSettings();
  };
  view.querySelector('[data-action="test-key"]').onclick = async () => {
    if (!saveKey()) { status.textContent = 'Спершу введіть ключ.'; return; }
    status.innerHTML = '<span class="spinner"></span> Перевіряємо…';
    const r = await ai.testKey();
    status.textContent = r.ok ? '✓ Ключ працює, AI-пояснення увімкнено.' : `✕ ${ai.FAILURE_TEXT[r.reason] || 'Не вдалося перевірити ключ.'}`;
    status.style.color = r.ok ? 'var(--ok)' : 'var(--bad)';
  };
  view.querySelector('[data-action="clear-key"]')?.addEventListener('click', () => {
    store.update(st => { st.ai.key = ''; });
    renderSettings();
  });
  view.querySelector('[data-action="cache-images"]').onclick = cacheAllImages;
  view.querySelector('[data-action="export"]').onclick = exportProgress;
  view.querySelector('#import').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      store.importJson(await file.text());
      toast('Прогрес імпортовано');
      renderSettings();
    } catch {
      toast('Не вдалося прочитати файл прогресу');
    }
  };
  view.querySelector('[data-action="reset"]').onclick = () => confirmSheet(
    'Скинути всю статистику, помилки й історію іспитів на цьому пристрої?', 'Скинути статистику',
    () => { store.resetStats(); clearSession(); toast('Статистику скинуто'); }, { danger: true });
}

async function exportProgress() {
  const json = store.exportJson();
  const name = `pdrtests-progress-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([json], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Прогрес PDRTests' }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function cacheAllImages() {
  const status = view.querySelector('#cache-status');
  if (!('caches' in window)) { status.textContent = 'Цей браузер не підтримує офлайн-кеш.'; return; }
  const names = [...new Set(base.questions.flatMap(q => q.i || []))];
  const cache = await caches.open('pdrtests-images');
  let done = 0, failed = 0;
  const queue = [...names];
  const worker = async () => {
    while (queue.length) {
      const url = new URL(imageUrl(queue.shift()), location.href).href;
      try {
        if (!(await cache.match(url))) {
          const res = await fetch(url);
          if (res.ok) await cache.put(url, res); else failed++;
        }
      } catch { failed++; }
      done++;
      if (done % 20 === 0 || done === names.length) status.textContent = `Завантажено ${done} з ${names.length}…`;
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  status.textContent = failed ? `Готово, але ${failed} зображень не завантажилось — спробуйте ще раз.` : '✓ Усі зображення збережено для роботи без інтернету.';
}

// ---------- start ----------
async function start() {
  applyTheme();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.storage?.persist?.().catch(() => {});
  try {
    await loadBase();
  } catch {
    view.innerHTML = '<div class="empty">Не вдалося завантажити базу питань. Перевірте інтернет і оновіть сторінку.</div>';
    return;
  }
  loadSession();
  addEventListener('hashchange', route);
  route();
}

start();
