// Downloads HD agent portraits and ability icons from valorant-api.com (a free community API).
// Run it once on your PC:  npm run fetch-images
// It replaces the small starter portraits in assets/agents and adds icons in assets/abilities.
const fs = require('fs');
const path = require('path');
const AGENTS = require('../data/agents.json');

const API = 'https://valorant-api.com/v1/agents?isPlayableCharacter=true&language=en-US';
const AGENT_DIR = path.join(__dirname, '..', 'assets', 'agents');
const ABILITY_DIR = path.join(__dirname, '..', 'assets', 'abilities');
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

async function download(url, file) {
  if (!url) return false;
  const res = await fetch(url);
  if (!res.ok) return false;
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return true;
}

(async () => {
  fs.mkdirSync(AGENT_DIR, { recursive: true });
  fs.mkdirSync(ABILITY_DIR, { recursive: true });
  const { data } = await (await fetch(API)).json();
  const rows = [];

  for (const agent of AGENTS) {
    const api = data.find((d) => norm(d.displayName) === norm(agent.name));
    if (!api) {
      rows.push({ agent: agent.name, portrait: 'NOT FOUND', icons: 0 });
      continue;
    }
    const portrait = await download(api.fullPortrait || api.displayIcon, path.join(AGENT_DIR, agent.id + '.png'));
    let icons = 0;
    const wanted = [...agent.abilities, agent.ultimate];
    for (let i = 0; i < wanted.length; i++) {
      let ab = api.abilities.find((a) => norm(a.displayName) === norm(wanted[i]));
      if (!ab && i === 3) ab = api.abilities.find((a) => a.slot === 'Ultimate');
      if (ab && (await download(ab.displayIcon, path.join(ABILITY_DIR, `${agent.id}-${i}.png`)))) icons++;
    }
    rows.push({ agent: agent.name, portrait: portrait ? 'OK' : 'missing', icons: `${icons}/4` });
  }
  console.table(rows);
  const missing = rows.filter((r) => r.portrait !== 'OK');
  console.log(missing.length ? `Missing portraits: ${missing.map((r) => r.agent).join(', ')}` : 'All 30 portraits downloaded.');
})().catch((err) => {
  console.error('Could not download the images:', err.message);
  process.exit(1);
});
