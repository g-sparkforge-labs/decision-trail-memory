// Replay and resume.
//  replay: run the Guard again on the exact recorded input, against today's
//          memory, and say whether the verdict still holds and what changed.
//  resume: continue an interrupted run from its last completed step.
import { Trace } from '../trace.js';
import { runGuard } from './guard.js';
import { runScribe } from './scribe.js';

export const replay = async (meko, runId) => {
  const old = (await Trace.load(meko, runId)).record;
  if (old.agent !== 'guard') throw new Error('Replay works on Guard runs.');
  const fresh = await runGuard(meko, old.input, null, { parentRunIds: [runId] });
  const before = old.output || {};
  const after = fresh.output || {};
  const same = before.verdict === after.verdict && before.decisionId === after.decisionId;
  const ids = (r) => (r.steps.find((s) => s.name === 'recall')?.result?.decisions || []).map((d) => d.decisionId);
  const added = ids(fresh).filter((x) => !ids(old).includes(x));
  const gone = ids(old).filter((x) => !ids(fresh).includes(x));
  return {
    original: runId,
    replay: fresh.runId,
    same,
    before,
    after,
    summary: same
      ? `Same result as ${runId}: ${after.verdict}${after.decisionId ? ` (${after.decisionId})` : ''}.`
      : `Result changed: ${before.verdict} (${before.decisionId || '-'}) -> ${after.verdict} (${after.decisionId || '-'}).` +
        (added.length ? ` New in memory: ${added.join(', ')}.` : '') +
        (gone.length ? ` No longer active: ${gone.join(', ')}.` : ''),
  };
};

export const resume = async (meko, runId) => {
  const t = await Trace.load(meko, runId, { adopt: true });
  if (t.record.status === 'done') return t.record;
  const doneSteps = t.record.steps.map((s) => s.name);
  await meko.conversations.add(t.record.conversationId, t.record.agentId, '[resume]', `Continuing after: ${doneSteps.join(', ') || 'start'}.`);
  t.record.resumedAt = new Date().toISOString();
  if (t.record.agent === 'guard') return runGuard(meko, t.record.input, t);
  if (t.record.agent === 'scribe') return runScribe(meko, t.record.input, t);
  throw new Error(`Cannot resume a ${t.record.agent} run.`);
};
