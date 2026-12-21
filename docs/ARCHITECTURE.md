# Architecture

```
                        ┌──────────────────── Meko datapack (decision-trail-demo) ────────────────────┐
 meeting notes ─► Scribe ─ memory_add ─────────►  decision memories  DEC-1 … (text + metadata:        │
                   │      memory_update ──────►    owner, reason, rejected options, source line)     │
                   │                                                                                  │
 new ticket ────► Guard ── context_search ─────►  (only the decisions related to the ticket come back) │
                   │                                                                                  │
 every run ───────┴─ conversation_create/add ─►  one conversation per agent run, one message per step│
                     artifact_put ────────────►  JSON trace, saved after every step (content hash)    │
                     memory_add ──────────────►  run record: "guard on ORB-8: flag (DEC-1) (run …,    │
                                                  trace <hash>)"                                       │
 "why ORB-8?" ──► Auditor ─ memory_get_all ───►  find the run records for ORB-8                       │
                            artifact_get ─────►  read the Guard trace                                 │
                            memory_get_by_id ─►  read each cited decision as it is today              │
                        └──────────────────────────────────────────────────────────────────────────────┘
```

## Why Meko

- **One shared context layer for several agents.** The Scribe (`agent_id` `dtm-scribe`) writes decisions; the Guard (`dtm-guard`) and the Auditor (`dtm-auditor`) read them. Nothing is passed between agents directly. Any MCP client connected to the same datapack (Claude, Cursor, Codex) sees the same decisions and the same run records.
- **Retrieval instead of the whole log.** The Guard sends only the ticket text to `context_search` and works on the few decisions that come back. The recall step records Meko's `match_quality` for the search.
- **Memory with metadata.** Each decision memory carries its owner, reason, rejected options and the exact source line, so an explanation never depends on a model re-reading the notes.
- **Traces as data.** Each run is a Meko conversation (readable, and nested with Meko's own traces in the portal because every call passes the run's `conversation_id` and `agent_id`) plus a JSON artifact (machine-readable, content-addressed, so a trace can't change after the fact without its hash changing).

## Trace record (artifact)

```json
{
  "runId": "guard-20261221140632-6b8a",
  "agent": "guard",
  "agentId": "dtm-guard",
  "subject": "ORB-8",
  "input": { "key": "ORB-8", "summary": "Migrate the sync service to MongoDB", "description": "..." },
  "parentRunIds": [],
  "conversationId": "…",
  "datapack": "…",
  "status": "done",
  "steps": [
    { "name": "recall",  "why": "Ask Meko (context_search) for team decisions related to the ticket text.", "mekoCalls": ["context_search"], "note": "Meko returned DEC-1, DEC-3, DEC-2. Meko match quality: mid.", "result": { "decisions": [ "…full decision metadata and memory ids…" ] } },
    { "name": "compare", "note": "DEC-1: conflict (mentions rejected: mongodb); DEC-3: unrelated; DEC-2: unrelated" },
    { "name": "decide",  "note": "Verdict: flag (DEC-1)." },
    { "name": "act",     "note": "Decision Guard: ORB-8 may reverse DEC-1 …" }
  ],
  "output": { "ticket": "ORB-8", "verdict": "flag", "decisionId": "DEC-1", "comment": "…" }
}
```

- `Trace.step(name, why, fn)` saves the record after every step. On resume, finished steps return their saved result and are not run again (so no repeated searches and no second comment).
- Replay starts a new Guard run with `parentRunIds: [original]` on the original input and compares the verdict and the recalled decisions.
- Superseding: when new notes say "supersedes DEC-1", the Scribe saves DEC-4 and prefixes DEC-1's memory with `SUPERSEDED by DEC-4 on <date>` (`memory_update`). The Guard skips superseded decisions, and the Auditor reports each cited decision's status today.

## Guard rule (deterministic on purpose)

A ticket is **flagged** only when both are true:
1. it shares topic words with the decision (for example "sync service"), and
2. it mentions an option the decision explicitly rejected (for example "MongoDB").

Topic overlap alone gives a **note**. The rule is deterministic so that a replay on the same memory always gives the same answer, and so the explanation is the real reason, not a story written afterwards. Meko does the retrieval; the rule only decides among what Meko returned.

## Files

- `src/meko.js`: Meko MCP client (Streamable HTTP, `Authorization: Bearer <MEKO_API_KEY>`) and the offline stand-in with the same interface.
- `src/trace.js`: trace recorder with checkpoints, run records, run lookup.
- `src/agents/scribe.js`, `guard.js`, `auditor.js`, `replay.js`: the agents.
- `src/cli.js`, `src/server.js`, `web/index.html`: terminal and browser front ends.
- `scripts/reset.mjs`: empty the demo datapack of this app's memories.
- `test/agents.test.js`: tests that run offline.
