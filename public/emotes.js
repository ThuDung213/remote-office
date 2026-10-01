// ---------- Emotes: little actions for fun ----------
// Press a number key (or click the 😄 bar) and your character does something
// everyone in the room can see: a bubble over your head, and for some of them
// the character itself moves (jumping, dancing, spinning).
//
// Loaded after app.js; uses its globals (socket, myId, ctx, toast, ...).

const EMOTES = [
  { id: 'wave',    icon: '👋', name: 'Wave',      move: null },
  { id: 'yes',     icon: '👍', name: 'Thumbs up', move: null },
  { id: 'laugh',   icon: '😂', name: 'Laugh',     move: 'shake' },
  { id: 'heart',   icon: '❤️', name: 'Heart',     move: null },
  { id: 'party',   icon: '🎉', name: 'Party',     move: 'jump' },
  { id: 'confused', icon: '❓', name: 'Confused', move: null },
  { id: 'jump',    icon: '🦘', name: 'Jump',      move: 'jump' },
  { id: 'dance',   icon: '💃', name: 'Dance',     move: 'dance' }
];
const EMOTE_MS = 2600;        // how long the bubble and the movement last
const EMOTE_COOLDOWN = 1500;  // one emote per person per 1.5 s

const emoteById = Object.fromEntries(EMOTES.map((e) => [e.id, e]));
const emotes = {}; // userId -> { id, at }  (at = performance.now())
let lastEmoteSent = 0;

function sendEmote(id) {
  if (!emoteById[id] || !socket) return;
  const now = performance.now();
  if (now - lastEmoteSent < EMOTE_COOLDOWN) return;
  lastEmoteSent = now;
  socket.emit('emote', { id });
  emotes[myId] = { id, at: now }; // show it immediately, don't wait for the server
}

// ---- the bar of buttons under the map ----
function buildEmoteBar() {
  const bar = document.getElementById('emote-bar');
  bar.innerHTML = '';
  EMOTES.forEach((e, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'emote-btn';
    btn.innerHTML = `<span>${e.icon}</span><small>${i + 1}</small>`;
    btn.title = `${e.name} (key ${i + 1})`;
    btn.addEventListener('click', () => sendEmote(e.id));
    bar.appendChild(btn);
  });
}

function initEmotes() {
  buildEmoteBar();
  document.getElementById('toggle-emotes').addEventListener('click', () => {
    document.getElementById('emote-bar').classList.toggle('hidden');
  });

  // number keys 1..8 - but not while a menu or dialog is open, where the
  // numbers already pick a coffee or a snack
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.repeat) return;
    if (menuOpenFor || dialogOpen()) return;
    const n = Number(e.key);
    if (n >= 1 && n <= EMOTES.length) sendEmote(EMOTES[n - 1].id);
  });

  socket.on('emote', ({ from, id }) => {
    if (!emoteById[id]) return;
    emotes[from] = { id, at: performance.now() };
  });
}

// ---- drawing ----
// How far the body should be moved this frame, 0 when there's no emote.
// Called from drawAvatar before the character is drawn.
function emoteMotion(userId) {
  const active = emotes[userId];
  if (!active) return null;
  const t = (performance.now() - active.at) / EMOTE_MS;
  if (t > 1) { delete emotes[userId]; return null; }
  const move = emoteById[active.id].move;
  if (move === 'jump') return { lift: Math.abs(Math.sin(t * Math.PI * 3)) * 14 };
  if (move === 'dance') return { lean: Math.sin(t * Math.PI * 8) * 7, lift: Math.abs(Math.sin(t * Math.PI * 8)) * 4 };
  if (move === 'shake') return { lean: Math.sin(t * Math.PI * 14) * 2.5 };
  return {};
}

// The bubble over someone's head: pops up, floats, then fades away.
function drawEmoteBubble(x, headTop, userId) {
  const active = emotes[userId];
  if (!active) return;
  const t = (performance.now() - active.at) / EMOTE_MS;
  if (t > 1) return;
  const grow = t < 0.12 ? t / 0.12 : 1;          // small pop at the start
  const fade = t > 0.75 ? (1 - t) / 0.25 : 1;    // fade out at the end
  ctx.save();
  ctx.globalAlpha = Math.max(0, fade);
  ctx.textAlign = 'center';
  ctx.font = `${Math.round(20 * grow)}px sans-serif`;
  ctx.fillText(emoteById[active.id].icon, x, headTop - 18 - t * 8);
  ctx.restore();
}
