#!/bin/sh
# Runs the whole story end to end. Uses Meko when MEKO_API_KEY is set,
# otherwise the local stand-in.
set -e
cd "$(dirname "$0")/.."
echo "== 1. Scribe reads the November architecture meeting"
node src/cli.js scribe demo/2026-11-04-sync-service-meeting.md --date 2026-11-04
echo; echo "== 2. Guard checks three new tickets"
for t in ORB-8 ORB-9 ORB-10; do node src/cli.js guard demo/$t.json; echo; done
echo "== 3. Auditor: why was ORB-8 flagged?"
node src/cli.js why ORB-8
echo; echo "== 4. January review reverses the database decision"
node src/cli.js scribe demo/2027-01-10-sync-service-review.md --date 2027-01-10
echo; echo "== 5. Replay the ORB-8 decision against today's memory"
RUN=$(node src/cli.js runs 2>/dev/null | grep '^guard-' | grep 'ORB-8' | head -1 | cut -d' ' -f1)
node src/cli.js replay "$RUN"
