// Bot test: 10 fake players (5 per team) play a 5-round match in each of the 5 modes.
// 1) Start the server in test mode:   FAST_TEST=1 npm start      (Windows PowerShell: $env:FAST_TEST=1; npm start)
// 2) In another terminal:             npm run bots
const { io } = require('socket.io-client');
const AGENTS = require('../data/agents.json');

const URL = process.env.URL || 'http://localhost:3000';
const MODES = ['blur', 'zoom', 'ability', 'hints', 'mix'];
const NAMES = AGENTS.map((a) => a.name);
let failures = 0;

function check(ok, message) {
  if (!ok) {
    failures++;
    console.log('  FAIL:', message);
  }
}

function makeBot(i) {
  const socket = io(URL, { auth: { playerId: 'bot-' + i + '-' + Date.now() }, forceNew: true });
  const bot = { i, socket, state: null };
  socket.on('state', (s) => (bot.state = s));
  socket.on('problem', (m) => console.log(`  bot ${i} problem: ${m}`));
  return bot;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 60000, what = 'condition') {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > ms) throw new Error('Timed out waiting for ' + what);
    await wait(50);
  }
}

async function fetchOk(path) {
  const res = await fetch(URL + path);
  return res.ok;
}

(async () => {
  const bots = Array.from({ length: 10 }, (_, i) => makeBot(i));
  await until(() => bots.every((b) => b.socket.connected), 10000, 'connections');
  const host = bots[0];
  host.socket.emit('createRoom', { name: 'Host' });
  await until(() => host.state && host.state.code, 5000, 'room');
  const code = host.state.code;
  console.log('Room', code);
  for (const b of bots.slice(1)) b.socket.emit('joinRoom', { code, name: 'Bot' + b.i });
  await until(() => host.state.players.length === 10, 5000, '10 players');
  const teams = host.state.players.reduce((t, p) => ((t[p.team] = (t[p.team] || 0) + 1), t), {});
  check(teams.attack === 5 && teams.defense === 5, 'teams should be 5 vs 5, got ' + JSON.stringify(teams));

  // An 11th player must be refused
  const extra = makeBot(99);
  await until(() => extra.socket.connected, 5000, 'extra bot');
  let refused = false;
  extra.socket.on('problem', () => (refused = true));
  extra.socket.emit('joinRoom', { code, name: 'Extra' });
  await wait(500);
  check(refused, '11th player should be refused');
  extra.socket.close();

  for (const mode of MODES) {
    host.socket.emit('updateSettings', { mode, rounds: 5, time: 6 });
    await until(() => host.state.settings.mode === mode, 3000, 'settings');
    host.socket.emit('startGame');
    const seenRounds = new Set();
    const seenModes = new Set();
    let imagesChecked = 0;

    // Bots guess a random agent every 400 ms
    const guessLoop = setInterval(() => {
      for (const b of bots) if (b.state && b.state.phase === 'round' && !b.state.you.found) b.socket.emit('guess', NAMES[Math.floor(Math.random() * NAMES.length)]);
    }, 400);

    await until(
      () => {
        const s = host.state;
        if (s.phase === 'round' && s.round) {
          seenRounds.add(s.round.num);
          seenModes.add(s.round.mode);
          // the answer must never be sent to the phones during a round
          check(!s.reveal, 'answer sent during a round');
        }
        return s.phase === 'end';
      },
      120000,
      mode + ' match end'
    );
    clearInterval(guessLoop);

    const s = host.state;
    const playerSum = s.players.filter((p) => p.team === 'attack').reduce((a, p) => a + p.score, 0);
    check(playerSum === s.teamScores.attack, `${mode}: attack score ${s.teamScores.attack} != sum of players ${playerSum}`);
    check(seenRounds.size === 5, `${mode}: saw rounds ${[...seenRounds]}`);
    if (mode !== 'mix') check(seenModes.size === 1 && seenModes.has(mode), `${mode}: wrong modes ${[...seenModes]}`);
    check(['attack', 'defense', 'draw'].includes(s.final.winner), `${mode}: no winner`);
    console.log(`${mode.padEnd(8)} OK  rounds=${seenRounds.size} modes=${[...seenModes].join(',')} score A ${s.teamScores.attack} - D ${s.teamScores.defense}`);
    host.socket.emit('playAgain');
    await until(() => host.state.phase === 'lobby', 3000, 'back to lobby');
  }

  // Reconnect test: a bot reloads (new socket, same id) and lands back in the room
  const old = bots[3];
  const id = old.socket.auth.playerId;
  old.socket.close();
  const again = io(URL, { auth: { playerId: id }, forceNew: true });
  let back = null;
  again.on('state', (s) => (back = s));
  await until(() => back && back.code === code, 5000, 'reconnect');
  console.log('reconnect OK');
  again.close();

  // Image test: start one blur round, fetch the clue picture, and check its URL hides the agent
  host.socket.emit('updateSettings', { mode: 'blur', rounds: 5, time: 6 });
  await wait(200);
  host.socket.emit('startGame');
  await until(() => host.state.phase === 'round' && host.state.round.clue, 10000, 'blur round');
  const src = host.state.round.clue.src;
  check(/^\/clue\/[a-f0-9]{24}$/.test(src), 'clue URL should be random: ' + src);
  check(await fetchOk(src), 'clue image should load');
  console.log('clue image OK', src);

  bots.forEach((b) => b.socket.close());
  console.log(failures ? `\n${failures} problem(s) found` : '\nAll tests passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
