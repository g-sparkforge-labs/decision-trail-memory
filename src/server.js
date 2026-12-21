// Tiny web viewer for the decision trail (no dependencies).
//   node src/server.js   ->  http://localhost:4317
import http from 'node:http';
import fs from 'node:fs';
import { openMeko } from './meko.js';
import { runAuditor } from './agents/auditor.js';
import { replay } from './agents/replay.js';
import { Trace, findRuns } from './trace.js';

const PORT = Number(process.env.PORT || 4317);
const page = fs.readFileSync(new URL('../web/index.html', import.meta.url));
const meko = await openMeko();

const json = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

const routes = {
  runs: async () => {
    const runs = (await findRuns(meko)).map((r) => {
      const v = r.summary.match(/^\S+: (flag|note|pass)(?: \((DEC-\d+)\))?/);
      return { ...r, output: v ? { verdict: v[1], decisionId: v[2] || null } : null };
    });
    return { backend: meko.kind, datapack: meko.datapack, runs };
  },
  trace: async (id) => (await Trace.load(meko, id)).record,
  why: async (key) => {
    const t0 = Date.now();
    const r = await runAuditor(meko, key);
    const follow = r.steps.find((s) => s.name === 'follow-evidence')?.result || {};
    return { ...r.output, auditorRunId: r.runId, ms: Date.now() - t0, mekoCalls: r.mekoCallCount, guard: follow.guard, decisions: follow.decisions };
  },
  replay: async (id) => replay(meko, id),
};

http
  .createServer(async (req, res) => {
    const [, api, name, arg] = req.url.split('?')[0].split('/');
    if (api !== 'api') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(page);
    }
    try {
      if (!routes[name]) return json(res, 404, { error: 'not found' });
      json(res, 200, await routes[name](decodeURIComponent(arg || '')));
    } catch (e) {
      json(res, 500, { error: e.message });
    }
  })
  .listen(PORT, () => console.log(`Decision Trail Memory viewer on http://localhost:${PORT} (${meko.kind === 'meko' ? `Meko datapack ${meko.datapack}` : 'local stand-in'})`));
