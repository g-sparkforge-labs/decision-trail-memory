// Guard: checks a new ticket against the team's decisions in Meko and flags
// tickets that would quietly reverse one. Every reason for the verdict is
// written to the trace, so "why did the agent do that?" has an answer.
import { Trace } from '../trace.js';
import { tokenize, overlap } from '../text.js';

const ticketText = (t) => `${t.summary || ''}\n${t.description || ''}`;

export const compareToDecision = (ticket, d) => {
  const text = ticketText(ticket);
  const rejectedTerms = new Set(tokenize((d.rejected || []).join(' ')));
  const shared = overlap(text, `${d.statement} ${d.rationale || ''}`);
  const reversal = overlap(text, (d.rejected || []).join(' '));
  const topic = shared.filter((w) => !rejectedTerms.has(tokenize(w)[0]));
  let verdict = 'unrelated';
  if (reversal.length && topic.length) verdict = 'conflict';
  else if (topic.length >= 2) verdict = 'related';
  return { decisionId: d.decisionId, verdict, topicTerms: topic, reversalTerms: reversal };
};

const RANK = { conflict: 2, related: 1, unrelated: 0 };

// Show the rejected option as the team wrote it ("MongoDB", not "mongodb").
export const asWritten = (terms, d) =>
  terms.map((t) => (d.rejected || []).find((r) => r.toLowerCase().includes(t.toLowerCase())) || t);

export const guardComment = (ticket, finding, d) =>
  `Decision Guard: ${ticket.key} may reverse ${d.decisionId} ("${d.title}"), decided ${d.decidedAt}` +
  (d.owner ? ` by ${d.owner}` : '') +
  `. That decision rejected ${d.rejected.join(', ')}` +
  (d.rationale ? ` because ${d.rationale}` : '') +
  `. This ticket brings back ${asWritten(finding.reversalTerms, d).join(', ')} for the same topic (${finding.topicTerms.join(', ')}).` +
  ` Please confirm with ${d.owner || 'the decision owner'} or record a new decision that supersedes ${d.decisionId}.`;

export const runGuard = async (meko, ticket, trace = null, { parentRunIds = [] } = {}) => {
  const t = trace || (await Trace.start(meko, { agent: 'guard', subject: ticket.key, input: ticket, parentRunIds }));
  ticket = t.record.input;

  const recalled = await t.step('recall', 'Ask Meko (context_search) for team decisions related to the ticket text.', async () => {
    const hits = await meko.search(ticketText(ticket), 20);
    const decisions = [];
    const skipped = [];
    for (const h of hits) {
      const meta = h.metadata || {};
      if (meta.type !== 'decision' || decisions.some((d) => d.decisionId === meta.decisionId)) continue;
      // A later decision may have superseded this one (the Scribe marks the memory).
      const superseded = String(h.text).match(/^SUPERSEDED by (DEC-\d+)/);
      if (superseded) {
        skipped.push(`${meta.decisionId} (superseded by ${superseded[1]})`);
        continue;
      }
      decisions.push({ ...meta, memoryId: h.id, score: h.score });
    }
    return {
      decisions,
      skipped,
      searched: hits.length,
      matchQuality: hits.matchQuality ?? null,
      tokensSaved: hits.tokensSaved ?? null,
      note:
        (decisions.length ? `Meko returned ${decisions.map((d) => d.decisionId).join(', ')}.` : 'No related active decisions in memory.') +
        (skipped.length ? ` Ignored ${skipped.join(', ')}.` : '') +
        (hits.matchQuality ? ` Meko match quality: ${hits.matchQuality}.` : ''),
    };
  });

  const compared = await t.step('compare', 'Compare the ticket with each decision: shared topic words, and words the decision explicitly rejected.', async () => {
    const findings = recalled.decisions.map((d) => compareToDecision(ticket, d));
    return {
      findings,
      note: findings
        .map((f) => `${f.decisionId}: ${f.verdict}` + (f.reversalTerms.length ? ` (mentions rejected: ${f.reversalTerms.join(', ')})` : ''))
        .join('; ') || 'Nothing to compare.',
    };
  });

  const decided = await t.step('decide', 'Pick the strongest finding. Only a ticket that both shares the topic and brings back a rejected option is flagged.', async () => {
    const best = [...compared.findings].sort((a, b) => RANK[b.verdict] - RANK[a.verdict])[0];
    const verdict = best?.verdict === 'conflict' ? 'flag' : best?.verdict === 'related' ? 'note' : 'pass';
    return { verdict, decisionId: best && best.verdict !== 'unrelated' ? best.decisionId : null, finding: best || null, note: `Verdict: ${verdict}${best ? ` (${best.decisionId})` : ''}.` };
  });

  const acted = await t.step('act', 'Write the comment for the ticket, citing the decision, its owner and its reason.', async () => {
    if (decided.verdict === 'pass') return { comment: null, note: 'No comment needed.' };
    const d = recalled.decisions.find((x) => x.decisionId === decided.decisionId);
    const comment =
      decided.verdict === 'flag'
        ? guardComment(ticket, decided.finding, d)
        : `Decision Guard: ${ticket.key} is related to ${d.decisionId} ("${d.title}"). Worth a look before starting.`;
    return { comment, note: comment };
  });

  return t.finish(
    { ticket: ticket.key, verdict: decided.verdict, decisionId: decided.decisionId, comment: acted.comment },
    `${ticket.key}: ${decided.verdict}${decided.decisionId ? ` (${decided.decisionId})` : ''}.`
  );
};
