// Small, dependency-free text helpers shared by the agents.
// Ported from Decision Trail's Forge store (same tokenizer, same light stemming).

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'we', 'our', 'is', 'are',
  'be', 'it', 'this', 'that', 'as', 'at', 'by', 'from', 'should', 'will', 'use', 'using', 'do',
  'not', 'no', 'yes', 'why', 'what', 'how', 'did', 'was', 'were', 'about', 'any', 'all',
  'before', 'after', 'one', 'need', 'needs', 'more', 'so', 'can', 'into', 'than', 'then', 'now',
  'also', 'only', 'just', 'some', 'such', 'has', 'have', 'had', 'get', 'make', 'its', 'their',
  'they', 'them', 'us', 'which', 'who', 'when', 'where', 'there', 'these', 'those', 'but', 'if',
  'while', 'other', 'very', 'per', 'via', 'until', 'over', 'out', 'up', 'again', 'once', 'know',
  'go', 'going', 'let', 'lets', 'agreed', 'decided', 'decision', 'because', 'instead', 'rather',
  'owner', 'we\'ll', 'new', 'add', 'team',
]);

const words = (text) =>
  String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^-+|-+$/g, ''))
    .filter((t) => t.length > 1 && !STOP_WORDS.has(t));

// Light stemming so "events" matches "event" and "migrating" matches "migrate".
export const stem = (t) => t.replace(/(ies)$/, 'y').replace(/(es|s|ed|ing)$/, '') || t;

export const tokenize = (text) => words(text).map(stem);

// Stem -> the word as written, so explanations quote the user's own words.
export const displayWords = (text) => {
  const map = new Map();
  for (const w of words(text)) if (!map.has(stem(w))) map.set(stem(w), w);
  return map;
};

export const overlap = (a, b) => {
  const setB = new Set(tokenize(b));
  const shown = displayWords(a);
  const hits = [...new Set(tokenize(a))].filter((t) => setB.has(t));
  return hits.map((t) => shown.get(t) || t);
};

export const slug = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
