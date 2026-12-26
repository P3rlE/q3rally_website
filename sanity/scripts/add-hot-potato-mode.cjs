'use strict';

const hotPotatoMode = {
  _id: 'q3rally-game-mode-10',
  _type: 'gameMode',
  gametype: 10,
  name: 'Hot Potato',
  category: 'combat',
  development: true,
  orderRank: 10,
  description: 'One car carries a ticking bomb. Ram another car to pass it on. The fuse keeps burning, and the new carrier has to wait two seconds before passing it straight back.',
  objective: 'Be the last car standing. You earn a point for every blast you survive.',
  note: 'Development build. Grab a bomb shield for temporary protection. Random Fuse makes the countdown unpredictable. The Ladder tracks your wins, matches and bomb passes.',
};

async function addHotPotatoMode(client, {dryRun = false, log = console.log} = {}) {
  const {projectId, dataset} = client.config();
  if (projectId !== 'zvnub2e0' || dataset !== 'production') {
    throw new Error('Unexpected project/dataset; expected zvnub2e0/production.');
  }
  const ids = [hotPotatoMode._id, `drafts.${hotPotatoMode._id}`];
  const existing = await client.fetch('*[_type == "gameMode" || _id in $ids]{_id, _type, gametype, name}', {ids});
  if (!Array.isArray(existing)) throw new Error('Unexpected dataset response; nothing changed.');
  if (existing.some(doc => ids.includes(doc._id) && (doc._type !== 'gameMode' || doc.gametype !== 10))) {
    throw new Error('Hot Potato document ID conflict; nothing changed.');
  }
  const present = existing.filter(doc => doc._type === 'gameMode' && doc.gametype === 10);
  if (present.length) {
    log(`KEEP Hot Potato: ${present.map(doc => doc._id).join(', ')}. Existing text and drafts are unchanged.`);
    if (present.every(doc => doc._id.startsWith('drafts.'))) log('Only a draft exists. Publish it in Studio when ready.');
    return {created: false};
  }
  if (dryRun) {
    log('CREATE 10: Hot Potato (published development mode). Dry run: nothing changed.');
    return {created: false, planned: true};
  }
  await client.transaction().createIfNotExists(hotPotatoMode).commit({visibility: 'sync'});
  const result = await client.fetch('*[_id == $id][0]{_id, _type, gametype}', {id: hotPotatoMode._id});
  if (result?._type !== 'gameMode' || result.gametype !== 10) {
    throw new Error('Hot Potato verification failed. Inspect Studio before retrying.');
  }
  log('Hot Potato added: q3rally-game-mode-10. Reload Game Modes in Studio.');
  return {created: true};
}

module.exports = {addHotPotatoMode, hotPotatoMode};
if (require.main === module) {
  (async () => {
    const {getCliClient} = require('sanity/cli');
    const client = getCliClient({apiVersion:'2024-01-01'}).withConfig({useCdn:false, perspective:'raw'});
    if (!client.config().token) throw new Error('Run with: npx sanity exec scripts/add-hot-potato-mode.cjs --with-user-token');
    await addHotPotatoMode(client, {dryRun:process.argv.includes('--dry-run')});
  })().catch(error => {console.error(`Hot Potato import stopped: ${error.message}`); process.exitCode = 1;});
}
