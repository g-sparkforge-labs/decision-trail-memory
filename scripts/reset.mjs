// Deletes this app's memories (agents named dtm-*) from the datapack in
// MEKO_DATAPACK, so the demo can start from an empty decision log.
import { openMeko } from '../src/meko.js';

const meko = await openMeko();
if (meko.kind !== 'meko') {
  console.log('Local stand-in: delete .meko-local.json and .dtm-runs.json instead.');
  process.exit(0);
}
if (!process.env.MEKO_DATAPACK) {
  console.log('Set MEKO_DATAPACK to the datapack you want to reset (this never touches your default datapack by accident).');
  process.exit(1);
}
const mine = (await meko.memory.all()).filter((m) => String(m.agent || '').startsWith('dtm-'));
for (const m of mine) await meko.call('memory_delete_by_id', meko.ctx({ memory_id: m.id, agent_id: m.agent }));
console.log(`Deleted ${mine.length} Decision Trail memories from datapack ${meko.datapack}.`);
await meko.close();
