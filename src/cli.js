#!/usr/bin/env node
// Decision Trail Memory CLI.
//   scribe <notes.md> [--date YYYY-MM-DD]   save the decisions in meeting notes
//   guard <ticket.json>                     check a ticket against decisions
//   why <TICKET-KEY>                        ask the Auditor why the Guard acted
//   replay <guard-run-id>                   re-run a Guard decision and compare
//   resume <run-id>                         finish an interrupted run
//   trace <run-id>                          print a raw trace record
//   runs                                    list recorded runs
import fs from 'node:fs';
import path from 'node:path';
import { openMeko } from './meko.js';
import { runScribe } from './agents/scribe.js';
import { runGuard } from './agents/guard.js';
import { runAuditor } from './agents/auditor.js';
import { replay, resume } from './agents/replay.js';
import { Trace, findRuns } from './trace.js';

const [cmd, arg, ...rest] = process.argv.slice(2);
const flag = (name) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};
const verbose = process.env.DTM_VERBOSE === '1';

const main = async () => {
  const meko = await openMeko({ log: verbose ? (m) => console.error(`  · ${m}`) : undefined });
  console.error(`[context layer: ${meko.kind === 'meko' ? `Meko datapack ${meko.datapack}` : 'local stand-in (set MEKO_API_KEY to use Meko)'}]`);
  try {
    switch (cmd) {
      case 'scribe': {
        const text = fs.readFileSync(arg, 'utf8');
        const r = await runScribe(meko, { doc: path.basename(arg), text, decidedAt: flag('date') });
        for (const s of r.steps) console.log(`[${s.name}] ${s.note}`);
        console.log(`run ${r.runId} · trace ${r.traceHash}`);
        break;
      }
      case 'guard': {
        const ticket = JSON.parse(fs.readFileSync(arg, 'utf8'));
        const r = await runGuard(meko, ticket);
        for (const s of r.steps) console.log(`[${s.name}] ${s.note}`);
        console.log(`run ${r.runId} · trace ${r.traceHash}`);
        break;
      }
      case 'why': {
        const r = await runAuditor(meko, arg);
        console.log(r.output.answer);
        console.log(`\n(auditor run ${r.runId}, ${r.mekoCallCount} Meko calls)`);
        break;
      }
      case 'replay': {
        const r = await replay(meko, arg);
        console.log(r.summary);
        console.log(`replay run ${r.replay}`);
        break;
      }
      case 'resume': {
        const r = await resume(meko, arg);
        for (const s of r.steps) console.log(`[${s.name}] ${s.note}`);
        console.log(`run ${r.runId}: ${r.status}`);
        break;
      }
      case 'trace': {
        console.log(JSON.stringify((await Trace.load(meko, arg)).record, null, 2));
        break;
      }
      case 'runs': {
        for (const r of await findRuns(meko)) console.log(`${r.runId}  ${r.subject}  ${r.summary}  trace ${r.traceHash.slice(0, 12)}`);
        break;
      }
      default:
        console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 10).join('\n').replace(/^\/\/ ?/gm, ''));
    }
  } finally {
    await meko.close();
  }
};

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
