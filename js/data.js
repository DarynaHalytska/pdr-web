// Question base and exam rules. Ticket structure and category topics are ported from PDRTests
// (ExamTicketBlueprints, ADR-0017, ADR-0018); topic ids are positions in the official base.

export let base = null;      // { topics, questions, clauses }
export let byId = new Map(); // questionId -> question
export let topicById = new Map();

let dataVersion = '';
let pdrPromise = null;

/** Full text of the rules by sections, loaded on first use of «Пошук у ПДР». */
export function loadPdr() {
  pdrPromise ??= fetch(`data/pdr.json${dataVersion ? `?v=${dataVersion}` : ''}`)
    .then(r => { if (!r.ok) throw new Error(`pdr.json ${r.status}`); return r.json(); })
    .then(pdr => {
      pdr.all = pdr.sections.flatMap((sec, si) => sec.c.map((c, ci) => ({ ...c, si, ci })));
      return pdr;
    })
    .catch(e => { pdrPromise = null; throw e; });
  return pdrPromise;
}

export async function loadBase() {
  let version = '';
  try {
    version = (await (await fetch('data/version.json', { cache: 'no-cache' })).json()).version;
  } catch {
    // Offline: the service worker serves the cached base.
  }
  dataVersion = version;
  const res = await fetch(`data/base.json${version ? `?v=${version}` : ''}`);
  if (!res.ok) throw new Error(`base.json ${res.status}`);
  base = await res.json();
  byId = new Map(base.questions.map(q => [q.id, q]));
  topicById = new Map(base.topics.map(t => [t.id, t]));
  const byTopic = new Map();
  for (const q of base.questions) {
    if (!byTopic.has(q.t)) byTopic.set(q.t, []);
    byTopic.get(q.t).push(q);
  }
  for (const list of byTopic.values()) list.sort((a, b) => a.n - b.n);
  base.byTopic = byTopic;
  return base;
}

export const EXAM_QUESTIONS = 20;
export const EXAM_SECONDS = 20 * 60;
export const MAX_MISTAKES = 2;
export const BLOCK_SIZE = 10;

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const COMMON_RULES = [...range(1, 36), 38, 41];
const COMMON_SAFETY = [37, 40];
const FIRST_AID = [39];
const FIRST_ADDITIONAL = { A: 42, B: 46, C: 50, D: 54 };

export const CATEGORIES = ['A', 'B', 'C', 'D'];

export function blueprint(category) {
  const g = FIRST_ADDITIONAL[category] ?? FIRST_ADDITIONAL.B;
  return [
    { name: 'Правила дорожнього руху', quota: 10, topics: new Set([...COMMON_RULES, g, g + 2]) },
    { name: 'Основи безпеки руху', quota: 4, topics: new Set([...COMMON_SAFETY, g + 3]) },
    { name: 'Будова та експлуатація ТЗ', quota: 4, topics: new Set([g + 1]) },
    { name: 'Домедична допомога', quota: 2, topics: new Set(FIRST_AID) },
  ];
}

export function categoryTopics(category) {
  const ids = new Set();
  for (const block of blueprint(category)) block.topics.forEach(id => ids.add(id));
  return base.topics.filter(t => ids.has(t.id) && base.byTopic.has(t.id));
}

export function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Mock exam ticket (S6-01): each section takes its quota at random; a short section is topped up from the others. */
export function buildTicket(category) {
  const bp = blueprint(category);
  const eligible = base.questions.filter(q => bp.some(b => b.topics.has(q.t)));
  const taken = new Set();
  const ticket = [];
  for (const block of bp) {
    const pick = shuffle(eligible.filter(q => block.topics.has(q.t) && !taken.has(q.id))).slice(0, block.quota);
    pick.forEach(q => { taken.add(q.id); ticket.push(q.id); });
  }
  const missing = EXAM_QUESTIONS - ticket.length;
  if (missing > 0) {
    shuffle(eligible.filter(q => !taken.has(q.id))).slice(0, missing).forEach(q => ticket.push(q.id));
  }
  return shuffle(ticket);
}

export function clauseRefs(q) {
  return (q.r || []).map(r => ({ ...base.clauses[r.c], term: r.d || null, fragment: r.f || null }));
}

export function imageUrl(name) {
  return `img/q/${name}`;
}

/** Official signs, marking schemes and traffic lights of a clause; exported by tools/export_data.py. */
export function signImageUrl(name) {
  return `img/s/${name}`;
}

/** Every sign and marking picture used by the rules (for the offline download). */
export function signNames(pdr) {
  return [...new Set(pdr.all.flatMap(c => c.img || []))];
}

/**
 * Official test questions with a picture for which this clause is the main one. They illustrate clauses that have no
 * sign of their own (manoeuvres, crossroads, parking…).
 */
export function illustratedQuestions(clause) {
  return (clause.q || []).map(id => byId.get(id))
    .filter(q => q?.i?.length && q.r?.length && base.clauses[q.r[0].c].n === clause.n);
}
