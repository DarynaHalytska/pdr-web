// Local state kept in this browser only (localStorage). Nothing is sent anywhere except AI requests to the
// provider of the user's own key.
const KEY = 'pdrtests:v1';

const defaults = () => ({
  category: 'B',
  theme: 'light',
  ai: { key: '', model: 'gemini-3.5-flash-lite' },
  // progress[questionId] = { ok: bool (last answer), n: attempts, t: last answered (ms), s: last selected option index }
  progress: {},
  exams: [],          // { at, category, correct, total, passed, seconds, timeUp, questions: [{id, s}] }
  favorites: {},      // questionId -> starred at (ms); kept when statistics are reset (S3-07.2)
  aiCache: {},        // "questionId|selected" -> { text, clause, at }
});

let state = load();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaults();
    const st = { ...defaults(), ...JSON.parse(raw) };
    if (st.theme !== 'dark') st.theme = 'light'; // «Як у системі» was removed: light is the default
    return st;
  } catch {
    return defaults();
  }
}

export function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Storage full or unavailable (private mode): keep working in memory.
  }
}

export function get() { return state; }

export function update(fn) {
  fn(state);
  save();
}

export function recordAnswer(questionId, selected, ok) {
  update(s => {
    const p = s.progress[questionId] || { n: 0 };
    p.ok = ok;
    p.n += 1;
    p.t = Date.now();
    p.s = selected;
    s.progress[questionId] = p;
  });
}

export function cacheAi(id, selected, value) {
  update(s => {
    s.aiCache[`${id}|${selected}`] = { ...value, at: Date.now() };
    const keys = Object.keys(s.aiCache);
    if (keys.length > 400) {
      keys.sort((a, b) => s.aiCache[a].at - s.aiCache[b].at)
        .slice(0, keys.length - 400)
        .forEach(k => delete s.aiCache[k]);
    }
  });
}

export function cachedAi(id, selected) {
  return state.aiCache[`${id}|${selected}`] || null;
}

export function isFavorite(id) {
  return !!state.favorites[id];
}

export function toggleFavorite(id) {
  let on = false;
  update(s => {
    if (s.favorites[id]) delete s.favorites[id];
    else { s.favorites[id] = Date.now(); on = true; }
  });
  return on;
}

export function resetStats() {
  update(s => {
    s.progress = {};
    s.exams = [];
  });
}

export function exportJson() {
  const { ai, aiCache, ...rest } = state; // never export the AI key
  return JSON.stringify({ app: 'pdrtests-web', exportedAt: new Date().toISOString(), ...rest }, null, 1);
}

export function importJson(text) {
  const data = JSON.parse(text);
  if (!data || typeof data !== 'object' || typeof data.progress !== 'object') {
    throw new Error('bad file');
  }
  update(s => {
    s.progress = data.progress || {};
    s.exams = Array.isArray(data.exams) ? data.exams : [];
    if (data.favorites && typeof data.favorites === 'object') s.favorites = data.favorites;
    if (['A', 'B', 'C', 'D'].includes(data.category)) s.category = data.category;
  });
}
