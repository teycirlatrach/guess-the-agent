// Guess the Agent 5v5 - game server
// Express serves the website, Socket.IO keeps every phone in sync.
// The server is the only one who knows the answer: phones only get clues.

const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Server } = require('socket.io');

let sharp = null;
try {
  sharp = require('sharp');
} catch (e) {
  console.warn('[warn] sharp is not installed: pictures will be blurred in the browser instead (easier to cheat).');
}

const AGENTS = require('./data/agents.json');
const PORT = process.env.PORT || 3000;
const FAST_TEST = process.env.FAST_TEST === '1'; // used by scripts/bots.js to play quick matches

// ---------- Game settings ----------
const MODES = ['blur', 'zoom', 'ability', 'hints', 'mix'];
const ROUND_CHOICES = [5, 10, 15, 20];
const TIME_CHOICES = FAST_TEST ? [6, 20, 30, 45] : [20, 30, 45];
const TEAM_MAX = 5;
const REVEAL_MS = FAST_TEST ? 1000 : 6000; // how long the answer stays on screen
const STEP_MS = FAST_TEST ? 1000 : 5000; // blur/zoom gets easier every 5 seconds
const BG = '#0F1923';

const AGENT_DIR = path.join(__dirname, 'assets', 'agents');
const ABILITY_DIR = path.join(__dirname, 'assets', 'abilities');

// ---------- Web server ----------
const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
// Three.js (the 3D background) is served straight from node_modules

// Names only, for the autocomplete (no pictures, so nothing to cheat with)
app.get('/api/agents', (req, res) => {
  res.json(AGENTS.map((a) => a.name).sort((a, b) => a.localeCompare(b)));
});

// Every clue picture gets a random one-time URL, so its name never gives the agent away.
const clueStore = new Map(); // token -> { buf, type, room }
function storeImage(roomCode, buf, type) {
  const token = crypto.randomBytes(12).toString('hex');
  clueStore.set(token, { buf, type, room: roomCode });
  return '/clue/' + token;
}
function clearRoomImages(roomCode) {
  for (const [token, c] of clueStore) if (c.room === roomCode) clueStore.delete(token);
}
app.get('/clue/:token', (req, res) => {
  const c = clueStore.get(req.params.token);
  if (!c) return res.status(404).end();
  res.set('Cache-Control', 'no-store');
  res.type(c.type).send(c.buf);
});

// ---------- Picture helpers ----------
function portraitFile(agent) {
  return path.join(AGENT_DIR, agent.id + '.png');
}
function abilityIconFile(agent, index) {
  // index 0-2 = basic abilities, 3 = ultimate
  const f = path.join(ABILITY_DIR, `${agent.id}-${index}.png`);
  return fs.existsSync(f) ? f : null;
}

async function clearPicture(file) {
  if (!sharp) return { buf: fs.readFileSync(file), type: 'png' };
  const buf = await sharp(file).flatten({ background: BG }).resize({ width: 500 }).jpeg({ quality: 85 }).toBuffer();
  return { buf, type: 'jpeg' };
}

async function blurLevels(file) {
  const sigmas = [40, 28, 18, 11, 6, 2.5];
  if (!sharp) {
    const buf = fs.readFileSync(file);
    return sigmas.map((s) => ({ buf, type: 'png', cssBlur: Math.round(s / 2) }));
  }
  const base = await sharp(file).flatten({ background: BG }).resize({ width: 500 }).toBuffer();
  return Promise.all(
    sigmas.map(async (s) => ({ buf: await sharp(base).blur(s).jpeg({ quality: 80 }).toBuffer(), type: 'jpeg' }))
  );
}

async function zoomLevels(file) {
  const factors = [5, 3.6, 2.6, 1.9, 1.4, 1];
  if (!sharp) {
    const buf = fs.readFileSync(file);
    return factors.map((f) => ({ buf, type: 'png', cssZoom: f }));
  }
  const base = await sharp(file).flatten({ background: BG }).resize({ width: 800 }).toBuffer();
  const { width: W, height: H } = await sharp(base).metadata();
  // Random spot in the top half of the picture (where the face usually is)
  const cx = W * (0.3 + Math.random() * 0.4);
  const cy = H * (0.12 + Math.random() * 0.33);
  return Promise.all(
    factors.map(async (f) => {
      const w = Math.round(W / f);
      const h = Math.round(H / f);
      const left = Math.max(0, Math.min(W - w, Math.round(cx - w / 2)));
      const top = Math.max(0, Math.min(H - h, Math.round(cy - h / 2)));
      const buf = await sharp(base)
        .extract({ left, top, width: w, height: h })
        .resize({ width: 500, height: Math.round((500 * H) / W), fit: 'fill' })
        .jpeg({ quality: 80 })
        .toBuffer();
      return { buf, type: 'jpeg' };
    })
  );
}

// ---------- Rooms ----------
const rooms = new Map(); // code -> room
const playerRoom = new Map(); // playerId -> room code

const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
function newRoomCode() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function cleanName(name) {
  return String(name || '').replace(/[<>]/g, '').trim().slice(0, 16) || 'Player';
}
function normalize(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}
function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}
function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function teamCount(room, team) {
  return [...room.players.values()].filter((p) => p.team === team).length;
}

function createRoom(host) {
  const room = {
    code: newRoomCode(),
    hostId: host.id,
    players: new Map(),
    settings: { mode: 'mix', rounds: 10, time: 30 },
    phase: 'lobby', // lobby | loading | round | reveal | end
    roundNum: 0,
    round: null,
    reveal: null,
    usedAgents: new Set(),
    teamScores: { attack: 0, defense: 0 },
    timers: [],
    seq: 0, // changes every time a round starts or the game resets
    emptySince: null,
  };
  rooms.set(room.code, room);
  return room;
}

function addPlayer(room, id, name, socketId) {
  const team = teamCount(room, 'attack') <= teamCount(room, 'defense') ? 'attack' : 'defense';
  const player = { id, name: cleanName(name), team, socketId, connected: true, score: 0, found: false, roundPoints: 0, lastGuess: 0, leftAt: null };
  room.players.set(id, player);
  playerRoom.set(id, room.code);
  room.emptySince = null;
  return player;
}

function removePlayer(room, playerId) {
  room.players.delete(playerId);
  playerRoom.delete(playerId);
  if (room.players.size === 0) {
    deleteRoom(room);
    return;
  }
  if (room.hostId === playerId) passHost(room);
  if (room.phase !== 'lobby' && room.phase !== 'end') {
    // A team became empty in the middle of a match: keep playing, the scores stay.
    maybeEndRoundEarly(room);
  }
  broadcast(room);
}

function passHost(room) {
  const next = [...room.players.values()].find((p) => p.connected) || [...room.players.values()][0];
  if (next) room.hostId = next.id;
}

function deleteRoom(room) {
  clearTimers(room);
  clearRoomImages(room.code);
  for (const id of room.players.keys()) playerRoom.delete(id);
  rooms.delete(room.code);
}

function clearTimers(room) {
  room.timers.forEach(clearTimeout);
  room.timers = [];
}
function later(room, ms, fn) {
  room.timers.push(setTimeout(fn, ms));
}

// ---------- What each phone sees ----------
function viewFor(room, me) {
  const players = [...room.players.values()].map((p) => ({
    id: p.id,
    name: p.name,
    team: p.team,
    connected: p.connected,
    score: p.score,
    found: p.found,
    roundPoints: p.roundPoints,
  }));
  const view = {
    code: room.code,
    phase: room.phase,
    hostId: room.hostId,
    you: { id: me.id, team: me.team, isHost: room.hostId === me.id, found: me.found },
    players,
    settings: room.settings,
    choices: { modes: MODES, rounds: ROUND_CHOICES, times: TIME_CHOICES },
    teamScores: room.teamScores,
    roundNum: room.roundNum,
    serverNow: Date.now(),
  };
  if (room.round && (room.phase === 'round' || room.phase === 'reveal')) {
    const r = room.round;
    view.round = { num: r.num, total: room.settings.rounds, mode: r.mode, duration: r.duration, endsAt: r.endsAt, clue: r.steps[r.stepIdx] };
  }
  if (room.phase === 'reveal') view.reveal = room.reveal;
  if (room.phase === 'end') {
    const ranked = players.filter((p) => p.team).sort((a, b) => b.score - a.score);
    const { attack, defense } = room.teamScores;
    view.final = { winner: attack === defense ? 'draw' : attack > defense ? 'attack' : 'defense', top: ranked.slice(0, 3) };
  }
  return view;
}

function broadcast(room) {
  for (const p of room.players.values()) {
    if (p.socketId) io.to(p.socketId).emit('state', viewFor(room, p));
  }
}

// ---------- Rounds ----------
function pickAgent(room) {
  let left = AGENTS.filter((a) => !room.usedAgents.has(a.id));
  if (left.length === 0) {
    room.usedAgents.clear();
    left = AGENTS;
  }
  const agent = pick(left);
  room.usedAgents.add(agent.id);
  return agent;
}

// Builds the list of clue "steps" for one round, plus when each step appears.
async function buildClue(room, agent, mode, duration) {
  const file = portraitFile(agent);
  const third = Math.round(duration / 3);
  if (mode === 'blur' || mode === 'zoom') {
    const levels = mode === 'blur' ? await blurLevels(file) : await zoomLevels(file);
    return {
      steps: levels.map((l) => ({ kind: 'image', src: storeImage(room.code, l.buf, l.type), cssBlur: l.cssBlur || 0, cssZoom: l.cssZoom || 1 })),
      times: levels.map((_, i) => i * STEP_MS),
    };
  }
  if (mode === 'ability') {
    const order = shuffle([0, 1, 2]).slice(0, 2).concat(3); // 2 random basic abilities, then the ultimate
    const items = order.map((i) => {
      const icon = abilityIconFile(agent, i);
      return {
        label: i === 3 ? 'Ultimate' : 'Ability',
        value: i === 3 ? agent.ultimate : agent.abilities[i],
        icon: icon ? storeImage(room.code, fs.readFileSync(icon), 'png') : null,
      };
    });
    return { steps: [items.slice(0, 1), items.slice(0, 2), items].map((list) => ({ kind: 'list', items: list })), times: [0, third, third * 2] };
  }
  // hints
  const items = [
    { label: 'Role', value: agent.role },
    { label: 'Origin', value: agent.origin || 'Unknown' },
    { label: 'Ultimate', value: agent.ultimate },
  ];
  return { steps: [items.slice(0, 1), items.slice(0, 2), items].map((list) => ({ kind: 'list', items: list })), times: [0, third, third * 2] };
}

async function startRound(room) {
  clearTimers(room);
  clearRoomImages(room.code);
  const seq = ++room.seq;
  room.roundNum += 1;
  room.phase = 'loading';
  const mode = room.settings.mode === 'mix' ? pick(['blur', 'zoom', 'ability', 'hints']) : room.settings.mode;
  const agent = pickAgent(room);
  const duration = room.settings.time * 1000;

  let clue, reveal;
  try {
    clue = await buildClue(room, agent, mode, duration);
    const clear = await clearPicture(portraitFile(agent));
    reveal = { name: agent.name, role: agent.role, origin: agent.origin, ultimate: agent.ultimate, image: storeImage(room.code, clear.buf, clear.type) };
  } catch (err) {
    console.error('Could not build the clue for', agent.name, err);
    clue = { steps: [{ kind: 'list', items: [{ label: 'Role', value: agent.role }] }], times: [0] };
    reveal = { name: agent.name, role: agent.role, origin: agent.origin, ultimate: agent.ultimate, image: null };
  }
  if (seq !== room.seq || !rooms.has(room.code)) return; // the game was reset while we were loading

  for (const p of room.players.values()) {
    p.found = false;
    p.roundPoints = 0;
  }
  const now = Date.now();
  room.round = { num: room.roundNum, mode, agentId: agent.id, answer: normalize(agent.name), duration, startedAt: now, endsAt: now + duration, steps: clue.steps, stepIdx: 0 };
  room.reveal = reveal;
  room.phase = 'round';

  clue.times.forEach((t, i) => {
    if (i === 0 || t >= duration) return;
    later(room, t, () => {
      if (room.phase !== 'round' || seq !== room.seq) return;
      room.round.stepIdx = i;
      broadcast(room);
    });
  });
  later(room, duration, () => endRound(room, seq));
  broadcast(room);
}

function endRound(room, seq) {
  if (room.phase !== 'round' || seq !== room.seq) return;
  clearTimers(room);
  room.phase = 'reveal';
  broadcast(room);
  later(room, REVEAL_MS, () => {
    if (seq !== room.seq) return;
    if (room.roundNum >= room.settings.rounds) {
      room.phase = 'end';
      broadcast(room);
    } else {
      startRound(room);
    }
  });
}

function maybeEndRoundEarly(room) {
  if (room.phase !== 'round') return;
  const active = [...room.players.values()].filter((p) => p.connected);
  if (active.length > 0 && active.every((p) => p.found)) endRound(room, room.seq);
}

function resetGame(room) {
  clearTimers(room);
  clearRoomImages(room.code);
  room.seq += 1;
  room.phase = 'lobby';
  room.roundNum = 0;
  room.round = null;
  room.reveal = null;
  room.usedAgents.clear();
  room.teamScores = { attack: 0, defense: 0 };
  for (const p of room.players.values()) {
    p.score = 0;
    p.found = false;
    p.roundPoints = 0;
  }
}

// ---------- Socket events ----------
io.on('connection', (socket) => {
  const playerId = String(socket.handshake.auth?.playerId || '').slice(0, 64);
  if (!playerId) return socket.disconnect();

  const getRoom = () => rooms.get(playerRoom.get(playerId));
  const getMe = () => getRoom()?.players.get(playerId);
  const fail = (message) => socket.emit('problem', message);

  // Coming back after a reload? Put the player back in their room.
  {
    const room = getRoom();
    const me = getMe();
    if (room && me) {
      me.socketId = socket.id;
      me.connected = true;
      me.leftAt = null;
      room.emptySince = null;
      broadcast(room);
    } else {
      socket.emit('state', null);
    }
  }

  socket.on('createRoom', ({ name } = {}) => {
    const old = getRoom();
    if (old) removePlayer(old, playerId);
    const room = createRoom({ id: playerId });
    addPlayer(room, playerId, name, socket.id);
    broadcast(room);
  });

  socket.on('joinRoom', ({ code, name } = {}) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room) return fail('No room with this code.');
    if (room.players.has(playerId)) return broadcast(room);
    if (teamCount(room, 'attack') >= TEAM_MAX && teamCount(room, 'defense') >= TEAM_MAX) return fail('This room is full (5 vs 5).');
    const old = getRoom();
    if (old) removePlayer(old, playerId);
    addPlayer(room, playerId, name, socket.id);
    broadcast(room);
  });

  socket.on('switchTeam', (team) => {
    const room = getRoom();
    const me = getMe();
    if (!room || !me || !['attack', 'defense'].includes(team) || me.team === team) return;
    if (room.phase !== 'lobby') return fail('You can only switch team in the lobby.');
    if (teamCount(room, team) >= TEAM_MAX) return fail('That team is full.');
    me.team = team;
    broadcast(room);
  });

  socket.on('updateSettings', (s = {}) => {
    const room = getRoom();
    if (!room || room.hostId !== playerId || room.phase !== 'lobby') return;
    if (MODES.includes(s.mode)) room.settings.mode = s.mode;
    if (ROUND_CHOICES.includes(Number(s.rounds))) room.settings.rounds = Number(s.rounds);
    if (TIME_CHOICES.includes(Number(s.time))) room.settings.time = Number(s.time);
    broadcast(room);
  });

  socket.on('startGame', () => {
    const room = getRoom();
    if (!room || room.hostId !== playerId || room.phase !== 'lobby') return;
    if (teamCount(room, 'attack') < 1 || teamCount(room, 'defense') < 1) return fail('Each team needs at least 1 player.');
    resetGame(room);
    startRound(room);
  });

  socket.on('guess', (text) => {
    const room = getRoom();
    const me = getMe();
    if (!room || !me || room.phase !== 'round' || me.found) return;
    const now = Date.now();
    if (now - me.lastGuess < 300) return; // no spamming
    me.lastGuess = now;
    if (normalize(text) === room.round.answer) {
      const timeLeft = Math.max(0, room.round.endsAt - now);
      const points = Math.round(10 + (90 * timeLeft) / room.round.duration);
      me.found = true;
      me.roundPoints = points;
      me.score += points;
      room.teamScores[me.team] += points;
      socket.emit('guessResult', { correct: true, points });
      broadcast(room);
      maybeEndRoundEarly(room);
    } else {
      socket.emit('guessResult', { correct: false });
    }
  });

  socket.on('playAgain', () => {
    const room = getRoom();
    if (!room || room.hostId !== playerId || room.phase !== 'end') return;
    resetGame(room);
    broadcast(room);
  });

  socket.on('leaveRoom', () => {
    const room = getRoom();
    if (room) removePlayer(room, playerId);
    socket.emit('state', null);
  });

  socket.on('disconnect', () => {
    const room = getRoom();
    const me = getMe();
    if (!room || !me || me.socketId !== socket.id) return;
    me.connected = false;
    me.socketId = null;
    me.leftAt = Date.now();
    broadcast(room);
    maybeEndRoundEarly(room);
    if ([...room.players.values()].every((p) => !p.connected)) room.emptySince = Date.now();
  });
});

// Every 5 seconds: give the host role away if the host is gone, remove players who left the lobby,
// and delete rooms that have been empty for 30 minutes.
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (room.emptySince && now - room.emptySince > 30 * 60 * 1000) {
      deleteRoom(room);
      continue;
    }
    const host = room.players.get(room.hostId);
    if (host && !host.connected && now - host.leftAt > 10000) {
      const next = [...room.players.values()].find((p) => p.connected);
      if (next) {
        room.hostId = next.id;
        broadcast(room);
      }
    }
    if (room.phase === 'lobby') {
      for (const p of [...room.players.values()]) {
        if (!p.connected && now - p.leftAt > 60000 && room.players.size > 1) removePlayer(room, p.id);
      }
    }
  }
}, 5000);

server.listen(PORT, () => {
  console.log(`Guess the Agent is running on http://localhost:${PORT}`);
  if (FAST_TEST) console.log('FAST_TEST mode: short rounds for the bot test.');
});
