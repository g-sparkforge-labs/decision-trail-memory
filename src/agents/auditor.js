// Auditor: answers "why did the agent do that?" by walking the trail in Meko:
// the Guard's trace -> the decision memory it cited -> the Scribe run that
// saved that decision -> the exact line in the source notes.
import { Trace, findRuns } from '../trace.js';

const day = (iso) => String(iso || '').slice(0, 16).replace('T', ' ');

export const explain = ({ guard, decisions }) => {
  const out = guard.output || {};
  const recall = guard.steps.find((s) => s.name === 'recall')?.result;
  const compare = guard.steps.find((s) => s.name === 'compare')?.result;
  const lines = [];
  const d = decisions[out.decisionId];

  if (out.verdict === 'flag' && d) {
    lines.push(
      `${out.ticket} was flagged because it brings back ${d.rejected.join(', ')}, which ${d.decisionId} rejected` +
        (d.rationale ? ` (reason: ${d.rationale})` : '') +
        `. ${d.decisionId} was decided${d.owner ? ` by ${d.owner}` : ''} on ${d.decidedAt} in "${d.source.doc}".`
    );
  } else if (out.verdict === 'note' && d) {
    lines.push(`${out.ticket} got a note because it is on the same topic as ${d.decisionId}, but it does not bring back anything that decision rejected.`);
  } else {
    lines.push(`${out.ticket} passed: no team decision in memory matched it closely enough.`);
  }

  lines.push('', 'Evidence trail:');
  let n = 1;
  const cited = out.decisionId ? [out.decisionId] : [];
  const others = Object.keys(decisions).filter((id) => !cited.includes(id));
  for (const id of cited.filter((x) => decisions[x])) {
    const dec = decisions[id];
    lines.push(
      `${n++}. ${dec.decidedAt}  Scribe (run ${dec.scribeRunId}) read "${dec.source.doc}", line ${dec.source.line}:`,
      `      "${dec.source.quote}"`,
      `      -> saved ${id} as Meko memory ${dec.memoryId}.` + (dec.currentStatus ? ` Today: ${dec.currentStatus}.` : '')
    );
  }
  if (others.length) lines.push(`   (Meko also returned ${others.join(', ')}; the Guard found them unrelated, see below.)`);
  lines.push(`${n++}. ${day(guard.startedAt)}  Guard (run ${guard.runId}) received ${guard.input.key}: "${guard.input.summary}".`);
  for (const step of guard.steps) {
    lines.push(`${n++}. ${day(step.at)}  [${step.name}] ${step.why}`, `      ${step.note || ''}${step.mekoCalls?.length ? `  (Meko: ${[...new Set(step.mekoCalls)].join(', ')})` : ''}`);
  }
  if (compare?.findings?.length) {
    lines.push('', 'What each decision matched:');
    for (const f of compare.findings) {
      lines.push(
        `- ${f.decisionId}: ${f.verdict}. Same topic: ${f.topicTerms.join(', ') || 'none'}. Rejected option mentioned: ${f.reversalTerms.join(', ') || 'none'}.`
      );
    }
  }
  if (d?.owner) lines.push('', `Who to ask: ${d.owner} (owner of ${d.decisionId}).`);
  lines.push('', `Check it yourself: "node src/cli.js replay ${guard.runId}" re-runs the Guard on the same input against today's memory.`);
  lines.push(`Recall used ${recall?.decisions?.length ?? 0} decision(s) out of the whole log; trace ${guard.runId} is stored in Meko as a trace artifact.`);
  return lines.join('\n');
};

export const runAuditor = async (meko, subject) => {
  const t = await Trace.start(meko, { agent: 'auditor', subject, input: { question: `Why did the agent act on ${subject}?` } });

  const found = await t.step('find-runs', `Find the run records for ${subject} in Meko memory.`, async () => {
    const runs = await findRuns(meko, { subject, agent: 'guard' });
    const latest = runs.at(-1) || null;
    return { runs: runs.map((r) => r.runId), latest, note: `${runs.length} Guard run(s); latest ${latest?.runId || 'none'}.` };
  });
  if (!found.latest) return t.finish({ answer: `No Guard run found for ${subject}.` }, 'Nothing to explain.');

  const trail = await t.step('follow-evidence', 'Read the Guard trace artifact, then each decision memory it used, as it is today.', async () => {
    const guard = (await Trace.load(meko, found.latest.traceHash)).record;
    const recall = guard.steps.find((s) => s.name === 'recall')?.result?.decisions || [];
    const decisions = {};
    for (const r of recall) {
      let currentStatus = null;
      try {
        const now = await meko.memory.get(r.memoryId, 'dtm-scribe');
        const sup = String(now?.text || '').match(/^SUPERSEDED by (DEC-\d+) on ([\d-]+)/);
        currentStatus = sup ? `superseded by ${sup[1]} on ${sup[2]}` : 'still active';
      } catch {
        currentStatus = null;
      }
      decisions[r.decisionId] = { ...r, currentStatus };
    }
    return { guard, decisions, note: `Followed ${Object.keys(decisions).length} decision(s) from trace ${found.latest.traceHash.slice(0, 12)}.` };
  });

  const answer = await t.step('write-answer', 'Write the answer in plain language with the evidence in order.', async () => {
    const text = explain(trail);
    return { text, note: text.split('\n')[0] };
  });

  return t.finish({ answer: answer.text, guardRunId: found.latest.runId, guardTrace: found.latest.traceHash }, answer.note);
};
