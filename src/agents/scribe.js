// Scribe: reads meeting notes, keeps the decisions (skips open questions),
// and saves each one to the Meko datapack that the Guard and Auditor share.
import { Trace } from '../trace.js';
import { tokenize, overlap } from '../text.js';

const TRIGGER = /^(?:decided|decision|agreed|resolution|resolved)\s*[:\-–]\s*/i;
const SOFT_TRIGGER = /\b(we will|we'll|we are going with|we're going with|let's go with|we go with|we use|we keep|we stay on|we stick with)\b/i;
const NOT_DECIDED = /(\?\s*$)|^(open question|question|tbd|todo|idea|maybe|parking lot)\b|\b(not sure|maybe|might|should we|to be decided|undecided)\b/i;

const clean = (line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim();

const firstMatch = (re, s) => {
  const m = s.match(re);
  return m ? m[1].trim().replace(/[.;,]+$/, '') : '';
};

export const parseDecision = (raw) => {
  const line = clean(raw);
  const owner = firstMatch(/\bowner\s*[:\-]\s*([A-Z][\w'-]*(?:\s+[A-Z][\w'-]*)?)/i, line);
  const body = line.replace(TRIGGER, '').replace(/\bowner\s*[:\-].*$/i, '').trim();
  const rationale = firstMatch(/\b(?:because|since|so that|reason:)\s+(.+?)(?:\.\s|$)/i, body);
  const statement0 = body.split(/\b(?:because|since|so that|reason:)\b/i)[0].trim().replace(/[.;,]+$/, '');
  const statement = statement0.replace(/,?\s*\(?\b(?:supersedes|replaces|reverses)\s+DEC-\d+\)?/gi, '').trim();
  const rejected = [];
  const re = /\b(?:not|instead of|rather than|no more|drop|dropping)\s+((?:[A-Za-z0-9][\w.+#-]*\s?){1,3})/gi;
  let m;
  while ((m = re.exec(statement))) {
    const phrase = m[1].trim().replace(/\b(a|an|the|our|any)\b\s*/gi, '').trim();
    if (phrase) rejected.push(phrase);
  }
  const supersedes = [...line.matchAll(/\b(?:supersedes|replaces|reverses)\s+(DEC-\d+)/gi)].map((x) => x[1].toUpperCase());
  const title = statement.split(/,?\s+(?:not|instead of|rather than)\s+/i)[0].split(/\s+/).slice(0, 12).join(' ');
  return { statement, rationale, owner, rejected, supersedes, title, tags: [...new Set(tokenize(statement))].slice(0, 6) };
};

export const extractCandidates = (text) => {
  const kept = [];
  const skipped = [];
  String(text)
    .split(/\r?\n/)
    .forEach((raw, i) => {
      const line = clean(raw);
      if (!line) return;
      const triggered = TRIGGER.test(line) || SOFT_TRIGGER.test(line);
      const looksOpen = /\?\s*$/.test(line) || /^(open question|question|tbd|todo|parking lot)\b/i.test(line);
      if (!triggered && !looksOpen) return;
      if (NOT_DECIDED.test(line.replace(TRIGGER, ''))) {
        skipped.push({ line: i + 1, quote: line, reason: 'open question, not a decision' });
        return;
      }
      kept.push({ line: i + 1, quote: line, ...parseDecision(line) });
    });
  return { kept, skipped };
};

const DECISION_TEXT = /^(?:SUPERSEDED[^:]*?\.\s*)?(DEC-\d+):/;

const decisionMemories = async (meko) =>
  (await meko.memory.all())
    .map((m) => ({ ...m, decisionId: String(m.text).match(DECISION_TEXT)?.[1] }))
    .filter((m) => m.decisionId);

export const decisionText = (d) =>
  `${d.id}: ${d.statement}.` +
  (d.rejected.length ? ` Rejected: ${d.rejected.join(', ')}.` : '') +
  (d.rationale ? ` Reason: ${d.rationale}.` : '') +
  (d.owner ? ` Owner: ${d.owner}.` : '');

export const runScribe = async (meko, { doc, text, decidedAt }, trace = null) => {
  const t = trace || (await Trace.start(meko, { agent: 'scribe', subject: doc, input: { doc, text, decidedAt } }));
  ({ doc, text, decidedAt } = t.record.input);

  const found = await t.step('extract', 'Read the notes line by line and keep only settled decisions.', async () => {
    const r = extractCandidates(text);
    return {
      ...r,
      note:
        `Kept ${r.kept.length} decision(s): ${r.kept.map((k) => `line ${k.line}`).join(', ') || 'none'}.` +
        (r.skipped.length ? ` Skipped ${r.skipped.length} open question(s): ${r.skipped.map((s) => `line ${s.line}`).join(', ')}.` : ''),
    };
  });

  const checked = await t.step('check-duplicates', 'Search shared memory so the same decision is not saved twice.', async () => {
    const out = [];
    for (const c of found.kept) {
      const hits = (await meko.search(c.statement, 5)).filter((h) => h.metadata?.type === 'decision');
      const dup = hits.find((h) => overlap(c.statement, h.metadata?.statement || h.text).length >= Math.max(3, tokenize(c.statement).length * 0.8));
      out.push({ ...c, duplicateOf: dup ? dup.metadata.decisionId : null });
    }
    const dups = out.filter((c) => c.duplicateOf);
    return { candidates: out, note: dups.length ? `Already known: ${dups.map((d) => `line ${d.line} = ${d.duplicateOf}`).join(', ')}.` : 'No duplicates in memory.' };
  });

  const saved = await t.step('save', 'Save each new decision to the shared Meko memory, with who decided it, why, and the source line.', async () => {
    const out = [];
    const existing = await decisionMemories(meko);
    let n = Math.max(0, ...existing.map((m) => Number(m.decisionId.slice(4))));
    for (const c of checked.candidates.filter((x) => !x.duplicateOf)) {
      const id = `DEC-${++n}`;
      const d = { ...c, id };
      const metadata = {
        type: 'decision',
        decisionId: id,
        title: c.title,
        statement: c.statement,
        rationale: c.rationale,
        owner: c.owner,
        rejected: c.rejected,
        supersedes: c.supersedes,
        decidedAt: decidedAt || new Date().toISOString().slice(0, 10),
        source: { doc, line: c.line, quote: c.quote },
        scribeRunId: t.runId,
      };
      const { id: memoryId } = await meko.memory.add(decisionText(d), metadata);
      for (const oldId of c.supersedes) {
        const old = existing.find((m) => m.decisionId === oldId);
        if (old && !String(old.text).startsWith('SUPERSEDED')) {
          await meko.memory.update(old.id, `SUPERSEDED by ${id} on ${metadata.decidedAt}. ${old.text}`, old.agent || meko.agent);
        }
      }
      out.push({ decisionId: id, memoryId, title: c.title, supersedes: c.supersedes });
    }
    return {
      saved: out,
      note: out.map((o) => `${o.decisionId} "${o.title}"${o.supersedes.length ? ` (supersedes ${o.supersedes.join(', ')})` : ''}`).join('; ') || 'Nothing new to save.',
    };
  });

  return t.finish(saved.saved, `Saved ${saved.saved.length} decision(s) from ${doc}.`);
};
