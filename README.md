# Decision Trail · show your work

**Anyone can answer "why did the agent do that?" in under two minutes.**

Built for **ContextCon: Remember Everything** (Yugabyte × HackerEarth), Theme 07 *Auditability*, by Sparkforge Labs.
Grew out of [Decision Trail](https://github.com/g-sparkforge-labs/decision-trail), our Atlassian app that remembers team decisions.

Teams now let AI agents triage tickets, review code and block work. When an agent says "no", people ask *why*, and usually nobody can answer: the reasoning lived in a prompt that is gone. Decision Trail keeps the answer. Three agents share one **Meko** datapack, and every step they take is written there as a trace that a person (or another agent) can follow back to the exact sentence in the meeting notes.

![The Auditor explains why ORB-8 was flagged, down to the line in the meeting notes](docs/images/auditor-why-ORB-8.png)

## The three agents

| Agent | What it does | Meko it uses |
|---|---|---|
| **Scribe** | Reads meeting notes, keeps only settled decisions (skips open questions), records what was rejected, why, who owns it and the source line. Marks older decisions as superseded. | `context_search` (no duplicates), `memory_add` (decision + metadata), `memory_update` (supersede) |
| **Guard** | Checks every new ticket against the team's decisions. Flags only a ticket that is on the same topic *and* brings back an option the team rejected. | `context_search` (the ticket text only, not the whole log) |
| **Auditor** | Answers "why did the Guard flag ORB-8?" by walking the trail: run record → Guard trace → decision memory as it is today → line in the notes. | `memory_get_all`, `artifact_get`, `memory_get_by_id` |

The agents never talk to each other directly. The Meko datapack is the only thing they share. Every run is recorded three ways in Meko:

1. a **conversation** for that agent (`conversation_create`, `conversation_add_message`), one message per step with the reason, readable in the Meko portal next to Meko's own decision traces;
2. a **JSON trace artifact** (`artifact_put`) saved after every step;
3. a short **run record memory** that points at the final trace, so any agent can find the runs for a ticket later.

The trace is what makes the rest possible:

- **Trace end to end:** ticket → verdict → decision → source line, across three agents.
- **Readable:** the Auditor answers in one sentence, then lists the evidence in order.
- **Replay:** re-run any Guard decision on the exact recorded input against today's memory, and see what changed (for example, a later meeting superseded the decision).
- **Resume:** if a run is interrupted, it continues from the last finished step and never repeats a step (no duplicate comments, no repeated searches).

## Quick start (2 minutes)

Requires Node.js 20+.

```bash
git clone https://github.com/g-sparkforge-labs/decision-trail-memory
cd decision-trail-memory
npm install
```

### With Meko (recommended)

1. Create a free account at [cloud.mekodata.ai/signup](https://cloud.mekodata.ai/signup).
2. Create an API key in **Settings → API Keys**.
3. Create a datapack for the demo (for example `decision-trail-demo`) in the Meko portal, and copy its id.
4. Run:

```bash
export MEKO_API_KEY=...            # Windows PowerShell: $env:MEKO_API_KEY="..."
export MEKO_DATAPACK=...           # the demo datapack id (defaults to your first datapack)
npm run demo                       # the whole story in the terminal (about 45 seconds)
npm start                          # the viewer at http://localhost:4317
npm run reset                      # delete this app's memories from MEKO_DATAPACK and start over
```

If you are behind an HTTP proxy, also set `NODE_USE_ENV_PROXY=1`.

### Without a key

Every command also runs against a small local stand-in with the same interface (`MEKO_LOCAL=1`), so you can read the code paths and run the tests offline. Retrieval there is plain word overlap, not Meko's.

```bash
MEKO_LOCAL=1 npm run demo
npm test
```

## Commands

```bash
node src/cli.js scribe demo/2026-11-04-sync-service-meeting.md --date 2026-11-04
node src/cli.js guard demo/ORB-8.json
node src/cli.js why ORB-8                 # Auditor
node src/cli.js replay <guard-run-id>     # same input, today's memory
DTM_CRASH_AFTER=recall node src/cli.js guard demo/ORB-10.json   # simulate a crash
node src/cli.js resume <run-id|trace-hash>   # finish it
node src/cli.js runs                      # list recorded runs
node src/cli.js trace <run-id>            # raw trace record
```

Set `DTM_VERBOSE=1` to see every Meko call as it happens.

## The demo story

1. **4 Nov:** the team agrees on Postgres for the sync service, *not MongoDB*, because they need joins and transactions (owner: Maya). The Scribe saves it as DEC-1 and skips the two open questions.
2. A new ticket, **ORB-8 "Migrate the sync service to MongoDB"**, arrives. The Guard flags it and comments: it may reverse DEC-1, decided by Maya, here is why.
3. A teammate asks **"why did the agent block my ticket?"** The Auditor answers in one sentence and shows the trail down to line 6 of the meeting notes.
4. **10 Jan:** a review meeting moves device settings to MongoDB and supersedes DEC-1. **Replay** of the ORB-8 decision now says: result changed, DEC-1 is no longer active, DEC-4 is.

![Replay of the ORB-8 decision after the January review superseded DEC-1](docs/images/replay-ORB-8.png)

## How it is built

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). In short: Node.js, the official MCP TypeScript SDK talking to `https://mcp.mekodata.ai/mcp`, no other runtime dependencies. All Meko access goes through one file, [`src/meko.js`](src/meko.js).

## License

MIT
