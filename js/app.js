import * as store from './store.js';
import * as ai from './ai.js';
import { icon } from './icons.js';
import {
  loadBase, loadPdr, base, byId, topicById, categoryTopics, buildTicket, shuffle, imageUrl, signImageUrl,
  signNames, illustratedQuestions,
  CATEGORIES, EXAM_QUESTIONS, EXAM_SECONDS, MAX_MISTAKES,
} from './data.js';

const view = document.getElementById('view');
const sheet = document.getElementById('sheet');
const tabsEl = document.getElementById('tabs');
const SESSION_KEY = 'pdrtests:session';
const L = ai.LETTERS;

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
const qWord = n => plural(n, 'питання', 'питання', 'питань');
const questionsCount = n => `${n} ${qWord(n)}`;
const mistakesCount = n => `${n} ${plural(n, 'помилка', 'помилки', 'помилок')}`;
const fmtDate = ms => {
  const d = new Date(ms);
  return `${d.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric' })} · ${d.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' })}`;
};
const short = (t, n = 110) => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t);
const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
const topicName = id => topicById.get(id)?.title ?? '';
const MAX_CARD_SIGNS = 6;
const signAlt = name => {
  const m = /^(m?)([\d.]+)\.\w+$/.exec(name);
  return m ? `${m[1] ? 'Розмітка' : 'Знак'} ${m[2]}` : 'Ілюстрація до пункту';
};
/** Sign and marking pictures of a clause: a few in a list card, all of them in the full clause. */
function signsHtml(names, big = false) {
  if (!names?.length) return '';
  const shown = big ? names : names.slice(0, MAX_CARD_SIGNS);
  const rest = names.length - shown.length;
  return `<div class="signs ${big ? 'big' : ''}">${shown.map(n => `<img src="${esc(signImageUrl(n))}" alt="${esc(signAlt(n))}" loading="lazy" onerror="this.remove()">`).join('')}${rest ? `<span class="small muted">+${rest}</span>` : ''}</div>`;
}
/** AI text: escaped, with **bold** as the only formatting. */
const richText = t => esc(t).replace(/^#+\s*(.+)$/gm, '<b>$1</b>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
const sectionLine = s => {
  const m = /^(\d+)\.\s*(.*)$/.exec(s || '');
  return m ? `Розділ ${m[1]} · ${m[2]}` : (s || '');
};

function toast(text, ms = 2600) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

function applyTheme() {
  const dark = store.get().theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.getElementById('theme-color')?.setAttribute('content', dark ? '#111113' : '#E6F2A8');
}

function openSheet(html, kind = 'bottom') {
  sheet.className = `sheet ${kind === 'bottom' ? '' : kind}`;
  sheet.innerHTML = kind === 'viewer' ? html
    : `<div class="panel" role="dialog" aria-modal="true">${kind === 'bottom' ? '<div class="grabber"></div>' : ''}${html}</div>`;
  sheet.hidden = false;
}
function closeSheet() {
  sheet.hidden = true;
  sheet.innerHTML = '';
}
sheet.addEventListener('click', e => {
  if (e.target === sheet || e.target.closest('[data-close]')) closeSheet();
});

/** Centered confirmation dialog in the style of «Скинути статистику?» (Figma 29:888). */
function confirmDialog({ title, text = '', ok, danger = false, iconHtml = '' }, onOk) {
  openSheet(`
    ${iconHtml ? `<div class="icon-sq ${danger ? 'red' : 'violet'}" style="width:56px;height:56px;border-radius:50%;margin:0 auto 14px">${iconHtml}</div>` : ''}
    <p class="title-l" style="font-size:19px;margin-bottom:8px">${esc(title)}</p>
    ${text ? `<p class="small muted" style="margin-bottom:18px">${esc(text)}</p>` : '<div style="height:10px"></div>'}
    <div class="row"><button class="pill gray grow" data-close>Скасувати</button>
    <button class="pill ${danger ? 'red' : 'dark'} grow" id="dlg-ok">${esc(ok)}</button></div>`, 'dialog');
  document.getElementById('dlg-ok').onclick = () => { closeSheet(); onOk(); };
}

const TABS = [
  ['home', '#/', 'Головна', icon.home],
  ['topics', '#/topics', 'Теми', icon.book],
  ['mistakes', '#/mistakes', 'Помилки', icon.mistakes],
  ['stats', '#/stats', 'Статистика', icon.chart],
];
let activeTab = null;

/**
 * The tab bar is built once and kept between screens, so switching tabs can animate (Figma «Smart animate»):
 * the lime pill slides to the new tab and the icons and labels glide to their new places (FLIP).
 */
function setTabs(active) {
  const wasHidden = document.body.classList.contains('no-tabs');
  document.body.classList.toggle('no-tabs', !active);
  if (!tabsEl.firstChild) {
    tabsEl.innerHTML = '<span class="tab-ind" aria-hidden="true"></span>' + TABS.map(([id, href, label, ic]) =>
      `<a href="${href}" data-tab="${id}">${ic(22)}<span>${label}</span></a>`).join('');
  }
  if (!active) { activeTab = null; return; }
  const links = [...tabsEl.querySelectorAll('a')];
  const parts = links.flatMap(a => [...a.children]);
  const animate = !wasHidden && activeTab && activeTab !== active && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const first = animate ? parts.map(el => el.getBoundingClientRect()) : null;

  for (const a of links) {
    const on = a.dataset.tab === active;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  placeIndicator(active, animate);

  if (animate) {
    parts.forEach((el, i) => {
      const last = el.getBoundingClientRect();
      const dx = first[i].left - last.left, dy = first[i].top - last.top;
      const sc = last.width ? first[i].width / last.width : 1;
      if (Math.abs(dx) < .5 && Math.abs(dy) < .5 && Math.abs(sc - 1) < .01) return;
      el.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${sc})` }, { transform: 'none' }],
        { duration: 450, easing: 'cubic-bezier(.22, 1, .36, 1)' });
    });
  }
  activeTab = active;
}

function placeIndicator(active = activeTab, animate = false) {
  const ind = tabsEl.querySelector('.tab-ind');
  const cur = tabsEl.querySelector(`a[data-tab="${active}"]`);
  if (!ind || !cur) return;
  if (!animate) ind.style.transition = 'none';
  ind.style.transform = `translateX(${cur.offsetLeft}px)`;
  ind.style.width = `${cur.offsetWidth}px`;
  if (!animate) { void ind.offsetWidth; ind.style.transition = ''; }
}
addEventListener('resize', () => placeIndicator());

function goBack(fallback = '#/') {
  if (history.length > 1) history.back();
  else location.hash = fallback;
}

// ---------- derived data ----------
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

function favoriteIds() {
  const f = store.get().favorites;
  return Object.keys(f).filter(id => byId.has(id)).sort((a, b) => f[b] - f[a]);
}

/** Topic to suggest next: the weakest started one, else the first not started. */
function nextTopic() {
  const list = categoryTopics(store.get().category).map(t => ({ t, st: topicStats(t.id) }));
  const started = list.filter(x => x.st.answered > 0 && x.st.correct < x.st.total).sort((a, b) => a.st.percent - b.st.percent);
  return started[0] || list.find(x => x.st.answered === 0) || list[0];
}

const pctClass = st => (st.answered === 0 ? 'none' : st.percent >= 70 ? 'good' : st.percent >= 50 ? 'mid' : 'low');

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

/** Training on a topic goes through all of its questions in order; an unfinished pass is resumed. */
function startTopic(topicId, { restart = false } = {}) {
  if (!restart && session?.mode === 'train' && session.topicId === topicId && !session.subset) {
    location.hash = '#/quiz';
    return;
  }
  const qs = base.byTopic.get(topicId) || [];
  startSession('train', qs.map(q => q.id), { topicId });
}

/** Progress of an unfinished whole-topic pass, for «Продовжити». */
function topicSession(topicId) {
  if (session?.mode !== 'train' || session.topicId !== topicId || session.subset) return null;
  return { done: Object.keys(session.answers).length, total: session.ids.length };
}

function startMistakes() {
  if (session?.mode === 'mistakes') { location.hash = '#/quiz'; return; }
  const ids = shuffle(mistakeIds());
  if (!ids.length) return toast('У вас немає невиправлених помилок');
  startSession('mistakes', ids);
}

function startFavorites() {
  if (session?.mode === 'favorites') { location.hash = '#/quiz'; return; }
  const ids = shuffle(favoriteIds());
  if (!ids.length) return toast('Ви ще не позначили жодного питання');
  startSession('favorites', ids);
}

function startExam() {
  const ids = buildTicket(store.get().category);
  if (ids.length < EXAM_QUESTIONS) return toast('Недостатньо питань для білета цієї категорії.');
  startSession('exam', ids, { category: store.get().category });
}

// ---------- router ----------
const routes = [
  [/^#?\/?$/, renderHome],
  [/^#\/topics(?:\?f=(\w+))?$/, m => renderTopics(m[1] || 'all')],
  [/^#\/mistakes$/, renderMistakes],
  [/^#\/favorites$/, renderFavorites],
  [/^#\/stats$/, renderStats],
  [/^#\/exam$/, renderExamStart],
  [/^#\/settings$/, renderSettings],
  [/^#\/search(?:\?q=(.*))?$/, m => renderSearch(m[1] ? decodeURIComponent(m[1]) : '')],
  [/^#\/pdr\/(\d+)$/, m => renderSection(Number(m[1]))],
  [/^#\/quiz$/, renderQuiz],
  [/^#\/result$/, renderBlockResult],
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

// ---------- Головна (Figma 53:750, 53:842) ----------
function renderHome() {
  setTabs('home');
  const s = store.get();
  const next = nextTopic();
  const fav = favoriteIds().length;
  const lastExam = s.exams[s.exams.length - 1];
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const isNew = Object.keys(s.progress).length === 0;

  view.innerHTML = `
    <div class="topbar"><span class="brand grow">PDRTests</span>
      <a class="circle" href="#/search" aria-label="Пошук у ПДР">${icon.search()}</a></div>
    <div class="stack">
      ${session ? `<a class="card row" href="#/quiz">
        <span class="icon-sq lime">${session.mode === 'exam' ? icon.clock() : icon.book(18)}</span>
        <span class="grow"><b>${session.mode === 'exam' ? 'Продовжити іспит' : 'Продовжити тренування'}</b>
        <span class="small muted" style="display:block">Питання ${session.cur + 1} з ${session.ids.length}</span></span>
        <span class="chev">${icon.next()}</span></a>` : ''}
      <div class="hero">
        <p class="kicker">${isNew ? 'Перший крок' : 'Наступний крок'}</p>
        <p class="title-l">${esc(next.t.title)}</p>
        ${isNew ? `<p class="sub">Розділ ${esc(next.t.code)} · ${questionsCount(next.st.total)}</p><div style="height:14px"></div>`
          : `<div class="progress"><div class="track"><i style="width:${next.st.percent}%"></i></div><span>${next.st.percent}%</span></div>`}
        <button class="pill lime block" data-action="next-topic">${topicSession(next.t.id) ? 'Продовжити тему' : 'Тренувати тему'}</button>
      </div>
      <div class="grid2">
        <a class="card stat-card" href="#/favorites">
          <div class="top"><span class="icon-sq amber">${icon.starFill(18)}</span>${icon.arrow(16)}</div>
          <span class="lbl">Обране</span>
          <span class="big">${fav}<small>${qWord(fav)}</small></span>
        </a>
        <a class="card stat-card" href="#/exam">
          <div class="top"><span class="icon-sq ${lastExam ? (lastExam.passed ? 'green' : 'red') : 'gray'}">${icon.trophy()}</span>${icon.arrow(16)}</div>
          <span class="lbl">Останній іспит</span>
          <span class="big">${lastExam ? `${lastExam.correct}/${lastExam.total}` : '—'}</span>
          <span>${lastExam ? `<span class="badge ${lastExam.passed ? 'ok' : 'bad'}">${lastExam.passed ? 'Складено' : 'Не складено'}</span>` : '<span class="badge gray">Ще не було</span>'}</span>
        </a>
      </div>
      <a class="exam-pill" href="#/exam">
        ${icon.clock(22)}
        <span class="grow"><b>Пробний іспит</b><span>20 питань · 20 хв · ≤2 помилки</span></span>
        <span class="circle dark" style="width:38px;height:38px;color:var(--lime)">${icon.arrow(16)}</span>
      </a>
      ${ai.hasKey() ? '' : `<a class="card row" href="#/settings">
        <span class="wand">${icon.wand(16)}</span>
        <span class="grow small"><b style="display:block;font-size:14px">AI-помічник</b>Додайте безкоштовний ключ Gemini, щоб AI пояснював помилки з посиланням на пункт ПДР.</span>
        <span class="chev">${icon.next()}</span></a>`}
      ${standalone ? '' : `<div class="notice">${icon.info()}<span>У Safari натисніть «Поділитися» → «На початковий екран», щоб відкривати PDRTests як застосунок.</span></div>`}
    </div>`;
  view.querySelector('[data-action="next-topic"]').onclick = () => startTopic(next.t.id);
}

// ---------- Теми ПДР (Figma 22:222) ----------
function renderTopics(filter) {
  setTabs('topics');
  const all = categoryTopics(store.get().category).map(t => ({ t, st: topicStats(t.id) }));
  const weak = all.filter(x => x.st.answered > 0 && x.st.percent < 50);
  const fresh = all.filter(x => x.st.answered === 0);
  const list = filter === 'weak' ? weak : filter === 'new' ? fresh : all;
  const f = (id, label, n) => `<a class="filter ${filter === id ? 'on' : ''}" href="#/topics${id === 'all' ? '' : `?f=${id}`}">${label} · ${n}</a>`;

  view.innerHTML = `
    <div class="topbar"><h1 class="title-xl grow">Теми ПДР</h1>
      <a class="circle" href="#/search" aria-label="Пошук у ПДР">${icon.search()}</a></div>
    <div class="filters">${f('all', 'Усі', all.length)}${f('weak', 'Слабкі', weak.length)}${f('new', 'Не розпочаті', fresh.length)}</div>
    <div class="stack">
      ${list.length ? list.map(({ t, st }) => `
        <button class="card topic-row" data-topic="${t.id}">
          <span class="pct-badge ${pctClass(st)}">${st.percent}%</span>
          <span class="grow"><span class="t" style="display:block">${esc(t.title)}</span>
          <span class="s" style="display:block">Розділ ${esc(t.code)} · ${questionsCount(st.total)}${topicSession(t.id) ? ` · <b style="color:var(--accent)">продовжити ${topicSession(t.id).done}/${topicSession(t.id).total}</b>` : st.answered === 0 ? ' · Не розпочато' : ''}</span></span>
          <span class="circle dark sm">${icon.next(18)}</span>
        </button>`).join('') : `<div class="card center muted" style="padding:28px">${filter === 'weak' ? 'Слабких тем немає — так тримати!' : 'Усі теми вже розпочато.'}</div>`}
    </div>`;
  view.querySelectorAll('[data-topic]').forEach(b => {
    b.onclick = () => {
      const id = Number(b.dataset.topic);
      const st = topicStats(id);
      startTopic(id);
    };
  });
}

// ---------- Мої помилки (Figma 26:507) ----------
function renderMistakes() {
  setTabs('mistakes');
  const ids = mistakeIds();
  const p = store.get().progress;
  view.innerHTML = `
    <div class="topbar"><h1 class="title-xl grow">Мої помилки</h1>
      ${ids.length ? '<button class="pill lime sm" data-action="train">Тренувати</button>' : ''}</div>
    ${ids.length ? `<div class="stack">${ids.map(id => {
      const q = byId.get(id);
      return `<a class="card" href="#/q/${encodeURIComponent(id)}?s=${p[id].s ?? -1}">
        <span class="chip-tag red">${esc(topicName(q.t))}</span>
        <p style="font-weight:600;font-size:14px">${esc(short(q.q, 150))}</p></a>`;
    }).join('')}</div>
    <p class="small muted center" style="margin-top:14px">Питання зникає зі списку, щойно ви відповісте на нього правильно.</p>`
    : `<div class="empty-state"><div class="big-circle" style="color:var(--ok)">${icon.check(36)}</div>
        <h2>Чисто!</h2><p class="muted">У вас немає невиправлених помилок</p></div>`}`;
  view.querySelector('[data-action="train"]')?.addEventListener('click', startMistakes);
}

// ---------- Обране (Figma 26:561, 26:626) ----------
function renderFavorites() {
  setTabs(null);
  const ids = favoriteIds();
  view.innerHTML = `
    <div class="topbar"><button class="circle" data-action="back" aria-label="Назад">${icon.back()}</button>
      <div class="h-center">Обране<small>${questionsCount(ids.length)}</small></div><span class="ghost"></span></div>
    ${ids.length ? `<div class="stack">${ids.map(id => {
      const q = byId.get(id);
      return `<div class="card q-card">
        <a class="grow" href="#/q/${encodeURIComponent(id)}"><span class="chip-tag">${esc(topicName(q.t))}</span>
          <p class="qt">${esc(short(q.q, 150))}</p></a>
        <button class="star-btn" data-unstar="${esc(id)}" aria-label="Прибрати з обраного">${icon.starFill(18)}</button>
      </div>`;
    }).join('')}</div>`
    : `<div class="empty-state"><div class="big-circle">${icon.star(36)}</div><h2>Поки порожньо</h2>
        <p>Ви ще не позначили жодного питання</p>
        <p class="small muted" style="margin-top:8px;font-weight:500">Натисніть ☆ у верхньому куті питання, щоб додати його сюди.</p></div>`}
    <div class="bottom-bar"><div class="inner">
      <button class="pill lime" data-action="train" ${ids.length ? '' : 'disabled'}>${icon.refresh()} Тренувати обране</button>
    </div></div>`;
  view.querySelector('[data-action="back"]').onclick = () => goBack();
  view.querySelector('[data-action="train"]').onclick = startFavorites;
  view.querySelectorAll('[data-unstar]').forEach(b => b.onclick = () => {
    store.toggleFavorite(b.dataset.unstar);
    renderFavorites();
    toast('Прибрано з обраного');
  });
}

// ---------- Статистика (Figma 29:699, 29:812) ----------
function renderStats() {
  setTabs('stats');
  const s = store.get();
  const all = categoryTopics(s.category).map(t => ({ t, st: topicStats(t.id) }));
  const total = all.reduce((a, x) => a + x.st.total, 0);
  const correct = all.reduce((a, x) => a + x.st.correct, 0);
  const started = all.filter(x => x.st.answered > 0);
  const chartSet = (started.length ? [...started].sort((a, b) => b.st.answered - a.st.answered) : all).slice(0, 7);
  const weakest = started.length ? [...started].sort((a, b) => a.st.percent - b.st.percent)[0] : null;
  const maxPct = Math.max(1, ...chartSet.map(x => x.st.percent));
  const exams = s.exams.slice(-4);
  const passed = exams.filter(e => e.passed).length;
  const mistakes = mistakeIds().length;
  const notStarted = all.length - started.length;
  const abbr = t => { const w = t.split(/[\s,(]+/)[0]; return w.length > 6 ? `${w.slice(0, 5)}.` : w; };

  view.innerHTML = `
    <div class="topbar"><h1 class="title-xl grow">Твоя<br>статистика</h1>
      <a class="circle" href="#/settings" aria-label="Налаштування">${icon.gear()}</a></div>
    <div class="stack">
      <div class="card" style="padding:18px">
        <div class="row"><span style="color:var(--accent)">${icon.target()}</span><b class="grow" style="font-size:14px">Засвоєння тем</b>
          <span class="big" style="font-size:32px">${pct(correct, total)}<small style="font-size:14px;color:var(--ink);font-weight:700">%</small></span></div>
        <div class="chart">${chartSet.map(x => {
          const w = weakest && x.t.id === weakest.t.id;
          return `<div class="col"><div class="bar ${w ? 'weak' : ''}" style="height:${Math.max(10, Math.round((x.st.percent / maxPct) * 100))}%"></div>
            <span class="lbl ${w ? 'weak' : ''}">${esc(abbr(x.t.title))}</span></div>`;
        }).join('')}</div>
        <p class="small" style="margin-top:12px;font-weight:600">${weakest ? `● ${esc(weakest.t.title)} — ${weakest.st.percent}%, найслабша тема` : 'Почніть тренування, щоб побачити прогрес за темами.'}</p>
      </div>
      <div class="grid2" style="align-items:stretch">
        <div class="stack">
          <a class="card" href="#/mistakes"><p class="row small" style="font-weight:600;gap:6px;color:var(--bad)">${icon.xCircle(14)}<span style="color:var(--ink)">Помилки</span></p>
            <p class="big" style="margin-top:12px">${mistakes}<small>${qWord(mistakes)}</small></p></a>
          <a class="card" href="#/topics?f=new"><p class="row small" style="font-weight:600;gap:6px;color:var(--accent)">${icon.book(14)}<span style="color:var(--ink)">Не розпочато</span></p>
            <p class="big" style="margin-top:12px">${notStarted}<small>${plural(notStarted, 'тема', 'теми', 'тем')}</small></p></a>
        </div>
        <a class="card" href="#/exam"><p class="row small" style="font-weight:600;gap:6px">${icon.clock(14)}<span>Іспити</span></p>
          ${exams.length ? `<div class="exam-bars">${exams.map(e => `<i class="${e.passed ? '' : 'f'}"></i>`).join('')}</div>
            <p class="big">${passed}/${exams.length}<small>складено</small></p>`
            : '<p class="small muted" style="margin-top:12px">Ви ще не проходили пробний іспит</p>'}
        </a>
      </div>
      <p class="group-label">Навчання</p>
      <div class="card menu">
        ${menuRow('#/exam', icon.calendar(), 'Історія іспитів', s.exams.length ? `${s.exams.length} ${plural(s.exams.length, 'завершений іспит', 'завершені іспити', 'завершених іспитів')}` : 'Ще не було')}
        ${menuRow('#/mistakes', icon.close(18), 'Мої помилки', questionsCount(mistakes))}
        ${menuRow('#/favorites', icon.star(18), 'Обране', questionsCount(favoriteIds().length))}
        ${menuRow('#/search', icon.doc(18), 'Правила дорожнього руху', 'Пошук і перегляд за розділами')}
        ${menuRow('#/settings', icon.gear(18), 'Налаштування', `Категорія ${s.category} · AI · дані`)}
      </div>
    </div>`;
}

function menuRow(href, ic, title, sub) {
  return `<a class="menu-row" href="${href}"><span class="icon-sq gray">${ic}</span>
    <span class="grow"><b>${esc(title)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</span><span class="chev">${icon.next(18)}</span></a>`;
}

// ---------- Пробний іспит — старт та історія (Figma 27:538) ----------
function renderExamStart() {
  setTabs(null);
  const exams = [...store.get().exams].map((e, i) => ({ ...e, i })).reverse();
  const inExam = session?.mode === 'exam';
  view.innerHTML = `
    <div class="topbar"><button class="circle" data-action="back" aria-label="Назад">${icon.back()}</button>
      <h1 class="title-l grow" style="font-size:24px">Пробний іспит</h1></div>
    <div class="hero violet">
      <div class="tiles" style="margin-top:0">
        <div class="tile"><b>20</b><span>питань</span></div>
        <div class="tile"><b>20</b><span>хвилин</span></div>
        <div class="tile"><b>≤2</b><span>помилки</span></div>
      </div>
      <button class="pill lime block" style="margin-top:14px" data-action="start">${inExam ? 'Продовжити іспит' : 'Почати іспит'} ${icon.arrow(16)}</button>
      <p class="sub center" style="margin-top:10px">Категорія ${esc(store.get().category)} · 10 ПДР · 4 безпека · 4 будова ТЗ · 2 домедична</p>
    </div>
    <p class="section-title">Історія іспитів</p>
    ${exams.length ? `<div class="stack">${exams.map(e => `
      <a class="card hist-row" href="#/exam-result/${e.i}">
        <span class="icon-sq ${e.passed ? 'green' : 'red'}" style="width:42px;height:42px">${e.passed ? icon.trophy() : icon.xCircle(18)}</span>
        <span class="grow"><span class="badge ${e.passed ? 'ok' : 'bad'}">${e.passed ? 'Складено' : 'Не складено'}</span>
          <span class="small muted" style="display:block;margin-top:4px">${fmtDate(e.at)}</span></span>
        <span class="r">${mistakesCount(e.total - e.correct)}<span>${mmss(e.seconds)}</span></span>
      </a>`).join('')}</div>`
    : '<div class="card center muted" style="padding:28px">Ви ще не проходили пробний іспит</div>'}`;
  view.querySelector('[data-action="back"]').onclick = () => { location.hash = '#/'; };
  view.querySelector('[data-action="start"]').onclick = () => (inExam ? (location.hash = '#/quiz') : startExam());
}

// ---------- question screen: training, mistakes, favorites, exam (Figma 22:330, 22:413, 27:640) ----------
function quizTitle() {
  if (session.mode === 'mistakes') return 'Мої помилки';
  if (session.mode === 'favorites') return 'Обране';
  if (session.mode === 'pdr') return session.title || 'Пункт ПДР';
  return topicName(session.topicId);
}

function starButton(id) {
  const on = store.isFavorite(id);
  return `<button class="circle ${on ? 'star-on' : ''}" data-action="star" aria-pressed="${on}" aria-label="${on ? 'Прибрати з обраного' : 'Додати в обране'}">${on ? icon.starFill() : icon.star()}</button>`;
}

function bindStar(id) {
  const btn = view.querySelector('[data-action="star"]');
  if (!btn) return;
  btn.onclick = () => {
    const on = store.toggleFavorite(id);
    btn.outerHTML = starButton(id);
    bindStar(id);
    toast(on ? 'Додано в обране' : 'Прибрано з обраного', 1600);
  };
}

function imagesHtml(q, caption) {
  return (q.i || []).map(n => `<div class="qimg-wrap"><img class="qimg" src="${imageUrl(n)}" alt="Ілюстрація до питання" data-zoom="${esc(n)}" data-caption="${esc(caption)}">
    <button class="expand" data-zoom="${esc(n)}" data-caption="${esc(caption)}" aria-label="На весь екран">${icon.expand()}</button></div>`).join('');
}

function clauseButton(q) {
  const clause = ai.clauseInfo(q);
  return clause ? `<button class="pill" data-action="clause">${icon.doc()} ${esc(short(cap(clause.short), 24))}</button>` : '<span class="grow"></span>';
}

function renderQuiz() {
  if (!session) return (location.hash = '#/');
  setTabs(null);
  const exam = session.mode === 'exam';
  if (exam && Date.now() >= session.expiresAt) return finishExam(true);

  const q = byId.get(session.ids[session.cur]);
  const sel = session.answers[session.cur];
  const answered = sel !== undefined;
  const wrong = answered && !exam && sel !== q.a;
  const last = session.cur === session.ids.length - 1;
  const answeredCount = Object.keys(session.answers).length;

  const dots = session.ids.map((id, i) => {
    const a = session.answers[i];
    let cls = '';
    if (i === session.cur) cls = exam ? 'cur exam' : (a === undefined ? 'cur' : (a === byId.get(id).a ? 'ok' : 'bad'));
    else if (a !== undefined) cls = exam ? 'done' : (a === byId.get(id).a ? 'ok' : 'bad');
    return `<button class="dot ${cls}" data-cell="${i}" aria-label="Питання ${i + 1}" ${i === session.cur ? 'aria-current="true"' : ''}>${i + 1}</button>`;
  }).join('');

  const opts = q.o.map((text, i) => {
    let cls = '', mark = '';
    if (answered) {
      if (exam) cls = i === sel ? 'sel' : '';
      else if (i === q.a) { cls = 'ok'; mark = `<span style="color:var(--ok)">${icon.checkCircle(18)}</span>`; }
      else if (i === sel) { cls = 'bad'; mark = `<span style="color:var(--bad)">${icon.xCircle(18)}</span>`; }
      else cls = 'dim';
    }
    return `<button class="opt ${cls}" data-opt="${i}" ${answered ? 'disabled' : ''}><span class="l">${L[i]}</span><span class="txt">${esc(text)}</span>${mark}</button>`;
  }).join('');

  const caption = `Питання ${session.cur + 1} з ${session.ids.length}${exam ? '' : ` · ${quizTitle()}`}`;

  view.innerHTML = `
    <div class="topbar">
      <button class="circle" data-action="quit" aria-label="${exam ? 'Перервати іспит' : 'Закрити'}">${icon.close()}</button>
      ${exam ? `<div class="grow center"><span class="timer" id="timer">${icon.clock()}<span>--:--</span></span></div>`
        : `<div class="h-center">${esc(short(quizTitle(), 40))}</div>`}
      ${starButton(q.id)}
    </div>
    <div class="q-meta">Питання ${session.cur + 1} з ${session.ids.length}${exam ? `<span>Відповідей: ${answeredCount}</span>` : ''}</div>
    <div class="dots">${dots}</div>
    <p class="qtext">${esc(q.q)}</p>
    ${imagesHtml(q, caption)}
    <div class="opts">${opts}</div>
    ${wrong ? `<div id="ai-out">${aiButtonHtml()}</div>` : ''}
    <div class="bottom-bar"><div class="inner">
      ${exam ? `<button class="circle" data-action="prev" aria-label="Попереднє питання" ${session.cur === 0 ? 'disabled' : ''}>${icon.back()}</button>
        <button class="pill soft-violet" data-action="finish">Завершити іспит</button>
        <button class="circle dark" data-action="next" aria-label="Наступне питання" ${last ? 'disabled' : ''}>${icon.next()}</button>`
      : `${clauseButton(q)}
        <button class="circle dark" data-action="${last ? 'finish' : 'next'}" aria-label="${last ? 'Завершити блок' : 'Далі'}" ${answered ? '' : 'disabled'}>${last ? icon.check(20) : icon.next()}</button>`}
    </div></div>`;

  view.querySelector('.dot[aria-current]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  view.querySelectorAll('[data-cell]').forEach(b => {
    b.onclick = () => { session.cur = Number(b.dataset.cell); saveSession(); renderQuiz(); };
  });
  view.querySelectorAll('[data-opt]').forEach(b => { b.onclick = () => answer(Number(b.dataset.opt)); });
  bindZoom();
  bindStar(q.id);
  bindClause(q);
  if (wrong) bindAi(q, sel);

  view.querySelector('[data-action="quit"]').onclick = () => {
    if (exam) {
      confirmDialog({ title: 'Перервати іспит?', text: 'Результат цієї спроби не буде збережено.', ok: 'Перервати', danger: true, iconHtml: icon.close(24) },
        () => { clearSession(); location.hash = '#/exam'; });
    } else {
      const back = session.mode === 'mistakes' ? '#/mistakes' : session.mode === 'favorites' ? '#/favorites' : session.mode === 'pdr' ? null : '#/topics';
      if (!session.subset && Object.keys(session.answers).length) {
        toast('Прогрес збережено — продовжите з того ж питання');
      } else {
        clearSession();
      }
      if (back) location.hash = back; else goBack('#/search');
    }
  };
  view.querySelector('[data-action="next"]')?.addEventListener('click', () => {
    session.cur = Math.min(session.cur + 1, session.ids.length - 1);
    saveSession();
    renderQuiz();
    scrollTo(0, 0);
  });
  view.querySelector('[data-action="prev"]')?.addEventListener('click', () => {
    session.cur = Math.max(0, session.cur - 1);
    saveSession();
    renderQuiz();
    scrollTo(0, 0);
  });
  view.querySelector('[data-action="finish"]')?.addEventListener('click', () => {
    if (!exam) return finishTraining();
    const missing = session.ids.length - Object.keys(session.answers).length;
    if (missing > 0) {
      confirmDialog({ title: 'Завершити іспит?', text: 'У вас залишилися запитання без відповіді. Завершити тест?', ok: 'Завершити', iconHtml: icon.info(24) },
        () => finishExam(false));
    } else {
      finishExam(false);
    }
  });

  if (exam) {
    const tick = () => {
      if (!session || session.mode !== 'exam') { clearInterval(timerHandle); return; }
      const left = Math.max(0, Math.round((session.expiresAt - Date.now()) / 1000));
      const el = document.getElementById('timer');
      if (el) { el.lastElementChild.textContent = mmss(left); el.classList.toggle('low', left < 120); }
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
  return from;
}

function answer(i) {
  if (session.answers[session.cur] !== undefined) return;
  session.answers[session.cur] = i;
  const q = byId.get(session.ids[session.cur]);
  if (session.mode !== 'exam') store.recordAnswer(q.id, i, i === q.a);
  saveSession();
  renderQuiz();
  if (session.mode === 'exam' && Object.keys(session.answers).length < session.ids.length) {
    setTimeout(() => {
      if (!session || session.mode !== 'exam') return;
      session.cur = nextUnanswered(session.cur);
      saveSession();
      renderQuiz();
      scrollTo(0, 0);
    }, 350);
  }
}

function finishTraining() {
  const results = session.ids.map((id, i) => ({ id, s: session.answers[i], ok: session.answers[i] === byId.get(id).a }));
  sessionStorage.setItem('pdrtests:last', JSON.stringify({
    mode: session.mode, topicId: session.topicId, subset: !!session.subset, title: session.title, ids: session.ids, results,
    seconds: Math.round((Date.now() - session.startedAt) / 1000),
  }));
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

// ---------- Підсумок блоку (Figma 25:614) ----------
function renderBlockResult() {
  setTabs(null);
  let last;
  try { last = JSON.parse(sessionStorage.getItem('pdrtests:last')); } catch { last = null; }
  if (!last) return (location.hash = '#/');
  const ok = last.results.filter(r => r.ok).length;
  const wrong = last.results.filter(r => !r.ok && r.s !== undefined && r.s !== null);
  const label = last.mode === 'mistakes' ? 'Мої помилки' : last.mode === 'favorites' ? 'Обране' : last.mode === 'pdr' ? last.title : topicName(last.topicId);
  const st = last.topicId ? topicStats(last.topicId) : null;
  const wholeTopic = last.mode === 'train' && !last.subset;
  view.innerHTML = `
    <div class="topbar"><span class="ghost"></span><div class="h-center">${wholeTopic ? 'Підсумок теми' : 'Підсумок тренування'}</div>
      <a class="circle" href="#/" aria-label="На головну">${icon.home(20)}</a></div>
    <div class="hero violet">
      <span class="chip-tag lime">${esc(short(label, 36))}</span>
      <p style="font:700 44px/1 var(--display);margin-top:8px">${ok}<span style="font-size:20px;color:#BDBDBD"> / ${last.results.length}</span></p>
      <p class="sub" style="color:#fff;margin-top:6px">правильних відповідей${wholeTopic ? ' у темі' : ''}</p>
      <div class="tiles">
        <div class="tile"><b>${wrong.length}</b><span>${plural(wrong.length, 'помилка', 'помилки', 'помилок')}</span></div>
        <div class="tile"><b>${st ? st.percent : pct(ok, last.results.length)}%</b><span>${st ? 'засвоєння теми' : 'результат'}</span></div>
        <div class="tile"><b>${Math.max(1, Math.round(last.seconds / 60))} хв</b><span>тривалість</span></div>
      </div>
    </div>
    ${wrong.length ? `<p class="section-title">Помилки (${wrong.length})</p><div class="stack">${wrong.map(r => `
      <a class="card row" href="#/q/${encodeURIComponent(r.id)}?s=${r.s}"><span style="color:var(--bad)">${icon.xCircle(18)}</span>
        <span class="grow small" style="font-weight:600">${esc(short(byId.get(r.id).q, 120))}</span></a>`).join('')}</div>`
      : `<div class="card center" style="margin-top:16px;padding:24px"><span style="color:var(--ok)">${icon.checkCircle(36)}</span><p class="title-l" style="font-size:18px;margin-top:8px">Жодної помилки!</p></div>`}
    <div class="bottom-bar"><div class="inner">
      <a class="pill" href="${{ train: '#/topics', favorites: '#/favorites', mistakes: '#/mistakes', pdr: '#/search' }[last.mode]}">${last.mode === 'train' ? 'До тем' : last.mode === 'pdr' ? 'До ПДР' : 'Назад'}</a>
      <button class="pill lime" data-action="again">${icon.refresh()} ${last.mode === 'train' && wrong.length ? `Повторити помилки (${wrong.length})` : 'Пройти заново'}</button>
    </div></div>`;
  view.querySelector('[data-action="again"]').onclick = () => {
    if (last.mode === 'train') {
      if (wrong.length) startSession('train', wrong.map(r => r.id), { topicId: last.topicId, subset: true });
      else startTopic(last.topicId, { restart: true });
    }
    else if (last.mode === 'mistakes') { if (mistakeIds().length) startMistakes(); else startSession('mistakes', shuffle(last.ids)); }
    else if (last.mode === 'pdr') startSession('pdr', shuffle(last.ids), { title: last.title });
    else startFavorites();
  };
}

// ---------- Результат іспиту (Figma 27:857, 27:929) ----------
function renderExamResult(index) {
  setTabs(null);
  const e = store.get().exams[index];
  if (!e) return (location.hash = '#/');
  const bad = e.questions.filter(r => byId.has(r.id) && r.s !== byId.get(r.id).a);
  view.innerHTML = `
    <div class="topbar"><button class="circle" data-action="back" aria-label="Назад">${icon.back()}</button>
      <div class="h-center">Результат іспиту</div><span class="ghost"></span></div>
    <div class="stack">
      ${e.timeUp ? `<div class="notice">${icon.clock()}<span>Час вичерпано!</span></div>` : ''}
      <div class="hero ${e.passed ? 'pass' : 'fail'}">
        <div class="row">
          <span class="icon-sq ${e.passed ? 'lime' : 'redfill'}" style="width:46px;height:46px;border-radius:14px">${e.passed ? icon.trophy(22) : icon.x(20)}</span>
          <span><b style="font:700 18px/1.15 var(--display);display:block">${e.passed ? 'ІСПИТ СКЛАДЕНО' : 'ІСПИТ НЕ СКЛАДЕНО'}</b>
          <span class="sub">${fmtDate(e.at)} · кат. ${esc(e.category)}</span></span>
        </div>
        <div class="tiles">
          <div class="tile"><b>${e.correct}</b><span>правильно</span></div>
          <div class="tile"><b>${e.total - e.correct}</b><span>${plural(e.total - e.correct, 'помилка', 'помилки', 'помилок')}</span></div>
          <div class="tile"><b>${mmss(e.seconds)}</b><span>витрачено</span></div>
        </div>
      </div>
      ${bad.length ? `<p class="section-title" style="margin-top:12px">Помилки (${bad.length})</p>${bad.map(r => {
        const q = byId.get(r.id);
        return `<a class="card" href="#/q/${encodeURIComponent(r.id)}?s=${r.s}">
          <p style="font-weight:600;font-size:14px">${esc(short(q.q, 140))}</p>
          ${r.s >= 0 ? `<p class="ans-line bad">${icon.xCircle(14)}${L[r.s]} · ${esc(short(q.o[r.s], 60))}</p>`
            : `<p class="ans-line none">${icon.info(14)}Без відповіді</p>`}
          <p class="ans-line ok">${icon.checkCircle(14)}${L[q.a]} · ${esc(short(q.o[q.a], 60))}</p></a>`;
      }).join('')}`
      : `<div class="card center" style="padding:28px"><span style="color:var(--ok)">${icon.checkCircle(44)}</span><p class="title-l" style="font-size:19px;margin-top:10px">Жодної помилки!</p></div>`}
    </div>
    <div class="bottom-bar"><div class="inner">
      <a class="circle" href="#/" aria-label="На головну">${icon.home(20)}</a>
      <button class="pill lime" data-action="again">${icon.refresh()} Пройти ще раз</button>
    </div></div>`;
  view.querySelector('[data-action="back"]').onclick = () => { location.hash = '#/exam'; };
  view.querySelector('[data-action="again"]').onclick = startExam;
}

// ---------- Розбір питання (Figma 41:868) ----------
function renderReview(id, sel) {
  setTabs(null);
  const q = byId.get(id);
  if (!q) return (location.hash = '#/');
  const answered = sel !== null && sel >= 0;
  const wrong = answered && sel !== q.a;
  const opts = q.o.map((text, i) => {
    let cls = sel === null ? '' : 'dim', mark = '';
    if (i === q.a) { cls = 'ok'; mark = `<span style="color:var(--ok)">${icon.checkCircle(18)}</span>`; }
    else if (i === sel) { cls = 'bad'; mark = `<span style="color:var(--bad)">${icon.xCircle(18)}</span>`; }
    return `<div class="opt ${cls}"><span class="l">${L[i]}</span><span class="txt">${esc(text)}</span>${mark}</div>`;
  }).join('');
  view.innerHTML = `
    <div class="topbar"><button class="circle" data-action="back" aria-label="Назад">${icon.back()}</button>
      <div class="h-center">${esc(short(topicName(q.t), 34))}<small>Питання ${q.n} · розділ ${esc(topicById.get(q.t).code)}</small></div>
      ${starButton(q.id)}</div>
    <span class="official">${icon.checkCircle(12)} Офіційна база МВС</span>
    <p class="qtext">${esc(q.q)}</p>
    ${imagesHtml(q, short(topicName(q.t), 40))}
    <div class="opts">${opts}</div>
    ${sel === -1 ? `<p class="ans-line none" style="margin-top:10px">${icon.info(14)}На іспиті ви не відповіли на це питання</p>` : ''}
    <div id="ai-out">${wrong || sel === -1 ? aiButtonHtml() : ''}</div>
    <div class="bottom-bar"><div class="inner">
      ${clauseButton(q)}
      <button class="circle dark" data-action="back2" aria-label="Назад">${icon.back()}</button>
    </div></div>`;
  view.querySelector('[data-action="back"]').onclick = () => goBack();
  view.querySelector('[data-action="back2"]').onclick = () => goBack();
  bindZoom();
  bindStar(q.id);
  bindClause(q);
  if (wrong || sel === -1) bindAi(q, answered ? sel : -1);
}

// ---------- clause sheet (Figma 25:510) ----------
function bindClause(q) {
  view.querySelector('[data-action="clause"]')?.addEventListener('click', () => {
    const c = ai.clauseInfo(q);
    openSheet(`<div class="stack" style="gap:14px">${c.items.map(it => `
      <div class="row" style="align-items:flex-start"><span class="icon-sq violet" style="width:42px;height:42px">${icon.doc(20)}</span>
        <span class="grow"><b style="font:700 20px/1.15 var(--display);display:block">${esc(cap(it.label))}</b>
        <span class="small muted">${esc(sectionLine(it.section))}${it.term ? ` · «${esc(it.term)}»` : ''}</span></span></div>
      ${signsHtml(it.img, true)}
      <p class="clause-text">${esc(it.text)}</p>`).join('<hr style="border:0;border-top:1px solid var(--border);width:100%;margin:0">')}
      <button class="pill dark block" data-close>Повернутися до питання</button></div>`);
  });
}

// ---------- AI (Figma 22:496, 25:360, 25:434) ----------
const aiButtonHtml = () => `<button class="ai-btn" data-action="explain"><span class="wand">${icon.wand(16)}</span><span class="grow">Пояснити з AI</span><span class="circle" style="width:34px;height:34px">${icon.arrow(16)}</span></button>`;

function bindAi(q, sel) {
  const btn = view.querySelector('[data-action="explain"]');
  if (!btn) return;
  const cached = ai.cachedExplanation(q, sel);
  if (cached) {
    showAi(q, sel, { text: cached.text, clause: ai.clauseInfo(q), fallback: false });
    return;
  }
  btn.onclick = () => runExplain(q, sel);
}

async function runExplain(q, sel, force = false) {
  const out = document.getElementById('ai-out');
  out.innerHTML = `<div class="ai-card"><div class="ai-head"><span class="wand">${icon.wand(16)}</span>AI-помічник</div>
    <div class="skeleton"></div><div class="skeleton" style="width:80%"></div><div class="skeleton" style="width:55%"></div>
    <p class="row xs muted" style="gap:6px;margin-top:10px">${icon.clock(14)} Готуємо пояснення…</p></div>`;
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
    const toSettings = ['no_key', 'invalid_key', 'model', 'quota'].includes(res.reason);
    const head = res.reason === 'no_clause' ? 'Пояснення без AI' : res.reason === 'no_key' ? 'AI-помічник не налаштований' : 'AI-помічник тимчасово недоступний';
    out.innerHTML = `<div class="card" style="margin-top:10px">
      <div class="ai-head" style="margin-bottom:6px"><span style="color:var(--star)">${icon.alert(22)}</span>${head}</div>
      <p class="small muted">${esc(reason)}</p>
      ${res.clause ? `<div class="clause-box"><div class="cl-title">${icon.doc(14)} ${esc(cap(res.clause.label))}</div>${esc(res.clause.items.map(i => i.text).join('\n\n'))}</div>` : ''}
      <div class="row" style="justify-content:center;margin-top:14px;flex-wrap:wrap">
        ${retry ? `<button class="pill dark sm" data-action="retry">${icon.refresh(16)} Спробувати знову</button>` : ''}
        ${toSettings ? `<a class="pill gray sm" href="#/settings">${icon.key(16)} Налаштування AI</a>` : ''}
      </div></div>`;
    out.querySelector('[data-action="retry"]')?.addEventListener('click', () => runExplain(q, sel, true));
    return;
  }
  out.innerHTML = `<div class="ai-card">
    <div class="ai-head"><span class="wand">${icon.wand(16)}</span>AI-помічник</div>
    <p class="ai-text">${richText(res.text)}</p>
    <div class="chat">${chat.map(m => `<div class="bubble ${m.user ? 'user' : 'ai'}">${m.user ? esc(m.text) : richText(m.text)}</div>`).join('')}</div>
    <form class="ask" autocomplete="off">
      <input name="q" placeholder="Запитати AI про це питання…" maxlength="500" enterkeyhint="send" aria-label="Запитання до AI">
      <button class="circle dark" aria-label="Надіслати">${icon.send()}</button>
    </form>
    <p class="xs muted" style="margin-top:8px">AI може помилятися — звіряйтеся з текстом пункту ПДР.</p>
  </div>`;
  out.querySelector('.ask').onsubmit = async e => {
    e.preventDefault();
    const input = e.target.q;
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    const box = out.querySelector('.chat');
    box.insertAdjacentHTML('beforeend', `<div class="bubble user">${esc(text)}</div><div class="bubble ai" id="typing"><span class="spinner"></span></div>`);
    const answerRes = await ai.askAboutQuestion(q, sel, text, chat, res.text);
    const reply = answerRes.text || `Пояснення тимчасово недоступне. ${ai.FAILURE_TEXT[answerRes.reason] || ''}`;
    showAi(q, sel, res, [...chat, { user: true, text }, { user: false, text: reply }]);
    document.querySelector('.ask input')?.focus();
  };
}

// ---------- full-screen image (Figma 25:572) ----------
function bindZoom() {
  view.querySelectorAll('[data-zoom]').forEach(el => {
    el.onclick = () => openSheet(`<button class="circle close" data-close aria-label="Закрити">${icon.close()}</button>
      <img src="${imageUrl(el.dataset.zoom)}" alt=""><p>${esc(el.dataset.caption || '')}</p>`, 'viewer');
  });
}

// ---------- Пошук у ПДР і перегляд за розділами (Figma 26:652, 26:699; X-07) ----------
const APOS = /['’ʼ`]/g;
const escRe = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clauseLabel = n => {
  const def = /^(\d+(?:\.\d+)*)\.(\p{L}.*)$/u.exec(n);
  if (def) return `п. ${n.startsWith('1.') ? '1.10' : def[1]} · ${def[2]}`;
  return /^\d/.test(n) ? `п. ${n}` : n;
};
/** Clause text without the leading number that duplicates the chip («14.2. Перед…» → «Перед…»). */
const clauseBody = (n, x) => (/^\d/.test(n) ? x.replace(/^\s*\d+(?:\.\d+)*\.?\s*/, '') : x);
const sectionShort = t => { const m = /^(\d+)\.\s*(.*)$/.exec(t); return m ? `Розділ ${m[1]} · ${m[2]}` : t; };
const pointsWord = n => `${n} ${plural(n, 'пункт', 'пункти', 'пунктів')}`;

/** A loose Ukrainian stem so «обгін» also finds «обгону», «обгоном». */
function stemPattern(word) {
  const w = word.toLowerCase().replace(APOS, "'");
  let st = w.length > 4 ? w.replace(/[аеєиіїоуюяьй]+$/u, '') : w;
  if (st.length < 3) st = w;
  let pat = escRe(st).replace(/'/g, "['’ʼ`]");
  const k = pat.lastIndexOf('і');
  if (st.length >= 4 && k > 0 && k >= pat.length - 3) pat = `${pat.slice(0, k)}[іое]${pat.slice(k + 1)}`;
  return pat;
}

function searchPdr(pdr, query) {
  const q = query.trim();
  const num = /^(?:п\.?|пп\.?|пункт|знак|розмітка)?\s*(\d+(?:\.\d+)*)\.?$/iu.exec(q);
  if (num) {
    const n = num[1];
    return { words: [], hits: pdr.all.filter(c => {
      const cn = (c.n.match(/\d+(?:\.\d+)*/) || [''])[0];
      return cn === n || cn.startsWith(`${n}.`);
    }) };
  }
  const words = q.split(/[\s,.;:!?«»"()]+/u).filter(w => w.length >= 2);
  const res = words.map(w => new RegExp(`(^|[^\\p{L}])(${stemPattern(w)})`, 'iu'));
  const hits = pdr.all.filter(c => res.every(re => re.test(c.x)));
  hits.sort((a, b) => (/^\d/.test(b.n) - /^\d/.test(a.n)) || 0);
  return { words, hits };
}

function highlight(text, words) {
  if (!words.length) return esc(text);
  const re = new RegExp(`(^|[^\\p{L}])((?:${words.map(stemPattern).join('|')})\\p{L}*)`, 'giu');
  let out = '', last = 0;
  for (const m of text.matchAll(re)) {
    const start = m.index + m[1].length;
    out += esc(text.slice(last, start)) + `<mark>${esc(m[2])}</mark>`;
    last = start + m[2].length;
  }
  return out + esc(text.slice(last));
}

function clauseCard(c, pdr, words = []) {
  const qs = (c.q || []).filter(id => byId.has(id)).length;
  const example = c.img?.length ? null : illustratedQuestions(c)[0];
  return `<button class="card" data-clause="${c.si}:${c.ci}">
    <div class="cl-head"><span class="cl-chip">${esc(clauseLabel(c.n))}</span><span class="sec">${esc(sectionShort(pdr.sections[c.si].t))}</span></div>
    ${signsHtml(c.img)}
    ${example ? `<img class="cl-pic" src="${esc(imageUrl(example.i[0]))}" alt="Ілюстрація з тестового питання" loading="lazy" onerror="this.remove()">` : ''}
    <p class="cl-text">${highlight(short(clauseBody(c.n, c.x), 420), words)}</p>
    ${qs ? `<span class="cl-qs">${icon.checkCircle(14)} ${questionsCount(qs)} з тестів</span>` : ''}
  </button>`;
}

function bindClauseCards(pdr) {
  view.querySelectorAll('[data-clause]').forEach(b => b.onclick = () => {
    const [si, ci] = b.dataset.clause.split(':').map(Number);
    openClauseSheet(pdr, si, ci);
  });
}

/** Full clause with its section and the test questions linked to it (theory → practice). */
function openClauseSheet(pdr, si, ci) {
  const c = pdr.sections[si].c[ci];
  const ids = (c.q || []).filter(id => byId.has(id));
  const title = clauseLabel(c.n);
  const examples = illustratedQuestions(c).slice(0, 3);
  openSheet(`<div class="stack" style="gap:14px">
    <div class="row" style="align-items:flex-start"><span class="icon-sq violet" style="width:42px;height:42px">${icon.doc(20)}</span>
      <span class="grow"><b style="font:700 20px/1.15 var(--display);display:block">${esc(title.replace(/^п\. /, 'Пункт '))}</b>
      <span class="small muted">${esc(sectionShort(pdr.sections[si].t))}</span></span></div>
    ${signsHtml(c.img, true)}
    <p class="clause-text">${esc(clauseBody(c.n, c.x))}</p>
    ${examples.length ? `<b style="font-size:14px">Ілюстрації з тестів</b>${examples.map(q => `<figure class="cl-fig">
      <img src="${esc(imageUrl(q.i[0]))}" alt="Ілюстрація до питання" loading="lazy"><figcaption class="small muted">${esc(q.q)}</figcaption></figure>`).join('')}` : ''}
    ${ids.length ? `<div class="card" style="background:var(--muted-surface);box-shadow:none">
        <b style="font-size:14px">Питання з тестів до цього пункту: ${ids.length}</b>
        <p class="small muted" style="margin-top:4px">${esc(short(byId.get(ids[0]).q, 120))}</p></div>
      <button class="pill lime block" id="train-clause">${icon.refresh()} Тренувати ${questionsCount(ids.length)}</button>` : ''}
    <a class="pill gray block" href="#/pdr/${si}" data-close>Увесь розділ</a>
    <button class="pill dark block" data-close>Закрити</button></div>`);
  document.getElementById('train-clause')?.addEventListener('click', () => {
    closeSheet();
    const name = title.replace(/^п\. /, 'Пункт ');
    if (session?.mode === 'pdr' && session.title === name) { location.hash = '#/quiz'; return; }
    startSession('pdr', shuffle(ids), { title: name });
  });
}

function renderSearch(query) {
  setTabs(null);
  view.innerHTML = `
    <div class="topbar"><button class="circle" data-action="back" aria-label="Назад">${icon.back()}</button>
      <div class="h-center">Пошук у ПДР</div><span class="ghost"></span></div>
    <label class="search-box">${icon.search()}
      <input type="search" id="q" placeholder="Слово або номер пункту" value="${esc(query)}" autocomplete="off" enterkeyhint="search" aria-label="Пошук у ПДР">
      <button class="clear" data-action="clear" aria-label="Очистити" ${query ? '' : 'hidden'}>${icon.x(12)}</button></label>
    <div id="results"><div class="loading">Завантажуємо текст Правил…</div></div>`;
  view.querySelector('[data-action="back"]').onclick = () => goBack();
  const input = view.querySelector('#q');
  const results = view.querySelector('#results');
  const clear = view.querySelector('[data-action="clear"]');

  loadPdr().then(pdr => {
    const run = () => {
      const q = input.value.trim();
      clear.hidden = !q;
      history.replaceState(null, '', q ? `#/search?q=${encodeURIComponent(q)}` : '#/search');
      if (!q) {
        results.innerHTML = `<p class="found">Розділи Правил дорожнього руху</p><div class="stack">${pdr.sections.map((sec, i) => {
          const m = /^(\d+)\.\s*(.*)$/.exec(sec.t);
          return `<a class="card row" href="#/pdr/${i}"><span class="sec-num">${m ? m[1] : icon.doc(18)}</span>
            <span class="grow"><b style="font-size:14px;display:block">${esc(m ? m[2] : sec.t)}</b><span class="small muted">${pointsWord(sec.c.length)}</span></span>
            <span class="chev">${icon.next(18)}</span></a>`;
        }).join('')}</div>
        <p class="xs muted center" style="margin-top:16px">Зображення — офіційні дорожні знаки й розмітка та ілюстрації з офіційної бази питань.</p>`;
        return;
      }
      const isNum = /\d/.test(q);
      if (!isNum && q.replace(/\s/g, '').length < 3) {
        results.innerHTML = '<p class="found">Введіть щонайменше 3 символи</p>';
        return;
      }
      const { words, hits } = searchPdr(pdr, q);
      if (!hits.length) {
        results.innerHTML = `<div class="empty-state" style="padding-top:70px"><div class="big-circle">${icon.search(36)}</div><h2>Нічого не знайдено</h2>
          <p class="small muted" style="font-weight:500">Спробуйте інше слово або номер пункту, наприклад «14.2».</p></div>`;
        return;
      }
      const shown = hits.slice(0, 60);
      results.innerHTML = `<p class="found">Знайдено ${pointsWord(hits.length)}${hits.length > shown.length ? ` · показано ${shown.length}` : ''}</p>
        <div class="stack">${shown.map(c => clauseCard(c, pdr, words)).join('')}</div>`;
      bindClauseCards(pdr);
    };
    let t;
    input.oninput = () => { clearTimeout(t); t = setTimeout(run, 180); };
    input.onkeydown = e => { if (e.key === 'Enter') { input.blur(); run(); } };
    clear.onclick = e => { e.preventDefault(); input.value = ''; run(); input.focus(); };
    run();
  }).catch(() => {
    results.innerHTML = '<div class="empty-state"><h2>Немає зв\'язку</h2><p class="muted">Не вдалося завантажити текст Правил. Перевірте інтернет.</p></div>';
  });
  if (!query) setTimeout(() => input.focus({ preventScroll: true }), 50);
}

function renderSection(si) {
  setTabs(null);
  view.innerHTML = '<div class="loading">Завантажуємо текст Правил…</div>';
  loadPdr().then(pdr => {
    const sec = pdr.sections[si];
    if (!sec) { location.hash = '#/search'; return; }
    const m = /^(\d+)\.\s*(.*)$/.exec(sec.t);
    view.innerHTML = `
      <div class="topbar"><button class="circle" data-action="back" aria-label="Назад">${icon.back()}</button>
        <div class="h-center">${esc(short(m ? m[2] : sec.t, 40))}<small>${m ? `Розділ ${m[1]} · ` : ''}${pointsWord(sec.c.length)}</small></div>
        <a class="circle" href="#/search" aria-label="Пошук у ПДР">${icon.search()}</a></div>
      <div class="stack">${sec.c.map((c, ci) => clauseCard({ ...c, si, ci }, pdr)).join('')}</div>
      <div class="row" style="margin-top:16px">
        ${si > 0 ? `<a class="pill grow" href="#/pdr/${si - 1}">${icon.back(18)} Попередній</a>` : '<span class="grow"></span>'}
        ${si < pdr.sections.length - 1 ? `<a class="pill dark grow" href="#/pdr/${si + 1}">Наступний ${icon.next(18)}</a>` : '<span class="grow"></span>'}
      </div>`;
    view.querySelector('[data-action="back"]').onclick = () => goBack('#/search');
    bindClauseCards(pdr);
    scrollTo(0, 0);
  }).catch(() => {
    view.innerHTML = '<div class="empty-state"><h2>Немає зв\'язку</h2><p class="muted">Не вдалося завантажити текст Правил.</p></div>';
  });
}

// ---------- Налаштування ----------
function renderSettings() {
  setTabs(null);
  const s = store.get();
  view.innerHTML = `
    <div class="topbar"><button class="circle" data-action="back" aria-label="Назад">${icon.back()}</button>
      <div class="h-center">Налаштування</div><span class="ghost"></span></div>

    <p class="group-label">Категорія посвідчення</p>
    <div class="card"><div class="seg" style="margin-top:0">${CATEGORIES.map(c => `<button class="${c === s.category ? 'on' : ''}" data-cat="${c}">${c}</button>`).join('')}</div>
      <p class="hint">Від категорії залежать теми, «Мої помилки» і білет пробного іспиту.</p></div>

    <p class="group-label">Авторизація AI</p>
    <div class="card">
      <div class="row"><span class="wand">${icon.wand(16)}</span><span class="grow"><b>AI-помічник</b>
        <span class="small muted" style="display:block">${s.ai.key ? `Ключ ${ai.provider(s.ai.key) === 'openai' ? 'OpenAI' : 'Gemini'} збережено` : 'Ключ не додано'}</span></span></div>
      <div class="field"><label for="key">API-ключ Gemini або OpenAI</label>
        <input class="input" id="key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="AIza… або sk-…" value="${esc(s.ai.key)}"></div>
      <div class="field"><label for="model">Модель AI</label>
        <select class="input" id="model">${ai.MODELS.map(([id, name]) => `<option value="${id}" ${id === s.ai.model ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></div>
      <p class="hint">Безкоштовний ключ Gemini: aistudio.google.com/apikey. Ключ зберігається лише в цьому браузері й надсилається тільки до Google або OpenAI разом із запитом.</p>
      <div class="row" style="margin-top:12px">
        <button class="pill lime grow" data-action="save-key">Зберегти</button>
        <button class="pill gray grow" data-action="test-key">Перевірити</button>
      </div>
      ${s.ai.key ? '<button class="pill block" style="margin-top:8px;color:var(--bad)" data-action="clear-key">Очистити ключ</button>' : ''}
      <p id="key-status" class="small" style="margin-top:8px"></p>
    </div>

    <p class="group-label">Оформлення</p>
    <div class="card"><div class="seg" style="margin-top:0">${[['light', 'Світла'], ['dark', 'Темна']].map(([id, n]) => `<button class="${id === s.theme ? 'on' : ''}" data-theme="${id}">${n}</button>`).join('')}</div></div>

    <p class="group-label">Дані</p>
    <div class="card menu">
      <button class="menu-row" data-action="cache-images"><span class="icon-sq gray">${icon.image()}</span>
        <span class="grow"><b>Завантажити всі зображення</b><span id="cache-status">~32 МБ, щоб працювати без інтернету</span></span></button>
      <button class="menu-row" data-action="export"><span class="icon-sq gray">${icon.upload()}</span>
        <span class="grow"><b>Експорт прогресу</b><span>Файл JSON — для перенесення чи резервної копії</span></span></button>
      <label class="menu-row" style="cursor:pointer"><span class="icon-sq gray">${icon.download()}</span>
        <span class="grow"><b>Імпорт прогресу</b><span>Відновити з файлу JSON</span></span>
        <input type="file" accept="application/json,.json" hidden id="import"></label>
      <button class="menu-row danger" data-action="reset"><span class="icon-sq red">${icon.refresh()}</span>
        <span class="grow"><b>Скинути статистику</b></span><span class="chev">${icon.next(18)}</span></button>
    </div>
    <p class="xs muted center" style="margin-top:18px">Офіційна база ГСЦ МВС: 2332 питання, 65 тем · текст ПДР (постанова КМУ № 1306)<br>Вебверсія командного проєкту PDRTests</p>`;

  view.querySelector('[data-action="back"]').onclick = () => goBack();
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
  view.querySelector('[data-action="save-key"]').onclick = () => { saveKey(); toast('Збережено'); renderSettings(); };
  view.querySelector('[data-action="test-key"]').onclick = async () => {
    if (!saveKey()) { status.textContent = 'Спершу введіть ключ.'; return; }
    status.innerHTML = '<span class="spinner"></span> Перевіряємо…';
    status.style.color = '';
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
  view.querySelector('[data-action="reset"]').onclick = () => confirmDialog({
    title: 'Скинути статистику?',
    text: 'Відсотки за темами, «Мої помилки» та історія пробних іспитів обнуляться. «Обране» й пояснення AI збережуться.',
    ok: 'Скинути', danger: true, iconHtml: icon.refresh(24),
  }, () => { store.resetStats(); clearSession(); toast('Статистику скинуто'); });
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
  let signs;
  try {
    signs = signNames(await loadPdr());
  } catch {
    status.textContent = 'Немає зв\'язку. Перевірте інтернет і спробуйте ще раз.';
    return;
  }
  const names = [...new Set(base.questions.flatMap(q => q.i || []))].map(imageUrl).concat(signs.map(signImageUrl));
  const cache = await caches.open('pdrtests-images');
  let done = 0, failed = 0;
  const queue = [...names];
  const worker = async () => {
    while (queue.length) {
      const url = new URL(queue.shift(), location.href).href;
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
    view.innerHTML = '<div class="empty-state"><h2>Немає зв\'язку</h2><p class="muted">Не вдалося завантажити базу питань. Перевірте інтернет і оновіть сторінку.</p></div>';
    return;
  }
  loadSession();
  addEventListener('hashchange', route);
  route();
}

start();
