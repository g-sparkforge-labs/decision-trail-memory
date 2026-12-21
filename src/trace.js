// Decision traces: every agent run is recorded in Meko three ways.
//  1. A Meko conversation for the agent, one message per step (input = the
//     step and why, output = what happened). Readable in the Meko portal.
//  2. A JSON trace record stored as a Meko artifact, saved after every step.
//     It is the checkpoint for resume, the baseline for replay and the
//     evidence the Auditor reads.
//  3. A short "run record" memory pointing at the final trace, so any agent
//     can find the runs for a ticket later.
import crypto from 'node:crypto';
import fs from 'node:fs';

export const runIdFor = (agent) =>
  `${agent}-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${crypto.randomBytes(2).toString('hex')}`;

const RUN_RECORD = /^Run record: (\w+) (?:on|for) (\S+?): (.*) \(run (\S+), trace ([0-9a-f]{64})\)$/;
const cacheFile = () => process.env.DTM_RUN_CACHE || '.dtm-runs.json';

// Local convenience cache: run id -> latest checkpoint hash (used by resume).
const cache = {
  read: () => (fs.existsSync(cacheFile()) ? JSON.parse(fs.readFileSync(cacheFile(), 'utf8')) : {}),
  set: (runId, hash) => {
    const c = cache.read();
    c[runId] = hash;
    fs.writeFileSync(cacheFile(), JSON.stringify(c, null, 2));
  },
};

export const findRuns = async (meko, { subject, agent } = {}) => {
  const runs = [];
  for (const m of await meko.memory.all()) {
    const x = String(m.text).match(RUN_RECORD);
    if (!x) continue;
    const r = { agent: x[1], subject: x[2], summary: x[3], runId: x[4], traceHash: x[5], memoryId: m.id, createdAt: m.createdAt };
    if ((!subject || r.subject === subject) && (!agent || r.agent === agent)) runs.push(r);
  }
  return runs.sort((a, b) => String(a.runId).localeCompare(String(b.runId)));
};

export class Trace {
  static async start(meko, { agent, subject, input, parentRunIds = [] }) {
    const t = new Trace(meko);
    const runId = runIdFor(agent);
    meko.agent = `dtm-${agent}`;
    const conversationId = await meko.conversations.create(meko.agent, `${agent} on ${subject} (${runId})`, runId);
    meko.conversationId = conversationId;
    t.record = {
      runId,
      agent,
      agentId: meko.agent,
      subject,
      input,
      parentRunIds,
      conversationId,
      datapack: meko.datapack,
      backend: meko.kind,
      startedAt: new Date().toISOString(),
      status: 'running',
      steps: [],
      output: null,
    };
    await t.save();
    return t;
  }

  // ref: a trace hash, or a run id (looked up in Meko run records, then the local cache).
  static async load(meko, ref, { adopt = false } = {}) {
    let hash = /^[0-9a-f]{64}$/.test(ref) ? ref : null;
    if (!hash) hash = (await findRuns(meko)).find((r) => r.runId === ref)?.traceHash || cache.read()[ref];
    if (!hash) throw new Error(`No trace found for ${ref}`);
    const record = await meko.artifacts.get(hash);
    if (!record) throw new Error(`Trace artifact ${hash} not found in Meko`);
    const t = new Trace(meko);
    t.record = record;
    t.hash = hash;
    if (adopt) {
      meko.agent = record.agentId || `dtm-${record.agent}`;
      meko.conversationId = record.conversationId;
    }
    return t;
  }

  constructor(meko) {
    this.meko = meko;
    this.callsAtStart = meko.calls.length;
    this.pending = [];
  }

  get runId() {
    return this.record.runId;
  }

  done(name) {
    return this.record.steps.find((s) => s.name === name && s.status === 'done');
  }

  // Runs one named step once. If the step already finished in an earlier,
  // interrupted attempt, its saved result is reused (resume).
  async step(name, why, fn) {
    const prior = this.done(name);
    if (prior) return prior.result;
    const started = Date.now();
    const callsBefore = this.meko.calls.length;
    const result = await fn();
    const entry = {
      name,
      why,
      status: 'done',
      at: new Date().toISOString(),
      ms: Date.now() - started,
      mekoCalls: this.meko.calls.slice(callsBefore).map((c) => c.tool),
      note: result?.note || null,
      result,
    };
    this.record.steps.push(entry);
    // Conversation messages are queued by Meko anyway; send them in parallel
    // with the checkpoint and wait for all of them before the run finishes.
    this.pending.push(this.meko.conversations.add(this.record.conversationId, this.record.agentId, `[${name}] ${why}`, entry.note || 'done', why));
    await this.save();
    if (process.env.DTM_CRASH_AFTER === name) {
      throw new Error(`Simulated crash after step "${name}". Run: node src/cli.js resume ${this.runId}`);
    }
    return result;
  }

  async finish(output, summary) {
    this.record.output = output;
    this.record.status = 'done';
    this.record.finishedAt = new Date().toISOString();
    this.record.mekoCallCount = (this.record.mekoCallCount || 0) + this.meko.calls.length - this.callsAtStart;
    this.pending.push(this.meko.conversations.add(this.record.conversationId, this.record.agentId, '[result]', summary));
    await Promise.all(this.pending);
    await this.save();
    const text = `Run record: ${this.record.agent} on ${this.record.subject}: ${summary.replace(/\s+/g, ' ').slice(0, 160)} (run ${this.runId}, trace ${this.hash})`;
    const { id } = await this.meko.memory.add(text, {
      type: 'run',
      agent: this.record.agent,
      subject: this.record.subject,
      runId: this.runId,
      traceHash: this.hash,
    });
    return { ...this.record, traceHash: this.hash, runMemoryId: id };
  }

  async save() {
    this.hash = await this.meko.artifacts.put(`trace-${this.record.runId}.json`, this.record);
    cache.set(this.record.runId, this.hash);
    return this.hash;
  }
}
