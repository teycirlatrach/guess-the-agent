// Guess the Agent - phone side
// The phone only shows what the server sends: it never knows the answer before the reveal.

const $ = (id) => document.getElementById(id);

// A permanent id for this phone, so a reload puts you back in your room
let playerId = localStorage.getItem('gta-player-id');
if (!playerId) {
  playerId = (crypto.randomUUID && crypto.randomUUID()) || String(Math.random()).slice(2) + Date.now();
  localStorage.setItem('gta-player-id', playerId);
}

const socket = io({ auth: { playerId } });
let state = null; // last state from the server
let clockOffset = 0; // server time - phone time
let agentNames = [];
let screen = 'home';
let lastScreen = 'home';
let lastRoundKey = '';
let lastTick = -1;

fetch('/api/agents').then((r) => r.json()).then((names) => (agentNames = names));

// Room code from an invite link (?room=ABCD)
document.body.dataset.screen = 'home';
const urlCode = new URLSearchParams(location.search).get('room');
if (urlCode) $('join-code').value = urlCode.toUpperCase().slice(0, 4);
$('nickname').value = localStorage.getItem('gta-nickname') || '';

// ---------- Logo intro (once per visit, tap to skip) ----------
(function intro() {
  const box = $('intro');
  if (sessionStorage.getItem('gta-intro-seen') || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  sessionStorage.setItem('gta-intro-seen', '1');
  // split the title into letters that fly in one by one
  const words = ['Guess', 'the', 'Agent'];
  let i = 0;
  $('intro-title').innerHTML = words
    .map((w) => `<span style="display:inline-block" class="${w === 'Agent' ? 'agent' : ''}">` +
      [...w].map((ch) => `<span style="animation-delay:${1.15 + 0.06 * i++}s">${ch}</span>`).join('') + '</span>')
    .join(' ');
  box.classList.remove('hidden');
  document.body.classList.add('intro-on'); // hide the page until the logo is done
  const showPage = () => document.body.classList.remove('intro-on');
  setTimeout(showPage, 3400);
  const end = () => box.classList.add('hidden');
  box.addEventListener('click', () => {
    showPage();
    box.classList.add('skip');
    setTimeout(end, 350);
  });
  box.addEventListener('animationend', (e) => { if (e.animationName === 'intro-out') end(); });
})();

// ---------- Screens ----------
function show(name) {
  if (name !== screen) lastScreen = screen;
  screen = name;
  document.body.dataset.screen = name;
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + name));
}
document.querySelectorAll('[data-go]').forEach((b) =>
  b.addEventListener('click', () => show(b.dataset.go === 'back' ? (lastScreen === 'howto' ? 'home' : lastScreen) : b.dataset.go))
);

function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), 2600);
}

const MODE_NAMES = { blur: 'Blur', zoom: 'Zoom', ability: 'Ability', hints: 'Hints', mix: 'Mix' };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- Sounds (Web Audio, no files) ----------
let audio = null;
function beep(freq, ms, type = 'sine', volume = 0.15) {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(volume, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + ms / 1000);
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + ms / 1000);
  } catch (e) { /* no sound on this phone */ }
}
const sounds = {
  tick: () => beep(880, 80, 'square', 0.06),
  right: () => { beep(660, 120); setTimeout(() => beep(990, 200), 110); },
  wrong: () => beep(160, 220, 'sawtooth', 0.08),
  reveal: () => beep(520, 250, 'triangle'),
};
document.addEventListener('pointerdown', () => { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); }, { once: true });

// ---------- Home ----------
function nickname() {
  const n = $('nickname').value.trim();
  if (!n) {
    toast('Type a nickname first');
    $('nickname').focus();
    return null;
  }
  localStorage.setItem('gta-nickname', n);
  return n;
}
$('btn-create').onclick = () => {
  const name = nickname();
  if (name) socket.emit('createRoom', { name });
};
$('btn-join').onclick = () => {
  const name = nickname();
  const code = $('join-code').value.trim().toUpperCase();
  if (!name) return;
  if (code.length !== 4) return toast('The room code has 4 letters');
  socket.emit('joinRoom', { code, name });
};
$('join-code').addEventListener('input', (e) => (e.target.value = e.target.value.toUpperCase()));

// ---------- Lobby ----------
document.querySelectorAll('[data-team]').forEach((b) => (b.onclick = () => socket.emit('switchTeam', b.dataset.team)));
['set-mode', 'set-rounds', 'set-time'].forEach((id) =>
  $(id).addEventListener('change', () =>
    socket.emit('updateSettings', { mode: $('set-mode').value, rounds: $('set-rounds').value, time: $('set-time').value })
  )
);
$('btn-start').onclick = () => socket.emit('startGame');
$('btn-leave').onclick = $('btn-leave2').onclick = () => socket.emit('leaveRoom');
$('btn-quit').onclick = () => {
  if (confirm('Tu veux vraiment quitter le match ?')) socket.emit('leaveRoom');
};
$('btn-again').onclick = () => socket.emit('playAgain');
$('btn-share').onclick = async () => {
  const link = `${location.origin}/?room=${state.code}`;
  try {
    if (navigator.share) await navigator.share({ title: 'Guess the Agent', text: `Join my room ${state.code}`, url: link });
    else {
      await navigator.clipboard.writeText(link);
      toast('Invite link copied');
    }
  } catch (e) { /* share cancelled */ }
};

function fillSelect(select, values, labels, current) {
  const html = values.map((v) => `<option value="${v}">${labels ? labels(v) : v}</option>`).join('');
  if (select.dataset.html !== html) {
    select.innerHTML = html;
    select.dataset.html = html;
  }
  select.value = String(current);
}

function renderLobby() {
  $('lobby-code').textContent = state.code;
  for (const team of ['attack', 'defense']) {
    const members = state.players.filter((p) => p.team === team);
    $('count-' + team).textContent = `${members.length}/5`;
    $('list-' + team).innerHTML = members
      .map((p) => `<li class="${p.id === state.you.id ? 'me' : ''} ${p.connected ? '' : 'off'}">${p.id === state.hostId ? '<span class="crown">★</span>' : ''}${esc(p.name)}</li>`)
      .join('');
    document.querySelector(`[data-team="${team}"]`).classList.toggle('hidden', state.you.team === team);
  }
  const c = state.choices;
  fillSelect($('set-mode'), c.modes, (m) => MODE_NAMES[m], state.settings.mode);
  fillSelect($('set-rounds'), c.rounds, null, state.settings.rounds);
  fillSelect($('set-time'), c.times, (t) => t + 's', state.settings.time);
  const host = state.you.isHost;
  ['set-mode', 'set-rounds', 'set-time'].forEach((id) => ($(id).disabled = !host));
  $('btn-start').classList.toggle('hidden', !host);
  $('lobby-wait').classList.toggle('hidden', host);
  const ready = ['attack', 'defense'].every((t) => state.players.some((p) => p.team === t));
  $('btn-start').disabled = !ready;
  $('btn-start').textContent = ready ? 'Start match' : 'Need 1 player per team';
}

// ---------- Game ----------
function renderClue(clue) {
  const box = $('clue');
  if (!clue) {
    box.innerHTML = '<span class="loading">Loading round…</span>';
    return;
  }
  if (clue.kind === 'image') {
    const style = `filter: blur(${clue.cssBlur || 0}px); transform: scale(${clue.cssZoom || 1});`;
    let img = box.querySelector('img');
    if (!img) {
      box.innerHTML = '<img alt="Clue" />';
      img = box.querySelector('img');
    }
    if (img.getAttribute('src') !== clue.src) {
      // load the next picture before swapping, so it never flashes
      const next = new Image();
      next.onload = () => { img.src = clue.src; img.setAttribute('style', style); };
      next.src = clue.src;
    }
    return;
  }
  const html =
    '<ul class="clue-list">' +
    clue.items.map((it) => `<li>${it.icon ? `<img src="${it.icon}" alt="" />` : ''}<div><span>${esc(it.label)}</span><b>${esc(it.value)}</b></div></li>`).join('') +
    '</ul>';
  if (box.dataset.html !== html) {
    box.innerHTML = html;
    box.dataset.html = html;
  }
}

function renderGame() {
  $('score-attack').textContent = state.teamScores.attack;
  $('score-defense').textContent = state.teamScores.defense;
  const r = state.round;
  $('round-label').textContent = r ? `Round ${r.num}/${r.total}` : `Round ${state.roundNum}/${state.settings.rounds}`;
  $('mode-label').textContent = r ? MODE_NAMES[r.mode] : '…';

  const key = r ? `${state.code}-${r.num}` : '';
  if (key !== lastRoundKey) {
    lastRoundKey = key;
    $('clue').innerHTML = '';
    $('clue').dataset.html = '';
    $('guess-input').value = '';
    $('suggestions').innerHTML = '';
  }

  const revealing = state.phase === 'reveal';
  renderClue(state.phase === 'loading' ? null : r && r.clue);
  $('clue').classList.toggle('hidden', revealing);
  $('reveal').classList.toggle('hidden', !revealing);
  if (revealing) {
    const v = state.reveal;
    $('reveal-name').textContent = v.name;
    if (v.image) $('reveal-img').src = v.image;
    $('reveal-img').classList.toggle('hidden', !v.image);
    $('reveal-info').textContent = `${v.role} · ${v.origin || 'Origin unknown'} · Ult: ${v.ultimate}`;
    const scorers = state.players.filter((p) => p.roundPoints > 0).sort((a, b) => b.roundPoints - a.roundPoints);
    $('reveal-points').innerHTML = scorers.length
      ? scorers.map((p) => `<li class="t-${p.team}">${esc(p.name)} +${p.roundPoints}</li>`).join('')
      : '<li>Nobody found it!</li>';
  }

  for (const team of ['attack', 'defense']) {
    $('found-' + team).innerHTML = state.players
      .filter((p) => p.team === team)
      .map((p) => `<li class="${p.found ? 'ok' : ''}">${p.found ? '✓ ' : ''}${esc(p.name)}</li>`)
      .join('');
  }

  const canGuess = state.phase === 'round' && !state.you.found;
  $('guess-form').classList.toggle('hidden', !canGuess);
  $('guess-done').classList.toggle('hidden', canGuess || revealing);
  const me = state.players.find((p) => p.id === state.you.id);
  $('guess-done').textContent = state.you.found ? `Found it! +${me ? me.roundPoints : 0}` : 'Get ready…';
}

// Timer bar, updated every frame
function frame() {
  requestAnimationFrame(frame);
  if (!state || screen !== 'game' || !state.round) return;
  const r = state.round;
  const left = state.phase === 'round' ? Math.max(0, r.endsAt - (Date.now() + clockOffset)) : 0;
  $('timer-fill').style.transform = `scaleX(${left / r.duration})`;
  const secs = Math.ceil(left / 1000);
  $('timer-text').textContent = state.phase === 'round' ? secs : 'Time!';
  $('timer-text').parentElement.classList.toggle('low', state.phase === 'round' && secs <= 5);
  if (state.phase === 'round' && secs <= 5 && secs > 0 && secs !== lastTick && !state.you.found) {
    lastTick = secs;
    sounds.tick();
  }
}
requestAnimationFrame(frame);

// Guessing with autocomplete
let selIndex = -1;
function suggestions() {
  const q = $('guess-input').value.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!q) return [];
  const norm = (n) => n.toLowerCase().replace(/[^a-z0-9]/g, '');
  const starts = agentNames.filter((n) => norm(n).startsWith(q));
  const has = agentNames.filter((n) => !norm(n).startsWith(q) && norm(n).includes(q));
  return starts.concat(has).slice(0, 5);
}
function renderSuggestions() {
  const list = suggestions();
  selIndex = list.length ? 0 : -1;
  $('suggestions').innerHTML = list.map((n, i) => `<li data-name="${esc(n)}" class="${i === selIndex ? 'sel' : ''}">${esc(n)}</li>`).join('');
}
function sendGuess(text) {
  if (!text.trim()) return;
  socket.emit('guess', text);
  $('guess-input').value = '';
  $('suggestions').innerHTML = '';
}
$('guess-input').addEventListener('input', renderSuggestions);
$('guess-input').addEventListener('keydown', (e) => {
  const items = [...$('suggestions').children];
  if (!items.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    selIndex = (selIndex + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((li, i) => li.classList.toggle('sel', i === selIndex));
  }
});
$('suggestions').addEventListener('pointerdown', (e) => {
  const li = e.target.closest('li');
  if (!li) return;
  e.preventDefault();
  sendGuess(li.dataset.name);
});
$('guess-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const items = [...$('suggestions').children];
  sendGuess(items[selIndex] ? items[selIndex].dataset.name : $('guess-input').value);
});

// ---------- End ----------
function renderEnd() {
  const f = state.final;
  $('end-title').textContent = f.winner === 'draw' ? 'Draw!' : `${f.winner === 'attack' ? 'Attack' : 'Defense'} wins`;
  $('end-title').className = 'end-title ' + (f.winner === 'draw' ? '' : 't-' + f.winner);
  $('end-attack').textContent = state.teamScores.attack;
  $('end-defense').textContent = state.teamScores.defense;
  $('end-top').innerHTML = f.top
    .map((p, i) => `<li style="border-color: var(--${p.team})"><span>${['🥇', '🥈', '🥉'][i]} ${esc(p.name)}</span><b>${p.score}</b></li>`)
    .join('');
  $('btn-again').classList.toggle('hidden', !state.you.isHost);
  $('end-wait').classList.toggle('hidden', state.you.isHost);
}

// ---------- Server messages ----------
socket.on('state', (s) => {
  const before = state;
  state = s;
  if (!s) {
    if (screen !== 'howto') show('home');
    return;
  }
  clockOffset = s.serverNow - Date.now();
  if (s.phase === 'lobby') {
    if (screen !== 'howto') show('lobby');
    renderLobby();
    history.replaceState(null, '', `/?room=${s.code}`);
  } else if (s.phase === 'end') {
    show('end');
    renderEnd();
  } else {
    show('game');
    if (s.phase === 'reveal' && before && before.phase !== 'reveal') sounds.reveal();
    if (s.phase === 'round' && (!before || before.phase !== 'round')) lastTick = -1;
    renderGame();
  }
});

socket.on('guessResult', ({ correct, points }) => {
  if (correct) {
    sounds.right();
    toast(`Correct! +${points}`);
  } else {
    sounds.wrong();
    const form = $('guess-form');
    form.classList.remove('wrong');
    void form.offsetWidth;
    form.classList.add('wrong');
  }
});

socket.on('problem', toast);
socket.on('connect_error', () => toast('Connecting to the server…'));
