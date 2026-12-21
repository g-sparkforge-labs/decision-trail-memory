import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalMeko } from '../src/meko.js';
import { extractCandidates } from '../src/agents/scribe.js';
import { runScribe } from '../src/agents/scribe.js';
import { runGuard } from '../src/agents/guard.js';
import { runAuditor } from '../src/agents/auditor.js';
import { replay, resume } from '../src/agents/replay.js';
process.env.DTM_RUN_CACHE = path.join(os.tmpdir(), 'dtm-runs-test.json');

const demo = (f) => fs.readFileSync(new URL(`../demo/${f}`, import.meta.url), 'utf8');
const fresh = async () => new LocalMeko({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dtm-')), 'm.json') }).connect();
const seed = async (meko) =>
  runScribe(meko, { doc: 'meeting.md', text: demo('2026-11-04-sync-service-meeting.md'), decidedAt: '2026-11-04' });

test('scribe keeps decisions and skips open questions', () => {
  const { kept, skipped } = extractCandidates(demo('2026-11-04-sync-service-meeting.md'));
  assert.equal(kept.length, 3);
  assert.equal(skipped.length, 2);
  assert.deepEqual(kept[0].rejected, ['MongoDB']);
  assert.equal(kept[0].owner, 'Maya');
  assert.match(kept[0].rationale, /joins and transactions/);
});

test('guard flags a ticket that brings back a rejected option', async () => {
  const meko = await fresh();
  await seed(meko);
  const r = await runGuard(meko, JSON.parse(demo('ORB-8.json')));
  assert.equal(r.output.verdict, 'flag');
  assert.equal(r.output.decisionId, 'DEC-1');
  assert.deepEqual(r.steps.map((s) => s.name), ['recall', 'compare', 'decide', 'act']);
});

test('guard does not flag a ticket that only shares the topic', async () => {
  const meko = await fresh();
  await seed(meko);
  const r = await runGuard(meko, JSON.parse(demo('ORB-9.json')));
  assert.notEqual(r.output.verdict, 'flag');
});

test('auditor traces the flag back to the source line', async () => {
  const meko = await fresh();
  await seed(meko);
  await runGuard(meko, JSON.parse(demo('ORB-8.json')));
  const a = await runAuditor(meko, 'ORB-8');
  assert.match(a.output.answer, /^ORB-8 was flagged because it brings back MongoDB/);
  assert.match(a.output.answer, /line 6/);
  assert.match(a.output.answer, /Who to ask: Maya/);
});

test('replay notices a superseded decision', async () => {
  const meko = await fresh();
  await seed(meko);
  const g = await runGuard(meko, JSON.parse(demo('ORB-8.json')));
  assert.equal((await replay(meko, g.runId)).same, true);
  await runScribe(meko, { doc: 'review.md', text: demo('2027-01-10-sync-service-review.md'), decidedAt: '2027-01-10' });
  const r = await replay(meko, g.runId);
  assert.equal(r.same, false);
  assert.notEqual(r.after.verdict, 'flag');
});

test('resume continues an interrupted run without redoing finished steps', async () => {
  const meko = await fresh();
  await seed(meko);
  process.env.DTM_CRASH_AFTER = 'compare';
  let runId;
  try {
    await runGuard(meko, JSON.parse(demo('ORB-10.json')));
  } catch (e) {
    runId = e.message.match(/resume (\S+)$/)[1];
  } finally {
    delete process.env.DTM_CRASH_AFTER;
  }
  const before = meko.calls.filter((c) => c.tool === 'context_search').length;
  const r = await resume(meko, runId);
  assert.equal(r.status, 'done');
  assert.equal(r.output.verdict, 'flag');
  assert.equal(meko.calls.filter((c) => c.tool === 'context_search').length, before, 'recall was not repeated');
});
