// ---------- Config ----------
const COLORS = ['#4f8cff', '#ff6b6b', '#2ecc71', '#f1c40f', '#9b59b6', '#1abc9c', '#e67e22'];
const AVATAR_R = 18;
const SPEED = 3.2;
let MAP_W = 900, MAP_H = 600;
// Size of the canvas: the window onto the world. The office fills the browser
// window, so these follow the window instead of being fixed (see fitCanvas).

// ---------- State ----------
let socket = null;
let myId = null;
let myName = '';
let myColor = COLORS[0]; // = shirt colour of my character
let myRoom = 'main';
let myPos = { x: 120, y: 120 };
let usersInRoom = {}; // id -> user object from server
let keys = {};
let localStream = null;
let localStreamPromise = null;
const peers = {}; // id -> { pc, tile }

// ---------- Join screen: choose your character ----------
// Remember the last look in this browser (wrapped in try: storage can be blocked)
let myLook = (() => {
  try { return sanitizeLook(JSON.parse(localStorage.getItem('remote-office-look'))); } catch (e) { return { ...CHARACTER_PRESETS[0] }; }
})();
function saveLook() {
  try { localStorage.setItem('remote-office-look', JSON.stringify(myLook)); } catch (e) {}
}
const sameLook = (a, b) => Object.keys(a).every((k) => a[k] === b[k]);

// small still picture of a look, used for the preset buttons and the people list
function drawLookIcon(canvas, look, headOnly) {
  const c = canvas.getContext('2d');
  c.clearRect(0, 0, canvas.width, canvas.height);
  c.imageSmoothingEnabled = false;
  // Feet are placed BELOW the bottom edge so only the top part shows:
  // head only (people list), or head to knees (preset buttons).
  const feetBelow = headOnly ? 16 * CHAR_PIXEL : 7 * CHAR_PIXEL;
  drawCharacter(c, canvas.width / 2, canvas.height + feetBelow, look, { facing: 'down' });
}

function buildCharacterPicker() {
  const presetWrap = document.getElementById('char-presets');
  CHARACTER_PRESETS.forEach((preset) => {
    const cv = document.createElement('canvas');
    cv.width = 44; cv.height = 56;
    drawLookIcon(cv, preset);
    cv.addEventListener('click', () => { myLook = { ...preset }; lookChanged(); });
    presetWrap.appendChild(cv);
  });

  const optWrap = document.getElementById('char-options');
  const row = (label, key, values, renderItem) => {
    const r = document.createElement('div');
    r.className = 'char-row';
    r.innerHTML = `<div class="row-label">${label}</div><div class="row-items"></div>`;
    values.forEach((v) => {
      const el = renderItem(v);
      el.dataset.key = key;
      el.dataset.value = String(v);
      el.addEventListener('click', () => { myLook[key] = v; lookChanged(); });
      r.lastChild.appendChild(el);
    });
    optWrap.appendChild(r);
  };
  const swatch = (v) => { const el = document.createElement('div'); el.className = 'color-swatch'; el.style.background = v; return el; };
  const button = (text) => (v) => { const el = document.createElement('button'); el.type = 'button'; el.className = 'style-btn'; el.textContent = text(v); return el; };
  row('Skin', 'skin', CHARACTER_OPTIONS.skin, swatch);
  row('Hair', 'hairStyle', CHARACTER_OPTIONS.hairStyle, button((v) => HAIR_STYLE_NAMES[v]));
  row('Hair / cap colour', 'hairColor', CHARACTER_OPTIONS.hairColor, swatch);
  row('Shirt', 'shirt', CHARACTER_OPTIONS.shirt, swatch);
  row('Trousers', 'pants', CHARACTER_OPTIONS.pants, swatch);
  row('Glasses', 'glasses', [false, true], button((v) => (v ? 'Yes' : 'No')));

  lookChanged();
}

// show which preset / options match the current look
function lookChanged() {
  myColor = myLook.shirt; // the people list and old code still use a single colour
  saveLook();
  document.querySelectorAll('#char-presets canvas').forEach((cv, i) =>
    cv.classList.toggle('selected', sameLook(CHARACTER_PRESETS[i], myLook)));
  document.querySelectorAll('#char-options [data-key]').forEach((el) =>
    el.classList.toggle('selected', String(myLook[el.dataset.key]) === el.dataset.value));
}

// big preview: walks on the spot and turns around every 1.2 seconds.
// Runs only while the character screen is visible; startPreview() wakes it up
// each time that screen is shown.
let previewRunning = false;
function startPreview() {
  if (previewRunning) return;
  previewRunning = true;
  requestAnimationFrame(animatePreview);
}
function animatePreview(ts) {
  const cv = document.getElementById('char-preview');
  if (!cv.offsetParent) { previewRunning = false; return; } // screen hidden: stop animating
  const c = cv.getContext('2d');
  c.clearRect(0, 0, cv.width, cv.height);
  c.imageSmoothingEnabled = false;
  c.save();
  c.scale(2, 2); // twice as big; still whole pixels, so still crisp
  const facing = ['down', 'right', 'up', 'left'][Math.floor(ts / 1200) % 4];
  const walk = Math.sin(ts / 110);
  c.fillStyle = 'rgba(27,35,51,0.12)';
  c.beginPath(); c.ellipse(30, 66, 14, 4, 0, 0, Math.PI * 2); c.fill();
  drawCharacter(c, 30, 66, myLook, { facing, legOffset: walk * 4, bodyBob: Math.abs(walk) * 1.5 });
  c.restore();
  requestAnimationFrame(animatePreview);
}
buildCharacterPicker();

// ---------- Account: log in / sign up ----------
// The server remembers who you are with a login cookie, so after logging in
// once you stay logged in on this browser (30 days).
let authMode = 'login';
let myProfile = null; // { username, email, displayName, look }

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong, please try again.');
  return data;
}

function showStep(step) {
  ['auth-step', 'profile-step', 'loading-step'].forEach((id) =>
    document.getElementById(id).classList.toggle('hidden', id !== step));
}

function setAuthMode(mode) {
  authMode = mode;
  document.querySelectorAll('.auth-tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === mode));
  document.getElementById('display-name-field').classList.toggle('hidden', mode !== 'register');
  // sign up: a real email. Log in: email, or the username of an older account
  const login = document.getElementById('auth-login');
  login.type = mode === 'register' ? 'email' : 'text';
  login.autocomplete = mode === 'register' ? 'email' : 'username';
  document.getElementById('auth-login-label').textContent = mode === 'register' ? 'Email' : 'Email (or an old username)';
  document.getElementById('auth-submit').textContent = mode === 'register' ? 'Sign up' : 'Log in';
  document.getElementById('auth-password').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
  document.getElementById('auth-error').textContent = '';
}
document.querySelectorAll('.auth-tab').forEach((t) => t.addEventListener('click', () => setAuthMode(t.dataset.mode)));
setAuthMode('login');

document.getElementById('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault(); // stay on the page instead of the browser's default form reload
  const btn = document.getElementById('auth-submit');
  const error = document.getElementById('auth-error');
  error.textContent = '';
  btn.disabled = true;
  try {
    const login = document.getElementById('auth-login').value.trim();
    const password = document.getElementById('auth-password').value;
    const body = authMode === 'register' ? { email: login, password } : { login, password };
    if (authMode === 'register') body.displayName = document.getElementById('auth-display').value;
    showProfileStep(await api('POST', '/api/' + authMode, body));
  } catch (err) {
    error.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

function showProfileStep(profile) {
  myProfile = profile;
  document.getElementById('welcome-user').textContent = profile.email || profile.username;
  // accounts made before emails existed can add one here
  document.getElementById('add-email-field').classList.toggle('hidden', !!profile.email);
  document.getElementById('name-input').value = profile.displayName;
  if (profile.look) {
    myLook = sanitizeLook(profile.look);
    lookChanged();
  }
  showStep('profile-step');
  startPreview();
}

document.querySelectorAll('.logout-link').forEach((link) =>
  link.addEventListener('click', async (e) => {
    e.preventDefault();
    try { await api('POST', '/api/logout'); } catch (err) {}
    location.reload();
  }));

// on page load: already logged in? skip straight to the character step
// on page load: already logged in? go straight into the office
api('GET', '/api/me')
  .then((profile) => {
    showProfileStep(profile);
    enterOffice();
  })
  .catch(() => showStep('auth-step'));

document.getElementById('join-btn').addEventListener('click', joinOffice);
document.getElementById('name-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') joinOffice();
});

// "Enter the office" / "Save" button on the character step
async function joinOffice() {
  const btn = document.getElementById('join-btn');
  btn.disabled = true;
  try {
    // save name + character to the account, so every device gets them
    myProfile = await api('PUT', '/api/me', {
      displayName: document.getElementById('name-input').value,
      look: myLook,
      email: myProfile.email ? undefined : document.getElementById('add-email').value.trim()
    });
    showProfileStep(myProfile); // hide the email box once it's saved
  } catch (err) {
    alert(err.message);
    return;
  } finally {
    btn.disabled = false;
  }
  if (socket) socket.emit('refresh-profile'); // already inside: others see the new look
  enterOffice();
}

// Show the office. The first time, also connect and start the game loop.
function enterOffice() {
  myName = myProfile.displayName;
  document.getElementById('join-screen').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  if (socket) return;
  initSocket();
  buildRoomTabs();
  initCanvas();
  initMediaControls();
  initPantry();
  initEmotes();
  initMeetingView();
  initBookings();
  initShell();
  initTouch();
  requestAnimationFrame(loop);
}

// ---------- Shell: the ☰ menu and the people panel ----------
// There is no top bar any more. Everything that used to sit in it lives behind
// the ☰ button, and the people list slides in over the office, so the map can
// use the whole window.
function initShell() {
  const menu = document.getElementById('app-menu');
  const menuBtn = document.getElementById('app-menu-btn');
  const sidebar = document.getElementById('sidebar');
  const peopleBtn = document.getElementById('toggle-people');

  function showMenu(on) {
    menu.classList.toggle('hidden', !on);
    menuBtn.classList.toggle('active', on);
    if (on) showPeople(false); // they share the same corner, so only one at a time
  }
  function showPeople(on) {
    sidebar.classList.toggle('hidden', !on);
    peopleBtn.classList.toggle('active', on);
    if (on) menu.classList.add('hidden'), menuBtn.classList.remove('active');
  }

  menuBtn.addEventListener('click', () => showMenu(menu.classList.contains('hidden')));
  peopleBtn.addEventListener('click', () => showPeople(sidebar.classList.contains('hidden')));
  document.getElementById('close-people').addEventListener('click', () => showPeople(false));

  // picking something from the menu closes it, like any other menu
  menu.querySelectorAll('.menu-row, .room-tab').forEach((el) =>
    el.addEventListener('click', () => showMenu(false))
  );
  // and so does clicking anywhere else on the office
  document.addEventListener('mousedown', (e) => {
    if (menu.classList.contains('hidden')) return;
    if (!menu.contains(e.target) && e.target !== menuBtn && !menuBtn.contains(e.target)) showMenu(false);
  });

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.repeat) return;
    if (e.key === 'Escape') { showMenu(false); showPeople(false); return; }
    if (e.key.toLowerCase() === 'p' && !menuOpenFor && !dialogOpen()) {
      showPeople(sidebar.classList.contains('hidden'));
    }
  });
}

// "Change character" in the ☰ menu: back to the character step, office keeps running
document.getElementById('edit-character').addEventListener('click', () => {
  keys = {}; // don't keep walking while the office is hidden
  showProfileStep(myProfile);
  document.getElementById('join-btn').textContent = 'Save and go back';
  document.getElementById('app').classList.add('hidden');
  document.getElementById('join-screen').classList.remove('hidden');
  startPreview();
});

// ---------- Socket ----------
function initSocket() {
  socket = io();

  socket.on('connect', () => {
    myId = socket.id;
    // who I am comes from the login cookie; the server uses my saved profile
    socket.emit('join');
    socket.emit('set-media', { mic: media.mic, cam: media.cam });
    if (myItem) sendItem(); // after a reconnect, keep holding my coffee
  });

  socket.on('connect_error', (err) => {
    // login expired or logged out elsewhere: back to the login screen
    if (err.message === 'unauthorized') location.reload();
  });

  // the server tells us where we were last time
  socket.on('joined', ({ id, room, x, y, status }) => {
    myId = id;
    myRoom = room;
    if (mySeat) mySeat = null;
    myPos = { x, y };
    camera.placed = false; // jump the camera there instead of gliding
    document.getElementById('status-select').value = status;
  });

  // this account was opened in another tab or device
  // someone waved at a person in this room
  socket.on('poked', ({ from, fromName, to }) => {
    pokes[to] = performance.now();
    if (to !== myId) return;
    playPokePing();
    toast(`👋 ${fromName} poked you!`);
    if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification(`👋 ${fromName} poked you`, { body: 'Remote Office' });
    }
  });

  socket.on('replaced', () => {
    alert('You entered the office from another tab or device, so this tab was disconnected.');
  });

  socket.on('room-state', (list) => {
    const stillHere = new Set(list.map((u) => u.id));
    // clean up peers for users who left visible room list
    Object.keys(peers).forEach((pid) => {
      if (!stillHere.has(pid)) closePeer(pid);
    });
    usersInRoom = {};
    list.forEach((u) => (usersInRoom[u.id] = u));
    renderUserList();
    Object.keys(peers).forEach(refreshPeerTile);
    refreshMeetingView();
  });

  // The server says "peer-near" again every time someone moves (many times a
  // second), so all of this must be safe to call over and over.
  socket.on('peer-near', (peerId) => {
    if (peerId === myId) return;
    wantedPeers.add(peerId);
    if (myId < peerId) {
      getOrCreatePeer(peerId, true); // I start the call
    } else {
      ensureLocalStream(); // the other side starts; just get my camera ready
    }
  });

  socket.on('peer-far', (peerId) => {
    wantedPeers.delete(peerId);
    closePeer(peerId);
  });

  socket.on('peer-left', (peerId) => {
    wantedPeers.delete(peerId);
    closePeer(peerId);
  });

  // Signals from one person are handled strictly one after another (a queue),
  // so an ICE candidate is never added before the offer it belongs to.
  socket.on('rtc-signal', ({ from, signal }) => {
    // a late leftover signal from a call that already ended: ignore it
    const isOffer = signal && signal.sdp && signal.sdp.type === 'offer';
    if (!peers[from] && !pendingPeers[from] && !signalQueues[from] && !isOffer) return;
    signalQueues[from] = (signalQueues[from] || Promise.resolve()).then(async () => {
      try {
        const entry = await getOrCreatePeer(from, false);
        if (!entry) return;
        const pc = entry.pc;
        if (signal.sdp) {
          await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
          if (signal.sdp.type === 'offer') {
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            socket.emit('rtc-signal', { to: from, signal: { sdp: pc.localDescription } });
          }
        } else if (signal.candidate) {
          await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
        }
      } catch (err) {
        console.warn('rtc-signal error', err);
      }
    });
  });
}

// ---------- Private meeting rooms ----------
// Banner at the top while I'm inside one. The actual rule (who connects to
// whom) is decided by the server with canTalk() from private-areas.js.
let bannerKey = '';
function updatePrivateBanner() {
  const area = privateAreaAt(myPos.x, myPos.y);
  const others = area
    ? Object.values(usersInRoom).filter((u) => u.id !== myId && privateAreaAt(u.x, u.y) === area).length
    : 0;
  const key = area ? `${area.id}:${others}` : '';
  if (key === bannerKey) return; // only touch the page when something changed
  bannerKey = key;
  const banner = document.getElementById('private-banner');
  banner.classList.toggle('hidden', !area);
  if (!area) return;
  banner.innerHTML = '';
  const title = document.createElement('b');
  title.textContent = `🔒 ${area.label} · Private`;
  banner.append(title, others
    ? ` — you and ${others} other${others > 1 ? 's' : ''} in here can hear each other; nobody outside can`
    : ' — nobody else is here yet. People outside cannot hear you');
}

// ---------- Room tabs ----------
// All rooms share one world, so a tab is a shortcut that drops you at that
// room's doorstep, and it lights up while you are standing inside the room.
function buildRoomTabs() {
  const wrap = document.getElementById('room-tabs');
  wrap.innerHTML = '';
  ZONES.forEach((zone) => {
    const tab = document.createElement('div');
    tab.className = 'room-tab';
    tab.textContent = zone.label;
    tab.dataset.room = zone.id;
    tab.addEventListener('click', () => goToZone(zone));
    wrap.appendChild(tab);
  });
}

function goToZone(zone) {
  if (mySeat) standUp();
  const size = zoneSize(zone);
  // land on open ground just below the room, never inside its furniture
  myPos = { x: zone.x + size.w / 2, y: Math.min(WORLD.h - AVATAR_R, zone.y + size.h + 40) };
}

let activeZoneId;
function updateActiveTab() {
  const zone = zoneAt(myPos.x, myPos.y);
  const id = zone ? zone.id : null;
  if (id === activeZoneId) return;
  activeZoneId = id;
  document.querySelectorAll('.room-tab').forEach((t) => t.classList.toggle('active', t.dataset.room === id));
}

document.getElementById('status-select').addEventListener('change', (e) => {
  socket.emit('set-status', e.target.value);
});

// ---------- Sidebar ----------
// The server sends the room list many times a second (everyone's position
// changes as they walk). Rebuilding the list that often would destroy the
// buttons in it while you are clicking them, so we only rebuild when something
// the list actually shows has changed.
let userListSignature = '';
function renderUserList() {
  const signature = Object.values(usersInRoom)
    .map((u) => [u.id, u.name, u.status, u.mic, u.cam, JSON.stringify(u.look)].join('~'))
    .sort().join('|');
  if (signature === userListSignature) return;
  userListSignature = signature;
  const list = document.getElementById('user-list');
  const count = document.getElementById('user-count');
  pokeButtons = {};
  const arr = Object.values(usersInRoom);
  count.textContent = arr.length;
  list.innerHTML = '';
  arr.forEach((u) => {
    const li = document.createElement('li');
    const swatch = document.createElement('canvas');
    swatch.className = 'face-icon';
    swatch.width = 40; swatch.height = 40; // drawn big, shown at 22px by CSS
    drawLookIcon(swatch, u.look, true);
    const dot = document.createElement('div');
    dot.className = 'dot ' + (u.status || 'online');
    const label = document.createElement('span');
    label.textContent = u.name + (u.id === myId ? ' (you)' : '');
    li.appendChild(swatch);
    li.appendChild(dot);
    li.appendChild(label);
    if (u.id !== myId) {
      const poke = document.createElement('button');
      poke.type = 'button';
      poke.className = 'poke-btn';
      poke.textContent = '👋';
      poke.title = `Poke ${u.name}`;
      poke.addEventListener('click', () => sendPoke(u.id, u.name));
      pokeButtons[u.id] = poke;
      li.appendChild(poke);
    }
    list.appendChild(li);
  });
}

// ---------- Canvas / movement ----------
// Gather-style rendering: flat top-down (bird's-eye) pixel art, not isometric.
// Two animation techniques are used on purpose, mirroring how real sprite-based
// games work:
//  1) Ambient motion (plant sway, curtain flutter) -> continuous easing with sin().
//  2) Character walk-cycle -> discrete frame stepping (frame 0/1/2), the same
//     idea as flipping through spritesheet columns at a fixed frame rate.
const TILE = 40;

// ---------- World & rooms ----------
// The office is one big open space on a shared ground, with rooms placed on it
// like buildings on a campus - the way Gather maps are usually laid out.
// Everyone shares the space, so walking up to anyone anywhere starts a call.
const WORLD = { w: 2400, h: 1800, ground: 'paving' }; // ground: 'grass' | 'paving' | 'plain'
const ROOM_SIZE = { w: 900, h: 600 }; // hand-drawn rooms, and rooms whose art hasn't loaded yet

// A room is drawn from the first of these it has:
//  - `tiled`: a map made in the Tiled editor (mapeditor.org), saved as JSON (.tmj).
//    Tilesets must be embedded in the map, Tile Layer Format set to CSV, and an
//    object layer named "collision" holds the solid rectangles.
//  - `image`: one top-down picture, with its solid areas listed in `obstacles`
//  - otherwise the hand-drawn floor and decor for that room id
// `x`/`y` place the room in the world. `scale` converts art pixels to world
// pixels (16px Tiled tiles x2 = 32px, about one avatar wide, like Gather).
// `obstacles` are relative to the room's top-left corner; for office.png they
// were read off the 1536x1024 artwork and scaled by 900/1536.
// office_2.png and lounge.png are 1536x1024; shown 900 wide in the world
const MAIN_K = 900 / 1536;
// a rectangle measured on the picture (corners in image pixels) -> room coords
function imageRect(left, top, right, bottom) {
  return { x: left * MAIN_K, y: top * MAIN_K, w: (right - left) * MAIN_K, h: (bottom - top) * MAIN_K };
}

const ZONES = [
  {
    id: 'main',
    label: 'Main Hall',
    x: 150,
    y: 150,
    image: 'maps/office_2.png',
    scale: MAIN_K,
    // Places you can sit (press E). Image pixels:
    //  x/y    = middle of the seat
    //  facing = which way you look while sitting
    //  stand  = where you are put when you stand up (must be free floor)
    //  screen = (desks only) the monitor that turns on - and you "work"
    seats: [
      // desks
      { x: 395, y: 225, facing: 'up', stand: { x: 395, y: 310 }, screen: { x: 342, y: 70, w: 100, h: 36 } },
      { x: 763, y: 225, facing: 'up', stand: { x: 763, y: 298 }, screen: { x: 716, y: 70, w: 100, h: 36 } },
      { x: 1133, y: 225, facing: 'up', stand: { x: 1133, y: 310 }, screen: { x: 1084, y: 70, w: 100, h: 36 } },
      // meeting table: 3 chairs above, 3 below, 1 at each end
      { x: 650, y: 352, facing: 'down', stand: { x: 650, y: 298 } },
      { x: 763, y: 352, facing: 'down', stand: { x: 763, y: 298 } },
      { x: 880, y: 352, facing: 'down', stand: { x: 880, y: 298 } },
      { x: 650, y: 555, facing: 'up', stand: { x: 650, y: 622 } },
      { x: 763, y: 555, facing: 'up', stand: { x: 763, y: 622 } },
      { x: 880, y: 555, facing: 'up', stand: { x: 880, y: 622 } },
      { x: 563, y: 460, facing: 'right', stand: { x: 508, y: 460 } },
      { x: 967, y: 460, facing: 'left', stand: { x: 1022, y: 460 } },
      // sofa and armchair
      { x: 285, y: 660, facing: 'down', stand: { x: 495, y: 650 } },
      { x: 375, y: 660, facing: 'down', stand: { x: 495, y: 650 } },
      { x: 180, y: 790, facing: 'right', stand: { x: 262, y: 875 } },
      { x: 558, y: 840, facing: 'left', stand: { x: 662, y: 840 } }
    ],
    // solid furniture, measured on the 1536x1024 picture (left, top, right, bottom)
    obstacles: [
      imageRect(55, 60, 160, 215),     // plant, top left
      imageRect(262, 85, 522, 200),    // desk 1 (chair below it is sittable)
      imageRect(635, 85, 897, 200),    // desks 2
      imageRect(1012, 85, 1272, 200),  // desks 3
      imageRect(1370, 40, 1478, 218),  // plant, top right
      imageRect(92, 325, 235, 520),    // big leafy plant on the left
      imageRect(545, 325, 985, 590),   // meeting table + chairs
      imageRect(1250, 360, 1465, 550), // copier + plant
      imageRect(62, 605, 118, 725),    // floor lamp
      imageRect(125, 590, 462, 728),   // sofa - horizontal part
      imageRect(125, 590, 237, 885),   // sofa - vertical part
      imageRect(290, 735, 488, 840),   // coffee table
      imageRect(493, 775, 625, 912),   // armchair
      imageRect(45, 745, 135, 895),    // plant, bottom left
      imageRect(825, 655, 1292, 910),  // coffee counter + water cooler
      imageRect(1380, 675, 1500, 875)  // plant, bottom right
    ]
  },
  // 3 small meeting rooms side by side, 30px walkway between them.
  // Hand-drawn rooms can set their own `w`/`h` (default ROOM_SIZE).
  // position/size come from private-areas.js, which the server also uses
  ...PRIVATE_AREAS.map((area) => ({ ...area, private: true, get seats() { return meetingRoomSeats(); } })),
  {
    id: 'lounge',
    label: 'Lounge',
    x: 1250,
    y: 1000,
    image: 'maps/lounge.png',
    scale: MAIN_K,
    // image pixels, like the Main Hall. `play: true` = hands busy with a game controller
    seats: [
      { x: 520, y: 232, facing: 'up', stand: { x: 520, y: 295 }, play: true },    // 0 arcade stool
      { x: 690, y: 228, facing: 'up', stand: { x: 690, y: 305 }, play: true },    // 1 blue beanbag in front of the TV
      { x: 802, y: 228, facing: 'up', stand: { x: 802, y: 305 }, play: true },    // 2 orange beanbag in front of the TV
      { x: 620, y: 392, facing: 'down', stand: { x: 620, y: 305 } },              // 3-5 top sofa
      { x: 690, y: 392, facing: 'down', stand: { x: 690, y: 305 } },
      { x: 760, y: 392, facing: 'down', stand: { x: 760, y: 305 } },
      { x: 488, y: 500, facing: 'right', stand: { x: 400, y: 505 } },             // 6 left armchair
      { x: 892, y: 500, facing: 'left', stand: { x: 985, y: 505 } },              // 7 right armchair
      { x: 650, y: 640, facing: 'up', stand: { x: 650, y: 735 } },                // 8-9 bottom sofa
      { x: 745, y: 640, facing: 'up', stand: { x: 745, y: 735 } },
      { x: 1316, y: 228, facing: 'down', stand: { x: 1175, y: 215 } },            // 10-13 round dining table
      { x: 1222, y: 282, facing: 'right', stand: { x: 1170, y: 282 } },
      { x: 1390, y: 285, facing: 'left', stand: { x: 1450, y: 285 } },
      { x: 1300, y: 368, facing: 'up', stand: { x: 1300, y: 430 } },
      { x: 240, y: 775, facing: 'down', stand: { x: 240, y: 700 } },              // 14 blue reading beanbag
      { x: 198, y: 885, facing: 'down', stand: { x: 198, y: 990 } },              // 15 green beanbag
      { x: 385, y: 805, facing: 'down', stand: { x: 490, y: 805 } },              // 16 reading armchair
      { x: 1155, y: 850, facing: 'down', stand: { x: 1155, y: 965 } },            // 17 hammock
      { x: 1345, y: 870, facing: 'down', stand: { x: 1345, y: 990 } }             // 18 lounger
    ],
    // things that move on top of the picture (image pixels)
    effects: [
      { type: 'tv', x: 682, y: 52, w: 130, h: 56, seats: [1, 2] },  // lights up when someone sits in front
      { type: 'arcade', x: 507, y: 84, w: 46, h: 48, seats: [0] },
      { type: 'fish', x: 1224, y: 616, w: 126, h: 82 },
      { type: 'glow', x: 200, y: 672, r: 110 }                      // reading lamp
    ],
    obstacles: [
      imageRect(48, 68, 205, 248),     // foosball table
      imageRect(245, 65, 413, 255),    // ping pong table
      imageRect(470, 45, 570, 212),    // arcade machine
      imageRect(635, 40, 958, 180),    // TV unit + plant
      imageRect(643, 190, 850, 272),   // 2 beanbags in front of the TV
      imageRect(1068, 22, 1530, 192),  // fridge, microwave, snack shelf, plant
      imageRect(1240, 238, 1368, 328), // round dining table
      imageRect(545, 335, 835, 450),   // top sofa
      imageRect(435, 445, 540, 570),   // left armchair
      imageRect(840, 445, 945, 570),   // right armchair
      imageRect(620, 475, 762, 572),   // coffee table
      imageRect(583, 598, 810, 695),   // bottom sofa
      imageRect(0, 535, 105, 870),     // bookshelf + plant
      imageRect(22, 845, 110, 980),    // plant, bottom left
      imageRect(130, 740, 178, 792),   // reading lamp base
      imageRect(180, 722, 300, 832),   // blue beanbag
      imageRect(140, 835, 257, 942),   // green beanbag
      imageRect(262, 832, 327, 898),   // small table
      imageRect(328, 742, 448, 882),   // reading armchair
      imageRect(945, 745, 1030, 900),  // plant next to the hammock
      imageRect(1055, 640, 1215, 752), // 2 plants beside the aquarium
      imageRect(1212, 598, 1363, 762), // aquarium
      imageRect(1372, 610, 1447, 755), // guitar
      imageRect(1440, 530, 1525, 670), // plant, right corner
      imageRect(1030, 785, 1280, 925), // hammock
      imageRect(1280, 810, 1412, 955), // lounger
      imageRect(1385, 880, 1440, 965), // small table with a plant
      imageRect(1415, 775, 1505, 890)  // plant, bottom right
    ]
  }
];

const images = {}; // src -> HTMLImageElement, loaded once and reused
function imageFor(src) {
  if (!images[src]) {
    const img = new Image();
    img.src = src;
    images[src] = img;
  }
  const img = images[src];
  return img.complete && img.naturalWidth > 0 ? img : null;
}

const tiledMaps = {}; // src -> loaded map, or { ready: false } while loading/failed
function tiledMapFor(zone) {
  if (!zone.tiled) return null;
  if (!tiledMaps[zone.tiled]) {
    tiledMaps[zone.tiled] = { ready: false };
    loadTiledMap({ src: zone.tiled, scale: zone.scale })
      .then((m) => (tiledMaps[zone.tiled] = m))
      .catch((err) => console.warn('Could not load Tiled map', zone.tiled, err));
  }
  const m = tiledMaps[zone.tiled];
  return m.ready ? m : null;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image failed to load: ' + src));
    img.src = src;
  });
}

// Tiled stores flip flags in the top 3 bits of each tile id.
const FLIP_H = 0x80000000, FLIP_V = 0x40000000;
const GID_MASK = 0x1fffffff;

async function loadTiledMap(cfg) {
  const mapUrl = new URL(cfg.src, location.href);
  const map = await (await fetch(mapUrl)).json();

  const tilesets = await Promise.all(
    map.tilesets.map(async (ts) => {
      if (!ts.image) {
        throw new Error(`tileset "${ts.source || ts.name}" is not embedded - tick "Embed in map" in Tiled`);
      }
      return { ...ts, img: await loadImage(new URL(ts.image, mapUrl).href) };
    })
  );
  const tilesetFor = (gid) => tilesets.filter((ts) => ts.firstgid <= gid).pop();

  const flatten = (layers) => layers.flatMap((l) => (l.type === 'group' ? flatten(l.layers) : [l]));
  const layers = flatten(map.layers).filter((l) => l.visible !== false);

  // Paint every tile layer ONCE into an offscreen canvas. Each frame then draws
  // that single picture, instead of thousands of individual tiles.
  const canvas = document.createElement('canvas');
  canvas.width = map.width * map.tilewidth;
  canvas.height = map.height * map.tileheight;
  const c = canvas.getContext('2d');
  c.imageSmoothingEnabled = false;

  layers.filter((l) => l.type === 'tilelayer').forEach((layer) => {
    if (!Array.isArray(layer.data)) {
      throw new Error(`layer "${layer.name}" is compressed - set Tile Layer Format to CSV in Map Properties`);
    }
    c.globalAlpha = layer.opacity ?? 1;
    layer.data.forEach((raw, i) => {
      const gid = raw & GID_MASK;
      if (!gid) return;
      const ts = tilesetFor(gid);
      const id = gid - ts.firstgid;
      const margin = ts.margin || 0, spacing = ts.spacing || 0;
      const sx = margin + (id % ts.columns) * (ts.tilewidth + spacing);
      const sy = margin + Math.floor(id / ts.columns) * (ts.tileheight + spacing);
      const dx = (i % layer.width) * map.tilewidth;
      // tiles taller than the grid (trees, tall shelves) grow upward from the cell's bottom
      const dy = Math.floor(i / layer.width) * map.tileheight + map.tileheight - ts.tileheight;
      const flipH = (raw & FLIP_H) !== 0, flipV = (raw & FLIP_V) !== 0;
      if (flipH || flipV) {
        // Tiled's diagonal flip (tile rotation) is not supported and draws unrotated
        c.save();
        c.translate(dx + (flipH ? ts.tilewidth : 0), dy + (flipV ? ts.tileheight : 0));
        c.scale(flipH ? -1 : 1, flipV ? -1 : 1);
        c.drawImage(ts.img, sx, sy, ts.tilewidth, ts.tileheight, 0, 0, ts.tilewidth, ts.tileheight);
        c.restore();
      } else {
        c.drawImage(ts.img, sx, sy, ts.tilewidth, ts.tileheight, dx, dy, ts.tilewidth, ts.tileheight);
      }
    });
  });

  const s = cfg.scale || 1;
  const obstacles = layers
    .filter((l) => l.type === 'objectgroup' && l.name.toLowerCase() === 'collision')
    .flatMap((l) => l.objects)
    .filter((o) => o.width > 0 && o.height > 0)
    .map((o) => ({ x: o.x * s, y: o.y * s, w: o.width * s, h: o.height * s }));

  return { ready: true, canvas, width: canvas.width * s, height: canvas.height * s, obstacles };
}

function zoneSize(zone) {
  const tm = tiledMapFor(zone);
  if (tm) return { w: tm.width, h: tm.height };
  const img = zone.image && imageFor(zone.image);
  if (!img) return zone.w ? { w: zone.w, h: zone.h } : ROOM_SIZE;
  const scale = zone.scale || 1;
  return { w: Math.round(img.naturalWidth * scale), h: Math.round(img.naturalHeight * scale) };
}

function zoneAt(x, y) {
  return ZONES.find((zone) => {
    const size = zoneSize(zone);
    return x >= zone.x && x < zone.x + size.w && y >= zone.y && y < zone.y + size.h;
  });
}

// The canvas (MAP_W x MAP_H) is a window onto the much bigger world.
// `camera` is that window's top-left corner in world coordinates.
const camera = { x: 0, y: 0, placed: false };

// Zoom = how many screen pixels one world pixel takes. 2 = everything twice as
// big (see less of the world), 0.5 = half as big (see more). `zoomTarget` is what
// the buttons/wheel set; `zoom` glides toward it with the same lerp trick.
const ZOOM_MIN = 0.4, ZOOM_MAX = 2.5, ZOOM_STEP = 1.25;
let zoom = 1, zoomTarget = 1;
function setZoom(z) {
  zoomTarget = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
}
// how much of the world fits on the canvas at the current zoom
function viewW() { return MAP_W / zoom; }
function viewH() { return MAP_H / zoom; }
// keep me centred, but never show past the world's edges; if the whole world
// is smaller than the view (zoomed far out), just centre the world instead
function cameraAxis(pos, view, worldSize) {
  if (worldSize <= view) return (worldSize - view) / 2;
  return Math.max(0, Math.min(worldSize - view, pos - view / 2));
}
function updateCamera() {
  zoom += (zoomTarget - zoom) * 0.2;
  if (Math.abs(zoomTarget - zoom) < 0.001) zoom = zoomTarget;
  const targetX = cameraAxis(myPos.x, viewW(), WORLD.w);
  const targetY = cameraAxis(myPos.y, viewH(), WORLD.h);
  if (!camera.placed) {
    // first frame: start on the player instead of gliding in from the corner
    Object.assign(camera, { x: targetX, y: targetY, placed: true });
    return;
  }
  // same lerp trick as the walk animation: glide toward the target.
  // While zooming, follow instantly so the player doesn't slide off-centre.
  const f = zoom === zoomTarget ? 0.12 : 1;
  camera.x += (targetX - camera.x) * f;
  camera.y += (targetY - camera.y) * f;
}

function initZoomControls() {
  document.getElementById('zoom-in').addEventListener('click', () => setZoom(zoomTarget * ZOOM_STEP));
  document.getElementById('zoom-out').addEventListener('click', () => setZoom(zoomTarget / ZOOM_STEP));
  document.getElementById('zoom-reset').addEventListener('click', () => setZoom(1));
  // mouse wheel / trackpad pinch over the map
  document.getElementById('map').addEventListener('wheel', (e) => {
    e.preventDefault();
    setZoom(zoomTarget * Math.exp(-e.deltaY * 0.002));
  }, { passive: false });
  // keyboard: + / - / 0 (ignored while typing in a text box)
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.key === '+' || e.key === '=') setZoom(zoomTarget * ZOOM_STEP);
    else if (e.key === '-' || e.key === '_') setZoom(zoomTarget / ZOOM_STEP);
    else if (e.key === '0') setZoom(1);
  });
}

function updateZoomLabel() {
  const label = document.getElementById('zoom-level');
  const text = Math.round(zoomTarget * 100) + '%';
  if (label.textContent !== text) label.textContent = text;
}

let ctx;
let isMoving = false;
let myFacing = 'down'; // 'up' | 'down' | 'left' | 'right'

// Per-user animation state, keyed by socket id. Needed because the server only
// sends us x/y - facing direction and walk frame are derived client-side by
// diffing position between frames.
const motion = {}; // id -> { facing, frame, frameTimer, lastX, lastY }

function initCanvas() {
  const canvas = document.getElementById('map');
  ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false; // crisp pixel edges, no blur on scaling
  window.addEventListener('keydown', (e) => {
    // typing in a text box (e.g. your name) shouldn't walk the character
    if (e.target.tagName === 'INPUT') return;
    keys[e.key.toLowerCase()] = true;
  });
  window.addEventListener('keyup', (e) => (keys[e.key.toLowerCase()] = false));
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.repeat) return;
    if (e.key.toLowerCase() === 'e') interact();
  });
  initZoomControls();
  fitCanvas();
  window.addEventListener('resize', fitCanvas);
}

// Make the canvas exactly as big as the space it is given. Called on start and
// whenever the window changes size, so the office always fills the page.
function fitCanvas() {
  const canvas = document.getElementById('map');
  const box = canvas.parentElement.getBoundingClientRect();
  MAP_W = Math.max(320, Math.round(box.width));
  MAP_H = Math.max(240, Math.round(box.height));
  canvas.width = MAP_W;
  canvas.height = MAP_H;
  canvas.style.width = MAP_W + 'px';
  canvas.style.height = MAP_H + 'px';
  ctx.imageSmoothingEnabled = false; // resizing a canvas resets its settings
  camera.placed = false;             // re-centre on me at the new size
}

let lastEmit = 0;
let lastTs = 0;
function loop(ts) {
  const dt = lastTs ? ts - lastTs : 16;
  lastTs = ts;
  updateMovement();
  updatePrivateBanner();
  updateMyItem(performance.now());
  updateActiveTab();
  updateTouchAction();
  updateCamera();
  updateZoomLabel();
  updateMotionStates(dt);
  draw(ts);
  if (ts - lastEmit > 50) {
    lastEmit = ts;
    if (socket && socket.connected) socket.emit('move', myPos);
  }
  positionVideoTiles();
  requestAnimationFrame(loop);
}

// Solid rectangles you cannot walk through, relative to the room. For
// hand-drawn rooms they come from the decor itself; for picture rooms they are
// listed by hand, because the furniture only exists inside the picture.
function roomObstacles(zone) {
  const tm = tiledMapFor(zone);
  if (tm) return tm.obstacles;
  // Only trust the hand-listed obstacles once the picture actually loaded -
  // until then the room shows hand-drawn decor and must collide with that.
  if (zone.image && imageFor(zone.image)) return zone.obstacles || [];
  return roomDecor(zone.id)
    .filter((z) => !['rug', 'window', 'screen', 'whiteboard', 'clock'].includes(z.type))
    .map((z) => z.solid || (z.r ? { x: z.x - z.r, y: z.y - z.r, w: z.r * 2, h: z.r * 2 } : { x: z.x, y: z.y, w: z.w, h: z.h }));
}

// ---------- Seats: sit at a desk and work ----------
// Every seat in world coordinates, with an id like 'main:0' that the server
// shares so everyone sees who sits where.
function allSeats() {
  return ZONES.flatMap((zone) =>
    (zone.seats || []).map((s, i) => {
      const k = zone.scale || 1;
      return {
        id: `${zone.id}:${i}`,
        zone,
        raw: s,
        x: zone.x + s.x * k,
        y: zone.y + s.y * k,
        stand: { x: zone.x + s.stand.x * k, y: zone.y + s.stand.y * k },
        facing: s.facing || 'up',
        working: !!s.screen, // a desk with a computer
        handsBusy: !!(s.screen || s.play) // typing or holding a game controller
      };
    })
  );
}
function seatById(id) {
  return allSeats().find((s) => s.id === id);
}

let mySeat = null;          // seat id while I'm sitting
let statusBeforeSeat = null; // to put my status back when I stand up

function seatTakenByOther(seatId) {
  return Object.values(usersInRoom).some((u) => u.id !== myId && u.seat === seatId);
}
function seatOccupied(seatId) {
  return mySeat === seatId || seatTakenByOther(seatId);
}

// the free seat I'm standing close enough to, if any: close to the chair
// itself or to its stand-up spot
function seatNearMe() {
  let best = null, bestDist = 55;
  allSeats().forEach((seat) => {
    const d = Math.min(
      Math.hypot(seat.x - myPos.x, seat.y - myPos.y),
      Math.hypot(seat.stand.x - myPos.x, seat.stand.y - myPos.y)
    );
    if (d < bestDist && !seatTakenByOther(seat.id)) { best = seat; bestDist = d; }
  });
  return best;
}

function setMyStatus(status) {
  document.getElementById('status-select').value = status;
  socket.emit('set-status', status);
}

function sitDown(seat) {
  mySeat = seat.id;
  myPos = { x: seat.x, y: seat.y };
  myFacing = seat.facing;
  socket.emit('set-seat', seat.id);
  // working at a computer = focus mode, unless I had picked something else myself
  statusBeforeSeat = document.getElementById('status-select').value;
  if (seat.working && statusBeforeSeat === 'online') setMyStatus('focus');
}

function standUp() {
  const seat = seatById(mySeat);
  mySeat = null;
  if (seat) myPos = { ...seat.stand };
  socket.emit('set-seat', null);
  if (statusBeforeSeat && document.getElementById('status-select').value === 'focus') setMyStatus(statusBeforeSeat);
  statusBeforeSeat = null;
}

// E key: close the menu / stand up / open a counter's menu / sit down,
// whichever fits - a counter or a chair, the closer one wins.
function interact() {
  if (menuOpenFor) return closeMenu();
  if (mySeat) return standUp();
  const seat = seatNearMe();
  const near = stationNearMe();
  const seatDist = seat ? Math.hypot(seat.stand.x - myPos.x, seat.stand.y - myPos.y) : Infinity;
  if (near && near.dist <= seatDist) return openMenu(near.station);
  if (!seat) return;
  const area = privateAreaAt(seat.x, seat.y);
  const st = area && roomStatus[area.id];
  const here = privateAreaAt(myPos.x, myPos.y);
  if (st && !st.canEnter && !(here && here.id === area.id)) return openDoorPrompt(area.id);
  sitDown(seat);
}

function worldObstacles() {
  return ZONES.flatMap((zone) =>
    roomObstacles(zone).map((o) => ({ x: zone.x + o.x, y: zone.y + o.y, w: o.w, h: o.h }))
  ).concat(YARD_DECOR.map(yardObstacle), lockedRoomObstacles()); // booked rooms I can't enter
}

function blocked(x, y, obstacles) {
  // treat the avatar as a small box and test it against every solid rectangle
  const r = AVATAR_R * 0.6;
  return obstacles.some((o) => x + r > o.x && x - r < o.x + o.w && y + r > o.y && y - r < o.y + o.h);
}

function updateMovement() {
  let dx = 0, dy = 0;
  if (keys['arrowup'] || keys['w']) dy -= SPEED;
  if (keys['arrowdown'] || keys['s']) dy += SPEED;
  if (keys['arrowleft'] || keys['a']) dx -= SPEED;
  if (keys['arrowright'] || keys['d']) dx += SPEED;
  // no key held: see whether a finger is asking us to walk (see touch.js)
  if (dx === 0 && dy === 0 && typeof touchMove === 'function') {
    const t = touchMove();
    if (t) { dx = t.dx; dy = t.dy; }
  }
  isMoving = dx !== 0 || dy !== 0;
  if (menuOpenFor || dialogOpen()) return; // a window is open: stand still
  if (isMoving) checkLockedDoor(myPos.x + dx, myPos.y + dy);
  if (mySeat) {
    // sitting: a walking key stands you up - except the direction you face,
    // which you were probably still holding while walking to the chair
    const facingKey = { up: dy < 0 && dx === 0, down: dy > 0 && dx === 0, left: dx < 0 && dy === 0, right: dx > 0 && dy === 0 }[myFacing];
    if (isMoving && !facingKey) standUp();
    return;
  }
  if (dx !== 0 || dy !== 0) {
    // pick facing from the dominant axis, like classic 4-directional sprites
    myFacing = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
  }

  // Resolve each axis separately so bumping into a desk head-on still lets you
  // slide along its edge, instead of sticking in place.
  const obstacles = worldObstacles();
  // A room's art can finish loading around someone already standing there,
  // leaving them inside new furniture. While stuck, movement is unrestricted
  // so they can walk out.
  const stuck = blocked(myPos.x, myPos.y, obstacles);
  const nextX = Math.max(AVATAR_R, Math.min(WORLD.w - AVATAR_R, myPos.x + dx));
  if (stuck || !blocked(nextX, myPos.y, obstacles)) myPos.x = nextX;
  const nextY = Math.max(AVATAR_R, Math.min(WORLD.h - AVATAR_R, myPos.y + dy));
  if (stuck || !blocked(myPos.x, nextY, obstacles)) myPos.y = nextY;
}

// walkPhase spins forward while moving (like a wheel turning) - sin(walkPhase)
// then gives a smooth pendulum swing for the legs, instead of jumping between
// fixed poses. idlePhase spins slowly all the time so standing still still
// has a tiny "breathing" bob, never a frozen statue.
function stepMotion(state, dx, dy, dt) {
  const moving = Math.hypot(dx, dy) > 0.05;
  if (moving) {
    state.facing = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
    state.walkPhase += dt * 0.02; // speed of the leg-swing cycle
  }
  state.idlePhase += dt * 0.0025; // slow breathing cycle, always running

  const targetLeg = moving ? Math.sin(state.walkPhase) * 4 : 0;
  const targetBob = moving ? Math.abs(Math.sin(state.walkPhase)) * 2.5 : Math.sin(state.idlePhase) * 1;

  // LERP (linear interpolation): move `current` a fraction of the way toward
  // `target` every frame instead of snapping to it. Small factor = smoother,
  // slower catch-up; factor close to 1 = snappier, near-instant.
  state.legOffset += (targetLeg - state.legOffset) * 0.3;
  state.bodyBob += (targetBob - state.bodyBob) * 0.15;

  return moving;
}

function freshMotionState(x, y) {
  return { facing: 'down', walkPhase: 0, idlePhase: Math.random() * 10, legOffset: 0, bodyBob: 0, lastX: x, lastY: y };
}

function updateMotionStates(dt) {
  if (!motion[myId]) motion[myId] = freshMotionState(myPos.x, myPos.y);
  const mine = motion[myId];
  stepMotion(mine, myPos.x - mine.lastX, myPos.y - mine.lastY, dt);
  mine.facing = myFacing; // keyboard intent wins over tiny float drift
  const mySeatInfo = mySeat && seatById(mySeat);
  mine.sitting = !!mySeatInfo;
  mine.typing = !!(mySeatInfo && mySeatInfo.handsBusy);
  mine.lastX = myPos.x;
  mine.lastY = myPos.y;

  Object.values(usersInRoom).forEach((u) => {
    if (u.id === myId) return;
    if (!motion[u.id]) motion[u.id] = freshMotionState(u.x, u.y);
    const st = motion[u.id];
    stepMotion(st, u.x - st.lastX, u.y - st.lastY, dt);
    const seat = u.seat && seatById(u.seat);
    st.sitting = !!seat;
    st.typing = !!(seat && seat.handsBusy);
    if (seat) st.facing = seat.facing;
    st.lastX = u.x;
    st.lastY = u.y;
  });
}

// Decor objects are flat top-down pixel icons (bird's-eye view), same
// footprint math as before - only the rendering style changed.
// ---------- Courtyard (the ground between rooms) ----------
// World coordinates. Rooms: Main Hall 150..1050 x 150..750,
// Meeting rooms 1250..2150 x 150..750, Lounge 1250..2150 x 1000..1600.
// Paths are flat (painted into the ground texture, you walk on them);
// everything in YARD_DECOR is solid.
const YARD_PATHS = [
  { x: 1100, y: 0, w: 100, h: 1800 }, // vertical walkway between rooms
  { x: 0, y: 825, w: 2400, h: 100 }   // horizontal walkway
];
const YARD_DECOR = [
  // (the bottom-left corner is the park: see park.js)
  // lamps along the horizontal walkway
  { type: 'lamp', x: 300, y: 800 },
  { type: 'lamp', x: 700, y: 800 },
  { type: 'lamp', x: 1600, y: 800 },
  { type: 'lamp', x: 2000, y: 800 },
  // lamps along the vertical walkway
  { type: 'lamp', x: 1075, y: 350 },
  { type: 'lamp', x: 1075, y: 650 },
  { type: 'lamp', x: 1225, y: 1200 },
  { type: 'lamp', x: 1225, y: 1500 },
  // planters
  { type: 'planter', x: 1350, y: 55, w: 160, h: 50 },
  { type: 'planter', x: 1880, y: 55, w: 160, h: 50 },
  // big trees
  { type: 'tree', x: 2290, y: 320, r: 48 },
  { type: 'tree', x: 2280, y: 1250, r: 46 },
  { type: 'tree', x: 2300, y: 1660, r: 42 },
  { type: 'tree', x: 1700, y: 1720, r: 40 },
  ...PARK_DECOR
];

// Solid box for each courtyard item. Trees and lamps only block at the trunk /
// pole, so you can walk "behind" the leaves and lamp head.
function yardObstacle(d) {
  const park = parkObstacle(d);
  if (park) return park;
  if (d.type === 'lamp') return { x: d.x - 6, y: d.y - 6, w: 12, h: 12 };
  if (d.type === 'tree') return { x: d.x - 10, y: d.y - 8, w: 20, h: 14 };
  if (d.type === 'fountain') return { x: d.x - d.r, y: d.y - d.r * 0.9, w: d.r * 2, h: d.r * 1.8 };
  return { x: d.x, y: d.y, w: d.w, h: d.h };
}

// Where an item "stands" on the ground: things lower on screen are in front.
function yardSortY(d) {
  if (d.type === 'pond') return -Infinity; // flat on the ground: always underneath
  if (d.type === 'fountain') return d.y + d.r * 0.8;
  if (d.w) return d.y + d.h;
  return d.y;
}

// A piece of a picture used as furniture ("sprite"). sx/sy/sw/sh = the
// rectangle to cut from the image, in image pixels (here: the table, 8 chairs,
// rug and 2 plants in the middle of office.png). `rotate: true` turns it 90°
// clockwise, so on screen it is sh wide and sw tall, times `scale`.
// `solid` = the part you can't walk through (just the table top), in room coords.
const MEETING_TABLE_SPRITE = (() => {
  const sprite = {
    // the meeting table set in the middle of office_2.png: table, 6 chairs,
    // the small plant on the table, and the rug (removed below)
    type: 'sprite', src: 'maps/office_2.png', sx: 518, sy: 312, sw: 505, sh: 300, rotate: true, scale: 0.62,
    // Remove the wooden floor and rug around the furniture (see cutOutSprite).
    // `keep`: the table top is wood too, so it is protected.
    cutout: {
      keep: [{ x: 62, y: 68, w: 365, h: 140 }],
      erase: []
    }
  };
  const table = sprite.cutout.keep[0];
  sprite.w = Math.round(sprite.sh * sprite.scale); // 186
  sprite.h = Math.round(sprite.sw * sprite.scale); // 313
  sprite.x = Math.round((280 - sprite.w) / 2);
  sprite.y = 60;
  // after turning clockwise, a point (x, y) of the cut-out lands at (sh - y, x)
  sprite.solid = {
    x: sprite.x + (sprite.sh - table.y - table.h) * sprite.scale,
    y: sprite.y + table.x * sprite.scale,
    w: table.h * sprite.scale,
    h: table.w * sprite.scale
  };
  return sprite;
})();

// The 8 chairs of the turned table sprite, in room coordinates.
// Measured on the cut-out (before turning): chair centre, which way it faces,
// and a free spot next to it. Turning clockwise maps (x, y) -> (sh - y, x)
// and the facing down->left, left->up, up->right, right->down.
let meetingSeatsCache;
function meetingRoomSeats() {
  if (meetingSeatsCache) return meetingSeatsCache;
  const sp = MEETING_TABLE_SPRITE;
  const turn = (x, y) => ({ x: sp.x + (sp.sh - y) * sp.scale, y: sp.y + x * sp.scale });
  const turnFacing = { down: 'left', left: 'up', up: 'right', right: 'down' };
  const chairs = [
    { x: 132, y: 40, facing: 'down', stand: { x: 132, y: -25 } },
    { x: 245, y: 40, facing: 'down', stand: { x: 245, y: -25 } },
    { x: 362, y: 40, facing: 'down', stand: { x: 362, y: -25 } },
    { x: 132, y: 245, facing: 'up', stand: { x: 132, y: 318 } },
    { x: 245, y: 245, facing: 'up', stand: { x: 245, y: 318 } },
    { x: 362, y: 245, facing: 'up', stand: { x: 362, y: 318 } },
    { x: 45, y: 148, facing: 'right', stand: { x: -25, y: 148 } },
    { x: 460, y: 148, facing: 'left', stand: { x: 525, y: 148 } }
  ];
  meetingSeatsCache = chairs.map((c) => ({ ...turn(c.x, c.y), facing: turnFacing[c.facing], stand: turn(c.stand.x, c.stand.y) }));
  return meetingSeatsCache;
}

// Cut a sprite out of its picture and make the floor around it see-through,
// like cutting a sticker out along its edge. Done once, then cached.
// How it knows what is floor: wood and rug are orange/brown (red > green >
// blue, with red clearly above blue). Chairs are grey/black and plants green,
// so they stay.
const cutouts = new Map(); // sprite -> canvas
function cutOutSprite(z) {
  if (cutouts.has(z)) return cutouts.get(z);
  const img = imageFor(z.src);
  if (!img) return null;
  const c = document.createElement('canvas');
  c.width = z.sw;
  c.height = z.sh;
  const g = c.getContext('2d');
  g.drawImage(img, z.sx, z.sy, z.sw, z.sh, 0, 0, z.sw, z.sh);
  const pixels = g.getImageData(0, 0, z.sw, z.sh);
  const d = pixels.data;
  const inside = (rects, x, y) => rects.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
  for (let y = 0; y < z.sh; y++) {
    for (let x = 0; x < z.sw; x++) {
      if (inside(z.cutout.keep, x, y)) continue;
      const i = (y * z.sw + x) * 4; // each pixel is 4 numbers: red, green, blue, alpha
      const r = d[i], gr = d[i + 1], b = d[i + 2];
      const brownish = r >= gr && gr >= b - 8 && r - b > 30;
      if (brownish || inside(z.cutout.erase, x, y)) d[i + 3] = 0; // alpha 0 = invisible
    }
  }
  g.putImageData(pixels, 0, 0);
  cutouts.set(z, c);
  return c;
}

function roomDecor(roomId) {
  if (roomId.startsWith('meeting-')) {
    // small room (280x420): TV on the top wall, the meeting table set cut out
    // of office.png, turned upright to fit the tall room
    return [
      { type: 'screen', x: 80, y: 12, w: 120, h: 12 },
      { type: 'whiteboard', x: 12, y: 6, w: 56, h: 26 },
      { type: 'clock', x: 232, y: 19, r: 11 },
      MEETING_TABLE_SPRITE,
      { type: 'cabinet', x: 238, y: 44, w: 34, h: 80 },
      { type: 'plant', x: 28, y: 388, r: 22 },
      { type: 'plant', x: 252, y: 388, r: 22 }
    ];
  }
  if (roomId === 'lounge') {
    return [
      { type: 'sofa', x: 340, y: 260, w: 180, h: 80, label: 'Sofa' },
      { type: 'plant', x: 260, y: 220, r: 18 },
      { type: 'rug', x: 300, y: 350, w: 220, h: 90 },
      { type: 'window', x: 620, y: 130, w: 140, h: 20 }
    ];
  }
  return [
    { type: 'desk', x: 60, y: 380, w: 150, h: 90, label: 'Desk 1' },
    { type: 'desk', x: 660, y: 380, w: 150, h: 90, label: 'Desk 2' },
    { type: 'plant', x: 40, y: 470, r: 16 },
    { type: 'plant', x: 830, y: 470, r: 16 },
    { type: 'window', x: 340, y: 40, w: 220, h: 20 },
    { type: 'printer', x: 440, y: 460, w: 60, h: 44, label: 'Printer' },
    { type: 'coffee', x: 780, y: 200, w: 46, h: 46, label: 'Coffee machine' }
  ];
}

// A tiny deterministic "random" number from a position: same (x, y) always
// gives the same result, so patterns (wood grain, grass patches) stay put
// instead of flickering to a new random look every single frame.
function hash2(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

// Smooth "value noise": random numbers on a coarse grid, blended in between.
// Gives big soft patches (lighter/darker lawn, worn stone) instead of the
// harsh checkerboard you get from hash2 alone. Returns 0..1.
function valueNoise(x, y, cell) {
  const gx = Math.floor(x / cell), gy = Math.floor(y / cell);
  const fx = x / cell - gx, fy = y / cell - gy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy); // ease
  const top = hash2(gx, gy) * (1 - sx) + hash2(gx + 1, gy) * sx;
  const bottom = hash2(gx, gy + 1) * (1 - sx) + hash2(gx + 1, gy + 1) * sx;
  return top * (1 - sy) + bottom * sy;
}

// Mix a hex colour toward black (amount < 0) or white (amount > 0).
function shade(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c) => Math.round(amount < 0 ? c * (1 + amount) : c + (255 - c) * amount);
  return `rgb(${mix(n >> 16)},${mix((n >> 8) & 255)},${mix(n & 255)})`;
}

// The ground texture is painted ONCE into a big offscreen canvas (like a photo),
// then each frame we just copy the visible part. Painting ~70,000 little
// squares every frame would be far too slow.
const GROUND_PIXEL = 6; // size of one "pixel-art pixel" of ground texture
const groundTextures = {};
function groundTexture(kind) {
  if (groundTextures[kind]) return groundTextures[kind];
  const c = document.createElement('canvas');
  c.width = WORLD.w;
  c.height = WORLD.h;
  const g = c.getContext('2d');
  if (kind === 'paving') paintPaving(g, c.width, c.height);
  else paintLawn(g, c.width, c.height);
  if (kind === 'paving') paintPark(g); // lawn + gravel paths of the park
  YARD_PATHS.forEach((path) => paintPath(g, path));
  return (groundTextures[kind] = c);
}

// Natural lawn: muted greens (real grass is less neon than #7cba5a), soft
// big patches, per-pixel speckle, a few darker clumps and rare tiny flowers.
function paintLawn(g, w, h, x0 = 0, y0 = 0) {
  const P = GROUND_PIXEL;
  const palette = ['#5b7f43', '#63894a', '#6b9150', '#739956', '#7c9f5c'];
  for (let y = y0; y < y0 + h; y += P) {
    for (let x = x0; x < x0 + w; x += P) {
      const big = valueNoise(x, y, 260);   // wide light/dark areas
      const mid = valueNoise(x + 999, y, 60); // smaller clumps
      const speck = hash2(x, y);             // pixel grain
      let i = Math.floor((big * 0.55 + mid * 0.3 + speck * 0.15) * palette.length);
      i = Math.max(0, Math.min(palette.length - 1, i));
      g.fillStyle = palette[i];
      g.fillRect(x, y, P, P);
      // dry, yellowish spots where the big noise is high (sun-bleached)
      if (big > 0.72 && speck > 0.8) {
        g.fillStyle = '#8f9f5e';
        g.fillRect(x, y, P, P);
      }
    }
  }
  // rare tiny flowers: a 2x2 pixel dot of white or yellow
  for (let y = y0; y < y0 + h; y += 30) {
    for (let x = x0; x < x0 + w; x += 30) {
      const r = hash2(x * 1.7, y * 2.3);
      if (r > 0.985) {
        g.fillStyle = r > 0.993 ? '#f2e6a0' : '#eef0e8';
        g.fillRect(x + hash2(y, x) * 24, y + hash2(x, y) * 24, 4, 4);
      }
    }
  }
}

// Stone paving like a courtyard: warm grey slabs in offset rows, each slab a
// slightly different tone, dark grout lines and a little speckle. Neutral
// enough to sit next to wood, carpet or grass rooms.
function paintPaving(g, w, h) {
  const SW = 96, SH = 48;
  g.fillStyle = '#8f8a82'; // grout
  g.fillRect(0, 0, w, h);
  for (let row = 0, y = 0; y < h; row++, y += SH) {
    const offset = row % 2 ? SW / 2 : 0;
    for (let x = -offset; x < w; x += SW) {
      const tone = hash2(x + 0.5, y + 0.5);
      const wear = valueNoise(x, y, 400);
      g.fillStyle = shade('#b8b2a7', (tone - 0.5) * 0.12 + (wear - 0.5) * 0.14);
      g.fillRect(x + 2, y + 2, SW - 4, SH - 4);
      // top edge catches light, bottom edge in shadow: slabs look a bit 3D
      g.fillStyle = 'rgba(255,255,255,0.12)';
      g.fillRect(x + 2, y + 2, SW - 4, 2);
      g.fillStyle = 'rgba(0,0,0,0.08)';
      g.fillRect(x + 2, y + SH - 4, SW - 4, 2);
    }
  }
  // speckle / stains
  for (let y = 0; y < h; y += 4) {
    for (let x = 0; x < w; x += 4) {
      const r = hash2(x, y);
      if (r > 0.94) {
        g.fillStyle = r > 0.97 ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.08)';
        g.fillRect(x, y, 4, 4);
      }
    }
  }
}

// Walkway: small terracotta bricks in a running bond, with a darker kerb.
function paintPath(g, p) {
  const BW = 24, BH = 12;
  g.save();
  g.beginPath();
  g.rect(p.x, p.y, p.w, p.h);
  g.clip();
  g.fillStyle = '#7d5a48'; // mortar
  g.fillRect(p.x, p.y, p.w, p.h);
  // vertical paths lay bricks the other way, like real paving
  const vertical = p.h > p.w;
  const bw = vertical ? BH : BW, bh = vertical ? BW : BH;
  for (let row = 0, y = p.y; y < p.y + p.h; row++, y += bh) {
    for (let col = 0, x = p.x; x < p.x + p.w; col++, x += bw) {
      const ox = vertical ? 0 : (row % 2 ? BW / 2 : 0);
      const oy = vertical ? (col % 2 ? BW / 2 : 0) : 0;
      const tone = hash2(x + ox, y + oy) - 0.5;
      g.fillStyle = shade('#b0785c', tone * 0.18);
      g.fillRect(x - ox + 1, y - oy + 1, bw - 2, bh - 2);
      if (vertical) g.fillRect(x + 1, y - oy + bh + 1, bw - 2, bh - 2);
    }
  }
  // kerb stones along the long edges
  g.fillStyle = '#6f675d';
  if (vertical) { g.fillRect(p.x, p.y, 4, p.h); g.fillRect(p.x + p.w - 4, p.y, 4, p.h); }
  else { g.fillRect(p.x, p.y, p.w, 4); g.fillRect(p.x, p.y + p.h - 4, p.w, 4); }
  g.restore();
}

// Grass for any rectangle of the world: copy that part of the lawn texture,
// then add a sparse layer of swaying blades on top (the only moving part).
function drawGrass(x0, y0, x1, y1, t) {
  ctx.drawImage(groundTexture('lawn'), x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
  const STEP = 34;
  ctx.lineWidth = 2;
  for (let gy = Math.floor(y0 / STEP) * STEP; gy < y1; gy += STEP) {
    for (let gx = Math.floor(x0 / STEP) * STEP; gx < x1; gx += STEP) {
      const r = hash2(gx, gy);
      const bx = gx + (r - 0.5) * 26;
      const by = gy + (hash2(gy, gx) - 0.5) * 26;
      const sway = Math.sin(t * 1.4 + hash2(gx * 3, gy * 7) * 10) * 2;
      ctx.strokeStyle = r > 0.5 ? '#4c6d38' : '#86a864';
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.quadraticCurveTo(bx + sway, by - 5, bx + sway * 1.5, by - 9);
      ctx.stroke();
    }
  }
}

// The shared ground under every room. Only the part inside the camera is
// copied/drawn each frame.
function drawGround(ts) {
  const x0 = Math.max(0, Math.floor(camera.x));
  const y0 = Math.max(0, Math.floor(camera.y));
  const x1 = Math.min(WORLD.w, Math.ceil(camera.x + viewW()));
  const y1 = Math.min(WORLD.h, Math.ceil(camera.y + viewH()));
  // zoomed far out, the view can be bigger than the world: fill the rest
  ctx.fillStyle = '#4a5a44';
  ctx.fillRect(camera.x, camera.y, viewW(), viewH());
  if (WORLD.ground === 'grass') {
    drawGrass(x0, y0, x1, y1, ts / 1000);
    return;
  }
  if (WORLD.ground === 'paving') {
    ctx.drawImage(groundTexture('paving'), x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
    return;
  }
  // plain grey, with a faint grid so walking still visibly moves the ground
  ctx.fillStyle = '#e3e7ee';
  ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  ctx.strokeStyle = '#d6dbe4';
  ctx.lineWidth = 1;
  for (let x = Math.ceil(x0 / TILE) * TILE; x < x1; x += TILE) {
    ctx.beginPath(); ctx.moveTo(x + 0.5, y0); ctx.lineTo(x + 0.5, y1); ctx.stroke();
  }
  for (let y = Math.ceil(y0 / TILE) * TILE; y < y1; y += TILE) {
    ctx.beginPath(); ctx.moveTo(x0, y + 0.5); ctx.lineTo(x1, y + 0.5); ctx.stroke();
  }
}

function drawZone(zone, ts) {
  const size = zoneSize(zone);
  const LABEL_SPACE = 30;
  const offScreen =
    zone.x + size.w + 10 < camera.x || zone.x > camera.x + viewW() ||
    zone.y + size.h + 10 < camera.y || zone.y - LABEL_SPACE > camera.y + viewH();
  if (offScreen) return;

  ctx.save();
  ctx.translate(zone.x, zone.y);
  // soft drop shadow so the room sits on the ground like a building
  ctx.fillStyle = 'rgba(27,35,51,0.18)';
  ctx.fillRect(6, 8, size.w, size.h);
  // keep swaying plants and labels from spilling out onto the ground
  ctx.beginPath();
  ctx.rect(0, 0, size.w, size.h);
  ctx.clip();

  // A picture room paints floor AND furniture in one go - that is how Gather
  // does it: the room is a picture, only the characters are drawn live.
  const tm = tiledMapFor(zone);
  const img = zone.image && imageFor(zone.image);
  if (tm) {
    ctx.drawImage(tm.canvas, 0, 0, tm.width, tm.height);
  } else if (img) {
    ctx.drawImage(img, 0, 0, size.w, size.h);
    drawSeatScreens(zone, ts);
    drawZoneEffects(zone, ts);
  } else {
    drawRoomFloor(zone, ts);
    // back-to-front by y so overlaps read correctly (painter's algorithm)
    roomDecor(zone.id).slice().sort((a, b) => a.y - b.y).forEach((z) => drawDecor(z, ts));
  }
  // outline, so a room whose floor matches the ground (a garden on grass)
  // still reads as a room
  const badge = zone.private ? roomBadge(zone.id) : null;
  ctx.strokeStyle = badge && badge.outline ? badge.outline : zone.private ? 'rgba(106,76,180,0.85)' : 'rgba(27,35,51,0.45)';
  ctx.lineWidth = 4;
  ctx.strokeRect(0, 0, size.w, size.h);
  ctx.restore();

  ctx.fillStyle = 'rgba(27,35,51,0.85)';
  ctx.font = 'bold 14px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(zone.private ? `🔒 ${zone.label}` : zone.label, zone.x + 4, zone.y - 10);
  if (zone.private) {
    // how many people are inside, next to the name
    const inside = Object.values(usersInRoom).filter((u) => {
      const p = u.id === myId ? myPos : u;
      const area = privateAreaAt(p.x, p.y);
      return area && area.id === zone.id;
    }).length;
    // second line under... above the room: booking status (see bookings.js)
    const w = ctx.measureText(`🔒 ${zone.label}`).width;
    ctx.font = '12px sans-serif';
    ctx.fillStyle = 'rgba(106,76,180,0.95)';
    const count = inside ? `· ${inside} ${inside > 1 ? 'people' : 'person'} ` : '';
    ctx.fillText(count, zone.x + 10 + w, zone.y - 10);
    ctx.fillStyle = badge.color;
    ctx.fillText(`· ${badge.text}`, zone.x + 10 + w + ctx.measureText(count).width, zone.y - 10);
  }
}

// Turn on the monitor of every desk someone sits at. Room coordinates.
const screenOnSince = {}; // seat id -> time the screen switched on
function drawSeatScreens(zone, ts) {
  const k = zone.scale || 1;
  (zone.seats || []).forEach((s, i) => {
    const id = `${zone.id}:${i}`;
    if (!s.screen) return; // just a chair, no computer
    if (!seatOccupied(id)) { delete screenOnSince[id]; return; }
    if (screenOnSince[id] === undefined) screenOnSince[id] = ts;
    const x = s.screen.x * k, y = s.screen.y * k, w = s.screen.w * k, h = s.screen.h * k;
    const age = (ts - screenOnSince[id]) / 1000; // seconds since switched on

    // soft blue light spilling onto the desk
    const glow = ctx.createRadialGradient(x + w / 2, y + h / 2, 2, x + w / 2, y + h / 2, 55);
    glow.addColorStop(0, `rgba(120,190,255,${0.35 * Math.min(1, age * 2)})`);
    glow.addColorStop(1, 'rgba(120,190,255,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(x - 40, y - 30, w + 80, h + 80);

    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    if (age < 0.5) {
      // switching on, like an old screen: a bright line that opens up
      const open = age / 0.5;
      ctx.fillStyle = '#0b1220';
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = `rgba(220,240,255,${1 - open * 0.5})`;
      ctx.fillRect(x, y + h / 2 - (h / 2) * open, w, Math.max(1, h * open));
    } else {
      // an editor full of "code": coloured lines scrolling up while you type
      ctx.fillStyle = '#12203a';
      ctx.fillRect(x, y, w, h);
      const LINE = 4;
      const scroll = (age * 6) % LINE;
      const first = Math.floor(age * 6 / LINE);
      const colors = ['#7dd3fc', '#c4b5fd', '#86efac', '#fde68a', '#94a3b8'];
      for (let row = 0; row * LINE - scroll < h; row++) {
        const n = first + row + i * 17; // each desk shows different code
        const indent = Math.floor(hash2(n, 3) * 3) * 4;
        const len = 8 + hash2(n, 7) * (w - 20);
        ctx.fillStyle = colors[Math.floor(hash2(n, 11) * colors.length)];
        ctx.fillRect(x + 3 + indent, y + 2 + row * LINE - scroll, Math.min(len, w - 6 - indent), 2);
      }
      // blinking cursor
      if (Math.floor(age * 2) % 2 === 0) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x + w - 8, y + h - 5, 3, 3);
      }
    }
    ctx.restore();
  });
}

// Moving details on top of a picture room: TV, arcade screen, fish, lamp light.
// Room coordinates; the effect's numbers are image pixels, scaled by k.
function drawZoneEffects(zone, ts) {
  const k = zone.scale || 1;
  const t = ts / 1000;
  const someoneOn = (fx) => (fx.seats || []).some((i) => seatOccupied(`${zone.id}:${i}`));
  (zone.effects || []).forEach((fx, n) => {
    const x = fx.x * k, y = fx.y * k, w = (fx.w || 0) * k, h = (fx.h || 0) * k;

    if (fx.type === 'glow') {
      const r = fx.r * k;
      const flicker = 0.9 + Math.sin(t * 2.3) * 0.05;
      const g = ctx.createRadialGradient(x, y, 2, x, y + r * 0.4, r);
      g.addColorStop(0, `rgba(255,214,140,${0.45 * flicker})`);
      g.addColorStop(1, 'rgba(255,214,140,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r * 0.6, r * 2, r * 2);
      return;
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();

    if (fx.type === 'tv') {
      if (!someoneOn(fx)) { ctx.restore(); return; } // TV off: keep the picture's dark screen
      // a tiny racing game: sky, road stripes rushing toward you, two cars
      ctx.fillStyle = '#6ec6ff';
      ctx.fillRect(x, y, w, h * 0.45);
      ctx.fillStyle = '#4caf50';
      ctx.fillRect(x, y + h * 0.45, w, h * 0.55);
      ctx.fillStyle = '#555b66';
      ctx.beginPath();
      ctx.moveTo(x + w * 0.45, y + h * 0.45); ctx.lineTo(x + w * 0.55, y + h * 0.45);
      ctx.lineTo(x + w * 0.9, y + h); ctx.lineTo(x + w * 0.1, y + h);
      ctx.fill();
      for (let i = 0; i < 4; i++) {
        const p = (t * 1.5 + i / 4) % 1; // stripes move down and grow
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x + w / 2 - 1 - p * 2, y + h * 0.45 + p * h * 0.55, 2 + p * 4, 2 + p * 3);
      }
      const sway = Math.sin(t * 2.2) * w * 0.12;
      ctx.fillStyle = '#e74c3c';
      ctx.fillRect(x + w * 0.35 + sway, y + h * 0.72, 7, 5);
      ctx.fillStyle = '#3498db';
      ctx.fillRect(x + w * 0.55 - sway * 0.7, y + h * 0.62, 6, 4);
    }

    if (fx.type === 'arcade') {
      // attract mode when nobody plays, brighter game when someone does
      const playing = someoneOn(fx);
      ctx.fillStyle = '#0b0f2a';
      ctx.fillRect(x, y, w, h);
      const blink = Math.floor(t * (playing ? 6 : 2)) % 2 === 0;
      // falling blocks
      for (let i = 0; i < 6; i++) {
        const col = Math.floor(hash2(i, n) * 5);
        const p = (t * (playing ? 0.6 : 0.25) + hash2(n, i)) % 1;
        ctx.fillStyle = ['#ff5252', '#ffd740', '#69f0ae', '#40c4ff', '#e040fb'][i % 5];
        ctx.fillRect(x + 2 + col * (w - 4) / 5, y + p * (h - 4), (w - 4) / 5 - 1, 4);
      }
      if (blink) {
        ctx.fillStyle = playing ? '#ffffff' : '#ffd740';
        ctx.fillRect(x + w / 2 - 6, y + h - 5, 12, 2); // "PRESS START" bar
      }
      ctx.fillStyle = `rgba(120,160,255,${playing ? 0.18 : 0.08})`;
      ctx.fillRect(x, y, w, h);
    }

    if (fx.type === 'fish') {
      // light caustics, bubbles going up, and three fish swimming back and forth
      for (let i = 0; i < 5; i++) {
        const p = (t * 0.35 + i / 5) % 1;
        ctx.fillStyle = `rgba(220,245,255,${0.7 * (1 - p)})`;
        ctx.fillRect(x + w * (0.15 + 0.17 * i) + Math.sin(t * 3 + i) * 1.5, y + h - p * h, 2, 2);
      }
      const colors = ['#ff9f43', '#feca57', '#ff6b6b'];
      for (let i = 0; i < 3; i++) {
        const phase = t * (0.25 + i * 0.07) + i * 2;
        const fx01 = (Math.sin(phase) + 1) / 2;            // 0..1 across the tank
        const dir = Math.cos(phase) >= 0 ? 1 : -1;        // swimming right or left
        const fxX = x + 6 + fx01 * (w - 12);
        const fxY = y + h * (0.3 + i * 0.2) + Math.sin(t * 2 + i) * 2;
        ctx.fillStyle = colors[i];
        ctx.fillRect(Math.round(fxX - 3), Math.round(fxY - 1), 6, 3);            // body
        ctx.fillRect(Math.round(fxX - 3 - dir * 3), Math.round(fxY - 2), 2, 5);  // tail
        ctx.fillStyle = '#1b2333';
        ctx.fillRect(Math.round(fxX + dir * 2), Math.round(fxY - 1), 1, 1);      // eye
      }
    }
    ctx.restore();
  });
}

// Floors for the hand-drawn rooms, in room coordinates (0,0 = room corner).
function drawRoomFloor(zone, ts) {
  const t = ts / 1000;
  const roomId = zone.id;
  const { w, h } = zoneSize(zone);

  if (roomId.startsWith('meeting-')) {
    // carpet: each meeting room its own colour so they're easy to tell apart,
    // with fixed speckle from hash2 for a woven look
    const base = { 'meeting-a': '#b9c8dc', 'meeting-b': '#bfd3bd', 'meeting-c': '#dcc9b3' }[roomId] || '#c8ccd4';
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        const r = hash2(x + zone.x, y);
        if (r > 0.8) {
          ctx.fillStyle = r > 0.9 ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.1)';
          ctx.fillRect(x, y, 4, 4);
        }
      }
    }
    // wall along the top, where the TV hangs
    ctx.fillStyle = '#e8e4dc';
    ctx.fillRect(0, 0, w, 36);
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    ctx.fillRect(0, 36, w, 4);
    return;
  }

  if (roomId === 'main') {
    // wood floor: horizontal planks, staggered seams, subtle grain streaks
    const plankH = 28, plankW = 90;
    for (let y = 0; y < h; y += plankH) {
      const row = y / plankH;
      ctx.fillStyle = row % 2 === 0 ? '#c9975f' : '#c28f56';
      ctx.fillRect(0, y, w, plankH);
      ctx.strokeStyle = 'rgba(90,60,30,0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();

      const offset = (row % 2) * (plankW / 2);
      for (let x = -plankW + offset, col = 0; x < w; x += plankW, col++) {
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y + plankH); ctx.stroke();
        // one faint grain streak per plank, position/length varies per plank via hash
        const g = hash2(row, col);
        ctx.strokeStyle = 'rgba(90,60,30,0.15)';
        ctx.beginPath();
        ctx.moveTo(x + 8 + g * (plankW - 40), y + plankH * 0.5);
        ctx.lineTo(x + 20 + g * (plankW - 40), y + plankH * 0.5);
        ctx.stroke();
      }
    }
    return;
  }

  if (roomId === 'lounge') {
    drawGrass(0, 0, w, h, t);
    return;
  }

  // default: checkerboard tile pattern (meeting room)
  for (let ty = 0; ty < h; ty += TILE) {
    for (let tx = 0; tx < w; tx += TILE) {
      const even = ((tx / TILE) + (ty / TILE)) % 2 === 0;
      ctx.fillStyle = even ? '#f7f9fc' : '#f1f4fa';
      ctx.fillRect(tx, ty, TILE, TILE);
    }
  }
}

function draw(ts) {
  ts = ts || 0;
  ctx.clearRect(0, 0, MAP_W, MAP_H);
  ctx.imageSmoothingEnabled = false;
  // Everything below is drawn in world coordinates; shifting the whole canvas
  // by -camera makes the visible window follow the player. Rounded so pixel art
  // stays crisp instead of blurring on fractional offsets.
  // Zoom first (scale), then shift by the camera. The shift is rounded to whole
  // *screen* pixels so pixel art stays crisp at any zoom.
  ctx.save();
  ctx.scale(zoom, zoom);
  ctx.translate(-Math.round(camera.x * zoom) / zoom, -Math.round(camera.y * zoom) / zoom);
  drawGround(ts);
  ZONES.forEach((zone) => drawZone(zone, ts));
  drawStationsBusy(ts);
  if (typeof drawWalkTarget === 'function') drawWalkTarget(); // the "walk here" ring

  // proximity radius hint around me (subtle) - not in a private room,
  // where distance doesn't matter
  const myArea = privateAreaAt(myPos.x, myPos.y);
  if (myArea) {
    // the whole room glows a little: "everyone in here can hear you"
    ctx.fillStyle = 'rgba(106,76,180,0.08)';
    ctx.fillRect(myArea.x, myArea.y, myArea.w, myArea.h);
  } else {
    ctx.beginPath();
    ctx.arc(myPos.x, myPos.y, 70, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(79,140,255,0.15)';
    ctx.stroke();
  }

  // Courtyard items and people go in ONE list sorted by y (painter's
  // algorithm), so you can stand behind a tree and be hidden by its leaves,
  // or in front of it and cover its trunk.
  const M = 200; // margin: tree canopies, lamp heads and the pond stick out of their box
  const visibleYard = YARD_DECOR.filter((d) =>
    d.x + (d.w || 0) + M > camera.x && d.x - M < camera.x + viewW() &&
    d.y + (d.h || 0) + M > camera.y && d.y - M < camera.y + viewH()
  ).map((d) => ({ y: yardSortY(d), draw: () => drawYardItem(d, ts) }));
  const people = Object.values(usersInRoom).map((u) => {
    const isMe = u.id === myId;
    const p = isMe ? myPos : { x: u.x, y: u.y };
    const st = motion[u.id] || { facing: 'down', frame: 0 };
    const look = isMe ? myLook : u.look;
    const muted = isMe ? !media.mic : u.mic === false;
    const item = isMe ? myItem : u.item;
    return { y: p.y, draw: () => drawAvatar(p.x, p.y, look, u.name, isMe, u.status, st, muted, item, u.id) };
  });
  visibleYard.concat(people).sort((a, b) => a.y - b.y).forEach((item) => item.draw());
  drawSeatHint();
  refreshPokeButtons();
  // lamp light on top of everything, so it also falls on people
  YARD_DECOR.filter((d) => d.type === 'lamp').forEach((d) => drawLampGlow(d, ts));
  drawButterflies(ts);
  ctx.restore();
}

function groundShadow(cx, groundY, rx, ry) {
  ctx.beginPath();
  ctx.ellipse(cx, groundY, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(27,35,51,0.14)';
  ctx.fill();
}

function drawDecor(z, ts) {
  const t = ts / 1000;

  if (z.type === 'rug') {
    ctx.fillStyle = '#e9d8c3';
    roundRect(ctx, z.x, z.y, z.w, z.h, 14);
    ctx.fill();
    return;
  }

  if (z.type === 'window') {
    // top-down wall strip with window panes + a gently fluttering curtain
    ctx.fillStyle = '#cfe6ff';
    ctx.fillRect(z.x, z.y, z.w, z.h);
    ctx.strokeStyle = '#9fc3ef';
    ctx.lineWidth = 2;
    for (let i = 0; i <= 3; i++) {
      const px = z.x + (z.w / 3) * i;
      ctx.beginPath(); ctx.moveTo(px, z.y); ctx.lineTo(px, z.y + z.h); ctx.stroke();
    }
    const sway = Math.sin(t * 1.4) * 3;
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.beginPath();
    ctx.moveTo(z.x, z.y);
    ctx.quadraticCurveTo(z.x + z.w / 2 + sway, z.y + z.h * 1.6, z.x + z.w, z.y);
    ctx.lineTo(z.x + z.w, z.y);
    ctx.lineTo(z.x, z.y);
    ctx.closePath();
    ctx.fill();
    return;
  }

  if (z.type === 'plant') {
    groundShadow(z.x, z.y + z.r * 0.7, z.r * 0.8, z.r * 0.3);
    ctx.fillStyle = '#a46c3d';
    ctx.beginPath();
    ctx.ellipse(z.x, z.y + z.r * 0.5, z.r * 0.6, z.r * 0.35, 0, 0, Math.PI * 2);
    ctx.fill();
    // leaf cluster viewed from above, ambient sway via continuous sin easing
    const sway = Math.sin(t * 1.8 + z.x) * 3;
    ctx.fillStyle = '#3fa86b';
    for (let i = 0; i < 5; i++) {
      const angle = (Math.PI * 2 * i) / 5 + sway * 0.05;
      const lx = z.x + Math.cos(angle) * z.r * 0.5;
      const ly = z.y + Math.sin(angle) * z.r * 0.5 * 0.6;
      ctx.beginPath();
      ctx.ellipse(lx, ly, z.r * 0.4, z.r * 0.25, angle, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#2f8a56';
    ctx.beginPath();
    ctx.ellipse(z.x, z.y, z.r * 0.35, z.r * 0.35, 0, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (z.type === 'printer') {
    groundShadow(z.x + z.w / 2, z.y + z.h + 4, z.w / 2, 8);
    ctx.fillStyle = '#9aa3b5';
    roundRect(ctx, z.x, z.y, z.w, z.h, 6);
    ctx.fill();
    ctx.strokeStyle = '#7a8296';
    ctx.lineWidth = 2;
    ctx.stroke();

    // A repeating "print job" cycle using the remainder operator (%): every
    // PRINT_CYCLE seconds the job restarts from 0, like a clock hand looping
    // back to 12. For the first PRINT_DURATION seconds of each cycle we are
    // "printing" (blinking light + paper sliding out); the rest of the time
    // the printer just sits idle.
    const PRINT_CYCLE = 4, PRINT_DURATION = 1.6;
    const cyclePos = t % PRINT_CYCLE;
    const printing = cyclePos < PRINT_DURATION;

    // status light: fast blink while printing, solid dim while idle
    const blink = printing ? (Math.sin(t * 18) > 0 ? 1 : 0.2) : 0.35;
    ctx.beginPath();
    ctx.arc(z.x + z.w - 8, z.y + 8, 3, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(46,204,113,${blink})`;
    ctx.fill();

    if (printing) {
      // paper progress goes 0 -> 1 across the printing window, then the sheet
      // is "done" and disappears once the cycle moves past PRINT_DURATION
      const progress = cyclePos / PRINT_DURATION;
      const paperOutH = progress * 22;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(z.x + z.w * 0.2, z.y - paperOutH + 4, z.w * 0.6, Math.min(paperOutH, 18));
      ctx.strokeStyle = '#d8dce5';
      ctx.lineWidth = 1;
      ctx.strokeRect(z.x + z.w * 0.2, z.y - paperOutH + 4, z.w * 0.6, Math.min(paperOutH, 18));
    }

    if (z.label) {
      ctx.fillStyle = '#7a8bb0';
      ctx.font = '11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(z.label, z.x + z.w / 2, z.y + z.h + 16);
    }
    return;
  }

  if (z.type === 'coffee') {
    groundShadow(z.x + z.w / 2, z.y + z.h + 4, z.w / 2, 8);
    ctx.fillStyle = '#6b4a37';
    roundRect(ctx, z.x, z.y, z.w, z.h, 8);
    ctx.fill();
    ctx.strokeStyle = '#4f3527';
    ctx.lineWidth = 2;
    ctx.stroke();
    // little cup on the front
    ctx.fillStyle = '#f0f0f0';
    ctx.fillRect(z.x + z.w / 2 - 6, z.y + z.h - 14, 12, 10);

    // steam: 3 wisps looping upward forever. Each wisp's height within its
    // loop comes from `(t * speed + offset) % 1`, which is just "count from
    // 0 to 1, then snap back to 0 and repeat" - the same modulo trick as the
    // printer cycle, just used to respawn a particle instead of a print job.
    for (let i = 0; i < 3; i++) {
      const loopT = (t * 0.4 + i / 3) % 1; // 0 -> 1 -> 0 -> 1 ... offset per wisp
      const wispX = z.x + z.w / 2 + Math.sin(t * 2 + i) * 4;
      const wispY = z.y - loopT * 26;
      const fade = 1 - loopT; // fades out as it rises, like real steam
      ctx.beginPath();
      ctx.ellipse(wispX, wispY, 3, 5, 0, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,255,255,${fade * 0.5})`;
      ctx.fill();
    }

    if (z.label) {
      ctx.fillStyle = '#7a8bb0';
      ctx.font = '11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(z.label, z.x + z.w / 2, z.y + z.h + 16);
    }
    return;
  }

  if (z.type === 'sprite') {
    const img = z.cutout ? cutOutSprite(z) : imageFor(z.src);
    if (!img) return; // still loading
    ctx.save();
    if (z.rotate) {
      // turn around the sprite's top-left: after rotating 90° clockwise, the
      // picture's width runs downward, so shift right by the new width
      ctx.translate(z.x + z.w, z.y);
      ctx.rotate(Math.PI / 2);
      if (z.cutout) ctx.drawImage(img, 0, 0, z.h, z.w);
      else ctx.drawImage(img, z.sx, z.sy, z.sw, z.sh, 0, 0, z.h, z.w);
    } else {
      if (z.cutout) ctx.drawImage(img, z.x, z.y, z.w, z.h);
      else ctx.drawImage(img, z.sx, z.sy, z.sw, z.sh, z.x, z.y, z.w, z.h);
    }
    ctx.restore();
    return;
  }

  if (z.type === 'whiteboard') {
    // wall whiteboard with a little chart that slowly "gets drawn" and resets
    ctx.fillStyle = '#9aa3b2';
    ctx.fillRect(z.x, z.y, z.w, z.h);
    ctx.fillStyle = '#fbfcfe';
    ctx.fillRect(z.x + 2, z.y + 2, z.w - 4, z.h - 4);
    const progress = (t * 0.25 + z.x * 0.01) % 1; // 0..1, then starts over
    const bars = [0.5, 0.8, 0.35, 0.65];
    bars.forEach((v, i) => {
      if (progress < i / bars.length) return;
      ctx.fillStyle = ['#4f8cff', '#e86a6a', '#2ecc71', '#f1c40f'][i];
      const bh = v * (z.h - 10);
      ctx.fillRect(z.x + 6 + i * 11, z.y + z.h - 4 - bh, 7, bh);
    });
    ctx.fillStyle = '#c9ced8'; // marker tray
    ctx.fillRect(z.x + 4, z.y + z.h, z.w - 8, 3);
    return;
  }

  if (z.type === 'clock') {
    // wall clock whose hands really follow your computer's time
    ctx.fillStyle = '#2f333a';
    ctx.beginPath(); ctx.arc(z.x, z.y, z.r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fbfcfe';
    ctx.beginPath(); ctx.arc(z.x, z.y, z.r - 2, 0, Math.PI * 2); ctx.fill();
    const now = new Date();
    const hand = (turns, len, width, color) => {
      const a = turns * Math.PI * 2 - Math.PI / 2; // 0 turns = pointing up
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(z.x, z.y);
      ctx.lineTo(z.x + Math.cos(a) * len, z.y + Math.sin(a) * len);
      ctx.stroke();
    };
    hand(((now.getHours() % 12) + now.getMinutes() / 60) / 12, z.r * 0.5, 2, '#2f333a');
    hand((now.getMinutes() + now.getSeconds() / 60) / 60, z.r * 0.75, 1.5, '#2f333a');
    hand(now.getSeconds() / 60, z.r * 0.8, 1, '#e74c3c');
    return;
  }

  if (z.type === 'cabinet') {
    // low side cabinet with a water jug and glasses
    groundShadow(z.x + z.w / 2, z.y + z.h + 3, z.w / 2 + 2, 5);
    ctx.fillStyle = '#3d4452';
    ctx.fillRect(z.x, z.y, z.w, z.h);
    ctx.fillStyle = '#566074';
    ctx.fillRect(z.x + 2, z.y + 2, z.w - 4, z.h - 4);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(z.x + 2, z.y + 2, z.w - 4, 2);
    // jug: glass body, water level gently sloshing
    ctx.fillStyle = 'rgba(200,230,255,0.7)';
    ctx.fillRect(z.x + 9, z.y + 12, 16, 22);
    const slosh = Math.sin(t * 2 + z.x) * 1;
    ctx.fillStyle = '#6cb8de';
    ctx.fillRect(z.x + 10, z.y + 20 + slosh, 14, 13 - slosh);
    // glasses
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = 'rgba(220,240,255,0.85)';
      ctx.beginPath(); ctx.arc(z.x + 17, z.y + 48 + i * 13, 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(108,184,222,0.6)';
      ctx.beginPath(); ctx.arc(z.x + 17, z.y + 48 + i * 13, 3, 0, Math.PI * 2); ctx.fill();
    }
    return;
  }

  if (z.type === 'screen') {
    // wall TV: dark frame, screen slowly cycling like a slideshow
    ctx.fillStyle = '#23272f';
    ctx.fillRect(z.x, z.y, z.w, z.h);
    const hue = 200 + Math.sin(t * 0.4 + z.x) * 20;
    ctx.fillStyle = `hsl(${hue}, 45%, 62%)`;
    ctx.fillRect(z.x + 2, z.y + 2, z.w - 4, z.h - 4);
    return;
  }

  if (z.type === 'desk' || z.type === 'table') {
    groundShadow(z.x + z.w / 2, z.y + z.h + 4, z.w / 2, 8);
    ctx.fillStyle = '#deb887';
    roundRect(ctx, z.x, z.y, z.w, z.h, 8);
    ctx.fill();
    ctx.strokeStyle = '#c9a876';
    ctx.lineWidth = 2;
    ctx.stroke();
    // monitor, seen from above as a dark rectangle with a flickering screen glow
    const mw = z.w * 0.32, mh = z.h * 0.4;
    const mx = z.x + z.w / 2 - mw / 2, my = z.y + z.h * 0.15;
    ctx.fillStyle = '#2c3446';
    roundRect(ctx, mx, my, mw, mh, 3);
    ctx.fill();
    const flicker = 0.55 + Math.sin(t * 5 + z.x) * 0.15 + Math.sin(t * 13 + z.y) * 0.08;
    ctx.fillStyle = `rgba(120,200,255,${Math.max(0.25, flicker)})`;
    ctx.fillRect(mx + 3, my + 3, mw - 6, mh - 6);
    // keyboard
    ctx.fillStyle = '#cbb18f';
    ctx.fillRect(z.x + z.w / 2 - mw / 2, my + mh + 8, mw, mh * 0.35);
    if (z.label) {
      ctx.fillStyle = '#7a8bb0';
      ctx.font = '11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(z.label, z.x + z.w / 2, z.y + z.h + 16);
    }
    return;
  }

  if (z.type === 'sofa') {
    groundShadow(z.x + z.w / 2, z.y + z.h + 4, z.w / 2, 8);
    ctx.fillStyle = '#6f9bd8';
    roundRect(ctx, z.x, z.y, z.w, z.h, 16);
    ctx.fill();
    ctx.strokeStyle = '#4f7ab4';
    ctx.lineWidth = 2;
    ctx.stroke();
    // cushion seams, top-down
    ctx.strokeStyle = 'rgba(27,35,51,0.2)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 3; i++) {
      const sx = z.x + (z.w / 3) * i;
      ctx.beginPath(); ctx.moveTo(sx, z.y + 6); ctx.lineTo(sx, z.y + z.h - 6); ctx.stroke();
    }
    if (z.label) {
      ctx.fillStyle = '#7a8bb0';
      ctx.font = '11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(z.label, z.x + z.w / 2, z.y + z.h + 16);
    }
    return;
  }
}

// Little speech-bubble tip next to a free chair, or how to stand up. On a
// phone there is no E key, so it names the button at the bottom instead.
function drawSeatHint() {
  const press = typeof touchOnly === 'function' && touchOnly() ? 'Tap the button below' : 'Press E';
  let text, x, y;
  if (mySeat) {
    text = press + ' to stand up';
    x = myPos.x; y = myPos.y + CHAR_FEET_OFFSET + 22;
  } else {
    if (myItem && myItem.stage === 'making') return; // the "being made" bubble is shown there
    const seat = seatNearMe();
    const near = stationNearMe();
    const seatDist = seat ? Math.hypot(seat.stand.x - myPos.x, seat.stand.y - myPos.y) : Infinity;
    if (near && near.dist <= seatDist) {
      text = press + (near.station.menu === 'coffee' ? ' to order a drink ☕' : ' to grab a snack 🍪');
    } else if (seat) {
      text = press + (seat.working ? ' to sit and work' : ' to sit down');
    } else {
      return;
    }
    // above my head (above the name), so it never covers the character
    x = myPos.x; y = myPos.y + CHAR_FEET_OFFSET - CHAR_HEIGHT_UNITS * CHAR_PIXEL - 34;
  }
  ctx.font = 'bold 11px sans-serif';
  const w = ctx.measureText(text).width + 14;
  ctx.fillStyle = 'rgba(27,35,51,0.85)';
  roundRect(ctx, x - w / 2, y - 12, w, 20, 10);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.fillText(text, x, y + 2);
}

// ---- courtyard items (world coordinates) ----
function drawYardItem(d, ts) {
  if (['pond', 'hedge', 'sign', 'swing', 'picnic'].includes(d.type)) return drawParkItem(d, ts);
  const t = ts / 1000;

  if (d.type === 'lamp') {
    groundShadow(d.x + 10, d.y + 2, 16, 5);
    ctx.fillStyle = '#3b3f47'; // base plate
    ctx.fillRect(d.x - 7, d.y - 4, 14, 8);
    ctx.fillStyle = '#4a4f59'; // pole
    ctx.fillRect(d.x - 2, d.y - 62, 4, 60);
    ctx.fillStyle = '#2f333a'; // lamp head cap
    ctx.fillRect(d.x - 10, d.y - 72, 20, 6);
    ctx.fillStyle = '#ffe9a8'; // bulb
    ctx.fillRect(d.x - 7, d.y - 66, 14, 6);
    return;
  }

  if (d.type === 'bench') {
    groundShadow(d.x + d.w / 2, d.y + d.h + 3, d.w / 2 + 2, 5);
    ctx.fillStyle = '#6b6259'; // stone legs
    ctx.fillRect(d.x + 4, d.y + d.h - 6, 10, 8);
    ctx.fillRect(d.x + d.w - 14, d.y + d.h - 6, 10, 8);
    ctx.fillStyle = '#5c3d28'; // backrest
    ctx.fillRect(d.x, d.y, d.w, 7);
    for (let i = 0; i < 3; i++) { // seat slats
      ctx.fillStyle = shade('#a0673f', (i % 2) * -0.1);
      ctx.fillRect(d.x, d.y + 8 + i * 6, d.w, 5);
    }
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(d.x, d.y + 8, d.w, 1);
    return;
  }

  if (d.type === 'planter') {
    groundShadow(d.x + d.w / 2, d.y + d.h + 2, d.w / 2 + 4, 6);
    ctx.fillStyle = '#8a8378'; // stone box
    ctx.fillRect(d.x, d.y, d.w, d.h);
    ctx.fillStyle = '#a39c90';
    ctx.fillRect(d.x, d.y, d.w, 3);
    ctx.fillStyle = '#4b3526'; // soil
    ctx.fillRect(d.x + 5, d.y + 5, d.w - 10, d.h - 10);
    // shrubs along the long side, each sways a little
    const horizontal = d.w > d.h;
    const len = horizontal ? d.w : d.h;
    for (let i = 18; i < len - 10; i += 26) {
      const sway = Math.sin(t * 1.5 + i + d.x) * 1.5;
      const cx = horizontal ? d.x + i + sway : d.x + d.w / 2 + sway;
      const cy = horizontal ? d.y + d.h / 2 : d.y + i;
      const r = 13 + hash2(d.x + i, d.y) * 4;
      ctx.fillStyle = '#3e6b35';
      ctx.beginPath(); ctx.arc(cx, cy + 2, r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#548a45';
      ctx.beginPath(); ctx.arc(cx - 2, cy - 1, r * 0.75, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#6fa257';
      ctx.beginPath(); ctx.arc(cx - 4, cy - 4, r * 0.35, 0, Math.PI * 2); ctx.fill();
    }
    return;
  }

  if (d.type === 'flowers') {
    ctx.fillStyle = '#6f675d'; // kerb
    ctx.fillRect(d.x - 3, d.y - 3, d.w + 6, d.h + 6);
    ctx.fillStyle = '#4b3526';
    ctx.fillRect(d.x, d.y, d.w, d.h);
    const colors = ['#e86a6a', '#f2c94c', '#f4f1e8', '#c77dd8'];
    for (let yy = d.y + 6; yy < d.y + d.h - 4; yy += 10) {
      for (let xx = d.x + 6; xx < d.x + d.w - 4; xx += 10) {
        const r = hash2(xx, yy);
        const sway = Math.sin(t * 2 + r * 10) * 1;
        ctx.fillStyle = '#4f7a3a';
        ctx.fillRect(xx - 1 + sway, yy - 1, 4, 5);
        ctx.fillStyle = colors[Math.floor(r * colors.length)];
        ctx.fillRect(xx - 2 + sway, yy - 3, 5, 4);
      }
    }
    return;
  }

  if (d.type === 'tree') {
    const r = d.r;
    groundShadow(d.x + 12, d.y + 2, r * 1.05, r * 0.45);
    ctx.fillStyle = '#5b3f2b'; // trunk
    ctx.fillRect(d.x - 7, d.y - 34, 14, 36);
    ctx.fillStyle = '#4a3222';
    ctx.fillRect(d.x + 2, d.y - 34, 5, 36);
    // canopy: three blobs, the top one sways the most (wind hits the top)
    const sway = Math.sin(t * 0.9 + d.x * 0.01) * 3;
    const cy = d.y - 34 - r * 0.7;
    ctx.fillStyle = '#35592e';
    ctx.beginPath(); ctx.arc(d.x + sway * 0.4, cy + r * 0.25, r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#467339';
    ctx.beginPath(); ctx.arc(d.x - r * 0.15 + sway * 0.7, cy, r * 0.8, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#5b8c47';
    ctx.beginPath(); ctx.arc(d.x - r * 0.3 + sway, cy - r * 0.25, r * 0.45, 0, Math.PI * 2); ctx.fill();
    // a few leaf highlights, fixed per tree thanks to hash2
    ctx.fillStyle = '#76a85c';
    for (let i = 0; i < 6; i++) {
      const lx = d.x + (hash2(d.x, i) - 0.6) * r * 1.2 + sway;
      const ly = cy + (hash2(i, d.y) - 0.7) * r * 1.1;
      ctx.fillRect(Math.round(lx), Math.round(ly), 5, 4);
    }
    return;
  }

  if (d.type === 'fountain') {
    const r = d.r;
    groundShadow(d.x + 6, d.y + r * 0.75, r * 1.05, r * 0.3);
    // stone rim (an ellipse: the top-down view is slightly tilted)
    ctx.fillStyle = '#9a9388';
    ctx.beginPath(); ctx.ellipse(d.x, d.y, r, r * 0.8, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#c3bdb2';
    ctx.beginPath(); ctx.ellipse(d.x, d.y - 3, r, r * 0.8, 0, 0, Math.PI * 2); ctx.fill();
    // water
    ctx.fillStyle = '#4f9fc9';
    ctx.beginPath(); ctx.ellipse(d.x, d.y - 1, r * 0.84, r * 0.66, 0, 0, Math.PI * 2); ctx.fill();
    // ripples: rings that grow and fade, restarting with % (like the steam)
    ctx.save();
    ctx.beginPath(); ctx.ellipse(d.x, d.y - 1, r * 0.84, r * 0.66, 0, 0, Math.PI * 2); ctx.clip();
    for (let i = 0; i < 3; i++) {
      const p = ((t * 0.5 + i / 3) % 1);
      ctx.strokeStyle = `rgba(220,240,255,${0.55 * (1 - p)})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(d.x, d.y - 1, 12 + p * r * 0.75, (12 + p * r * 0.75) * 0.8, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
    // centre pillar and bowl
    ctx.fillStyle = '#b3ada2';
    ctx.fillRect(d.x - 6, d.y - 30, 12, 28);
    ctx.fillStyle = '#d2ccc1';
    ctx.beginPath(); ctx.ellipse(d.x, d.y - 30, 18, 8, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#6cb8de';
    ctx.beginPath(); ctx.ellipse(d.x, d.y - 31, 13, 5, 0, 0, Math.PI * 2); ctx.fill();
    // water drops: each flies up and falls back along a little arc
    for (let i = 0; i < 8; i++) {
      const p = (t * 0.9 + i / 8) % 1;
      const angle = (Math.PI * 2 * i) / 8;
      const dist = p * 22;
      const lift = Math.sin(p * Math.PI) * 26; // up then down
      ctx.fillStyle = `rgba(210,238,255,${0.9 - p * 0.5})`;
      ctx.fillRect(
        Math.round(d.x + Math.cos(angle) * dist) - 1,
        Math.round(d.y - 34 - lift + Math.sin(angle) * dist * 0.6) - 1, 3, 3
      );
    }
  }
}

// Soft warm pool of light under each lamp, breathing very slightly.
function drawLampGlow(d, ts) {
  if (d.x + 120 < camera.x || d.x - 120 > camera.x + viewW() ||
      d.y + 120 < camera.y || d.y - 160 > camera.y + viewH()) return;
  const pulse = 0.9 + Math.sin(ts / 700 + d.x) * 0.1;
  const g = ctx.createRadialGradient(d.x, d.y - 62, 2, d.x, d.y - 40, 90);
  g.addColorStop(0, `rgba(255,228,150,${0.35 * pulse})`);
  g.addColorStop(1, 'rgba(255,228,150,0)');
  ctx.fillStyle = g;
  ctx.fillRect(d.x - 95, d.y - 150, 190, 200);
}

// ---- avatar: Gather-style top-down chibi with 4-direction facing ----
// The character's feet are a bit below the position (x, y) used for
// movement and collision, so the body stands "on" that spot.
const CHAR_FEET_OFFSET = 14;

// ---------- Poke ----------
// A little wave to get someone's attention: they hear a ping, see a message,
// and everyone in the room sees a 👋 bouncing over their head for 2 seconds.
const POKE_MS = 2000;
const pokes = {}; // userId -> time the wave started
let lastPokeSent = 0;

// You can only poke someone within arm's reach - and, in a meeting room, only
// someone in the same room. Same rule as the server (see POKE_RADIUS there).
const POKE_RADIUS = 200;
let pokeButtons = {}; // userId -> the 👋 button in the people list

function nearEnoughToPoke(u) {
  return !!u && canTalk({ x: myPos.x, y: myPos.y }, u, POKE_RADIUS);
}

// called every frame: grey out the buttons of people who are too far away
function refreshPokeButtons() {
  Object.entries(pokeButtons).forEach(([id, btn]) => {
    const u = usersInRoom[id];
    const near = nearEnoughToPoke(u);
    btn.disabled = !near;
    btn.title = near ? `Poke ${u ? u.name : ''}` : 'Too far away - walk closer to poke';
  });
}

function sendPoke(userId, name) {
  if (!nearEnoughToPoke(usersInRoom[userId])) { toast('Walk closer to poke them 👋'); return; }
  const now = performance.now();
  if (now - lastPokeSent < 3000) { toast('Wait a moment before poking again.'); return; }
  lastPokeSent = now;
  // poking is a click, so this is a good moment to ask about desktop pop-ups
  // (used only to tell you when someone pokes you while this tab is hidden)
  if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
  socket.emit('poke', { to: userId });
  toast(`👋 You poked ${name}`);
}

// short friendly "ping", made with Web Audio (no sound file to download)
function playPokePing() {
  const ctx = getAudioContext();
  if (!ctx) return;
  const now = ctx.currentTime;
  [880, 1320].forEach((freq, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, now + i * 0.12);
    gain.gain.linearRampToValueAtTime(0.25, now + i * 0.12 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.12 + 0.18);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now + i * 0.12);
    osc.stop(now + i * 0.12 + 0.2);
  });
}

// How a poked person reacts, frame by frame:
//  jump of fright -> topple over -> lie there a moment -> get back up.
// Returns how much to lift and tilt the body, or null when nothing is going on.
function pokeMotion(userId) {
  const startedAt = pokes[userId];
  if (!startedAt) return null;
  const t = (performance.now() - startedAt) / POKE_MS;
  if (t > 1) { delete pokes[userId]; return null; }
  const FALL = 74; // degrees: lying on the floor
  if (t < 0.12) {
    // startled: a small hop and a fast shiver
    return { lift: Math.sin((t / 0.12) * Math.PI) * 7, lean: Math.sin(t * Math.PI * 40) * 5 };
  }
  if (t < 0.32) {
    const k = (t - 0.12) / 0.2;
    return { lean: FALL * k * k, lift: 0 }; // tips over, faster and faster
  }
  if (t < 0.6) {
    // on the floor, bouncing a tiny bit
    return { lean: FALL - Math.sin((t - 0.32) * Math.PI * 10) * 2.5, lift: 0 };
  }
  if (t < 0.88) {
    const k = (t - 0.6) / 0.28;
    return { lean: FALL * (1 - k * k), lift: 0 }; // pushes itself back up
  }
  return { lean: Math.sin(t * Math.PI * 24) * 1.5, lift: 0 }; // still a bit shaky
}

// What floats over a poked person: ❗ at the fright, 💫 while on the floor,
// 👋 from whoever poked them.
function drawPokeWave(x, headTop, startedAt) {
  const t = (performance.now() - startedAt) / POKE_MS;
  if (t > 1) return;
  const icon = t < 0.3 ? '❗' : t < 0.75 ? '💫' : '👋';
  ctx.save();
  ctx.globalAlpha = t > 0.8 ? (1 - t) / 0.2 : 1;
  ctx.font = '18px sans-serif';
  ctx.textAlign = 'center';
  const bounce = Math.abs(Math.sin(t * Math.PI * 4)) * 6;
  ctx.fillText(icon, x, headTop - 20 - bounce);
  ctx.restore();
}

function drawAvatar(x, y, look, name, isMe, status, motionState, muted, item, userId) {
  const feetY = y + CHAR_FEET_OFFSET;
  groundShadow(x, feetY, 13, 4);
  if (isMe) {
    // a soft ring under my own feet, so I can find myself in a crowd
    ctx.strokeStyle = 'rgba(79,140,255,0.8)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(x, feetY, 16, 6, 0, 0, Math.PI * 2); ctx.stroke();
  }

  // body movement: being poked (falling over) wins over an emote
  const move = pokeMotion(userId) || emoteMotion(userId) || {};
  const lift = move.lift || 0;
  ctx.save();
  // tilting happens around the feet, so the character topples like a skittle
  if (move.lean) { ctx.translate(x, feetY); ctx.rotate(move.lean * Math.PI / 180); ctx.translate(-x, -feetY); }
  drawCharacter(ctx, x, feetY - lift, look, motionState);
  ctx.restore();

  const headTop = feetY - (motionState.bodyBob || 0) - CHAR_HEIGHT_UNITS * CHAR_PIXEL + (motionState.sitting ? 6 : 0);

  // name, with a light outline so it reads on any floor
  ctx.font = 'bold 11px sans-serif';
  ctx.textAlign = 'center';
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.strokeText(name, x, headTop - 8);
  ctx.fillStyle = '#1b2333';
  ctx.fillText(name, x, headTop - 8);

  // status dot next to the name
  const statusColor = { online: '#2ecc71', 'in-meeting': '#e74c3c', focus: '#f1c40f', away: '#bbb' }[status] || '#2ecc71';
  const nameW = ctx.measureText(name).width;
  ctx.beginPath();
  ctx.arc(x + nameW / 2 + 8, headTop - 12, 4, 0, Math.PI * 2);
  ctx.fillStyle = statusColor;
  ctx.fill();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // microphone off: small crossed-out mic before the name
  if (muted) {
    ctx.font = '10px sans-serif';
    ctx.fillText('🔇', x - nameW / 2 - 9, headTop - 8);
  }

  // food or drink in hand (see pantry.js)
  drawHeldItem(x, feetY, headTop, motionState.facing, motionState.sitting, item, isMe);

  // someone just poked this person (pokeMotion above makes them fall over)
  if (pokes[userId]) drawPokeWave(x, headTop, pokes[userId]);

  // emote bubble (public/emotes.js)
  drawEmoteBubble(x, headTop - lift, userId);
}

function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

// ---------- WebRTC ----------
// ---------- Camera & microphone ----------
// Your choices (mic on/off, camera on/off, which device) are remembered in
// this browser and apply at any time - also while you're already talking.
//
// How switching works while connected: each call has two "senders", one for
// sound and one for picture. Turning the camera off stops the camera (its
// light goes out) and tells the video sender to send nothing:
// sender.replaceTrack(null). Turning it on gets a fresh camera track and puts
// it back with replaceTrack(track). No need to hang up and call again.
const media = (() => {
  const saved = (() => { try { return JSON.parse(localStorage.getItem('remote-office-media')) || {}; } catch (e) { return {}; } })();
  const volume = Number(saved.volume);
  return {
    mic: saved.mic !== false, cam: saved.cam !== false,
    micId: saved.micId || '', camId: saved.camId || '',
    // how loud other people are. 1 = as sent, 2 = twice as loud (louder than
    // a normal <video> element can go on its own)
    volume: Number.isFinite(volume) ? Math.min(3, Math.max(0, volume)) : 1.5,
    // even out loud and quiet talkers (see connectAudio)
    compress: saved.compress !== false
  };
})();
function saveMedia() {
  try { localStorage.setItem('remote-office-media', JSON.stringify(media)); } catch (e) {}
}

// localStream holds whatever real tracks are on right now (0, 1 or 2)
function currentTrack(kind) {
  return localStream && localStream.getTracks().find((t) => t.kind === kind);
}

function constraintsFor(kind) {
  const id = kind === 'audio' ? media.micId : media.camId;
  // autoGainControl: a quiet speaker far from the mic is pulled up automatically
  const base = kind === 'audio'
    ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    : { width: 640, height: 480 };
  return id ? { ...base, deviceId: { exact: id } } : base;
}

async function openTrack(kind) {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ [kind]: constraintsFor(kind) });
    return stream.getTracks()[0];
  } catch (err) {
    if (kind === 'audio' ? media.micId : media.camId) {
      // the saved device is gone (unplugged?): fall back to the default one
      if (kind === 'audio') media.micId = ''; else media.camId = '';
      saveMedia();
      return openTrack(kind);
    }
    console.warn('Could not open', kind, err);
    return null;
  }
}

// Start (or restart) one kind of track according to `media`, and push the
// change to every open call.
async function applyTrack(kind) {
  if (!localStream) return;
  const wanted = kind === 'audio' ? media.mic : media.cam;
  const old = currentTrack(kind);
  if (old) {
    localStream.removeTrack(old);
    old.stop(); // really releases the device: camera light goes off
  }
  const track = wanted ? await openTrack(kind) : null;
  if (track) localStream.addTrack(track);
  Object.values(peers).forEach((entry) => {
    const sender = entry.senders[kind];
    if (sender) sender.replaceTrack(track).catch((e) => console.warn('replaceTrack', e));
  });
  if (kind === 'audio') startMicMeter(track);
  showLocalPreview();
  refreshMediaUI();
}

let localStreamStarting = null;
function ensureLocalStream() {
  if (localStreamStarting) return localStreamStarting;
  localStream = new MediaStream();
  localStreamStarting = (async () => {
    if (!navigator.mediaDevices) {
      // browsers only allow camera/mic on https:// or http://localhost
      document.getElementById('cam-status').textContent =
        'The browser blocked camera/mic because this page is not on https or localhost';
      return localStream;
    }
    // Ask for both in ONE request, so the browser shows a single permission popup
    if (media.mic || media.cam) {
      try {
        const both = await navigator.mediaDevices.getUserMedia({
          audio: media.mic ? constraintsFor('audio') : false,
          video: media.cam ? constraintsFor('video') : false
        });
        both.getTracks().forEach((t) => localStream.addTrack(t));
      } catch (err) {
        console.warn('getUserMedia failed, trying one by one', err);
        // e.g. no camera plugged in: still try to get whatever exists
        if (media.mic) await applyTrack('audio');
        if (media.cam) await applyTrack('video');
      }
    }
    startMicMeter(currentTrack('audio'));
    showLocalPreview();
    refreshMediaUI();
    fillDeviceLists(); // device names are only visible after permission
    return localStream;
  })();
  return localStreamStarting;
}

// Give the preview a fresh stream object whenever tracks change - a <video>
// doesn't always notice tracks added to the stream it's already playing.
function showLocalPreview() {
  const video = document.getElementById('local-video');
  video.srcObject = localStream ? new MediaStream(localStream.getTracks()) : null;
}

// One call per person, even if asked many times at once.
const wantedPeers = new Set();    // people the server says are near me
const pendingPeers = {};          // peerId -> promise while my camera is starting
const signalQueues = {};          // peerId -> promise chain of their signals
function getOrCreatePeer(peerId, isInitiator) {
  if (peers[peerId]) return Promise.resolve(peers[peerId]);
  if (!pendingPeers[peerId]) {
    pendingPeers[peerId] = ensureLocalStream().then(() => {
      delete pendingPeers[peerId];
      if (peers[peerId]) return peers[peerId];
      // walked away while the permission popup was open: don't start calling
      if (isInitiator && !wantedPeers.has(peerId)) return null;
      return createPeerConnection(peerId, isInitiator);
    });
  }
  return pendingPeers[peerId];
}

function toggleMedia(kind) {
  if (kind === 'audio') media.mic = !media.mic; else media.cam = !media.cam;
  saveMedia();
  if (socket) socket.emit('set-media', { mic: media.mic, cam: media.cam });
  refreshMediaUI();
  if (localStream) applyTrack(kind);
}

function refreshMediaUI() {
  const micBtn = document.getElementById('toggle-mic');
  const camBtn = document.getElementById('toggle-cam');
  micBtn.classList.toggle('off', !media.mic);
  camBtn.classList.toggle('off', !media.cam);
  micBtn.textContent = media.mic ? '🎤 Mic' : '🔇 Mic';
  // the same two buttons on the meeting bar
  const mtMic = document.getElementById('mt-mic');
  const mtCam = document.getElementById('mt-cam');
  if (mtMic) {
    mtMic.classList.toggle('off', !media.mic);
    mtMic.textContent = media.mic ? '🎤' : '🔇';
    mtCam.classList.toggle('off', !media.cam);
    mtCam.textContent = media.cam ? '📷' : '🚫';
  }
  const cover = document.getElementById('local-cam-off');
  cover.classList.toggle('hidden', !!(media.cam && currentTrack('video')));
  cover.textContent = !media.cam ? '📷 Camera is off'
    : localStream ? '📷 Camera could not start'
    : '📷 Camera ready — click ⚙️ to preview';
  let status;
  if (!localStream) status = 'Camera and mic only connect when you are near someone';
  else if ((media.mic && !currentTrack('audio')) || (media.cam && !currentTrack('video'))) status = 'Camera/mic could not start — check your browser permissions';
  else status = `Mic ${media.mic ? 'on' : 'off'} · Camera ${media.cam ? 'on' : 'off'}`;
  document.getElementById('cam-status').textContent = status;
  if (meetingView) showMyMeetingTile(); // keep my own big tile in step
}

async function fillDeviceLists() {
  if (!navigator.mediaDevices) return;
  const devices = await navigator.mediaDevices.enumerateDevices();
  [['audioinput', 'mic-select', 'micId', 'Micro'], ['videoinput', 'cam-select', 'camId', 'Camera']].forEach(([kind, id, key, word]) => {
    const select = document.getElementById(id);
    const list = devices.filter((d) => d.kind === kind);
    select.innerHTML = '';
    list.forEach((d, i) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `${word} ${i + 1}`;
      select.appendChild(opt);
    });
    const inUse = currentTrack(kind === 'audioinput' ? 'audio' : 'video');
    const activeId = (inUse && inUse.getSettings().deviceId) || media[key];
    if (activeId) select.value = activeId;
  });
}

// Live bar showing how loud the mic is, so you can check the right one is picked.
let micMeter = null;
function startMicMeter(track) {
  if (micMeter) { micMeter.stop(); micMeter = null; }
  const bar = document.getElementById('mic-level');
  bar.style.width = '0';
  if (!track) return;
  const audio = new AudioContext();
  const analyser = audio.createAnalyser();
  analyser.fftSize = 256;
  audio.createMediaStreamSource(new MediaStream([track])).connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  let running = true;
  (function tick() {
    if (!running) return;
    analyser.getByteTimeDomainData(data);
    let peak = 0;
    data.forEach((v) => { peak = Math.max(peak, Math.abs(v - 128)); });
    bar.style.width = Math.min(100, peak * 1.6) + '%';
    requestAnimationFrame(tick);
  })();
  micMeter = { stop: () => { running = false; audio.close(); } };
}

function initMediaControls() {
  document.getElementById('toggle-mic').addEventListener('click', () => toggleMedia('audio'));
  document.getElementById('toggle-cam').addEventListener('click', () => toggleMedia('video'));
  document.getElementById('toggle-media-settings').addEventListener('click', () => {
    const panel = document.getElementById('media-settings');
    panel.classList.toggle('hidden');
    // opening settings starts camera/mic so you can see and hear the test
    if (!panel.classList.contains('hidden')) ensureLocalStream().then(fillDeviceLists);
  });
  document.getElementById('mic-select').addEventListener('change', (e) => {
    media.micId = e.target.value; saveMedia(); applyTrack('audio');
  });
  document.getElementById('cam-select').addEventListener('change', (e) => {
    media.camId = e.target.value; saveMedia(); applyTrack('video');
  });
  const volume = document.getElementById('volume-range');
  volume.value = String(Math.round(media.volume * 100));
  const showVolume = () => { document.getElementById('volume-value').textContent = `${Math.round(media.volume * 100)}%`; };
  showVolume();
  const compress = document.getElementById('compress-toggle');
  compress.checked = media.compress;
  compress.addEventListener('change', (e) => {
    media.compress = e.target.checked;
    applyCompression();
    saveMedia();
  });
  volume.addEventListener('input', (e) => {
    media.volume = Number(e.target.value) / 100;
    showVolume();
    applyVolume();
    saveMedia();
  });
  // keyboard shortcuts M (mic) and V (video), ignored while typing
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.repeat) return;
    if (e.key.toLowerCase() === 'm') toggleMedia('audio');
    if (e.key.toLowerCase() === 'v') toggleMedia('video');
  });
  if (navigator.mediaDevices) navigator.mediaDevices.addEventListener('devicechange', fillDeviceLists);
  refreshMediaUI();
}

// A silent / blank track, only used so every call always has one sound sender
// and one picture sender, even if your mic or camera is off at the start.
function placeholderTrack(kind) {
  if (kind === 'audio') {
    placeholderTrack.audio = placeholderTrack.audio || new AudioContext(); // one is enough
    return placeholderTrack.audio.createMediaStreamDestination().stream.getAudioTracks()[0];
  }
  const cv = document.createElement('canvas');
  cv.width = 2; cv.height = 2;
  return cv.captureStream(1).getVideoTracks()[0];
}

// ---------- Making other people louder ----------
// A <video> element can only go up to its own 100%. To get past that, the
// sound is sent through the Web Audio "mixer": source -> gain -> speakers.
// gain 2 = twice as loud. The element itself is muted so we don't hear both.
let audioCtx = null;
function getAudioContext() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}
// browsers only allow sound after the person has clicked something
['click', 'keydown'].forEach((ev) =>
  document.addEventListener(ev, () => { if (audioCtx) getAudioContext(); }, { passive: true }));

function attachVolume(peerId, stream, video) {
  const entry = peers[peerId];
  if (!entry || !stream.getAudioTracks().length) return;
  const ctx = getAudioContext();
  if (!ctx) return; // no Web Audio: fall back to the element's own sound
  try {
    if (entry.audio) entry.audio.source.disconnect();
    const source = ctx.createMediaStreamSource(stream);
    const gain = ctx.createGain();
    gain.gain.value = media.volume;
    // Compressor: turns loud bits down so the whole voice can be turned up
    // without the shouting parts breaking up. Quiet talkers end up as loud as
    // loud ones.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -28; // above this, start holding the sound back
    comp.knee.value = 24;       // ease into it instead of a hard stop
    comp.ratio.value = 10;      // how hard to hold it back
    comp.attack.value = 0.004;  // react almost at once
    comp.release.value = 0.25;  // let go smoothly
    entry.audio = { source, gain, comp };
    connectAudio(entry);
    video.muted = true; // the mixer plays it instead
    // Chrome bug workaround: the element must still be playing the stream for
    // audio to flow, so we keep it attached and silent.
    video.play().catch(() => {});
  } catch (err) {
    console.warn('volume boost not available', err);
  }
}

// wire the chain: source -> [compressor] -> gain -> speakers
function connectAudio(entry) {
  const { source, gain, comp } = entry.audio;
  const ctx = getAudioContext();
  try { source.disconnect(); comp.disconnect(); gain.disconnect(); } catch (e) {}
  if (media.compress) source.connect(comp).connect(gain);
  else source.connect(gain);
  gain.connect(ctx.destination);
}

function applyCompression() {
  Object.values(peers).forEach((entry) => { if (entry.audio) connectAudio(entry); });
}

function applyVolume() {
  Object.values(peers).forEach((entry) => {
    if (entry.audio) entry.audio.gain.gain.value = media.volume;
    else if (entry.tile) {
      const v = entry.tile.querySelector('video');
      if (v) v.volume = Math.min(1, media.volume);
    }
  });
}

function createPeerConnection(peerId, isInitiator) {
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
  });

  const senders = {};
  ['audio', 'video'].forEach((kind) => {
    const real = currentTrack(kind);
    if (real) {
      senders[kind] = pc.addTrack(real, localStream);
    } else {
      // reserve the slot, then send nothing until it's switched on
      const placeholder = placeholderTrack(kind);
      senders[kind] = pc.addTrack(placeholder, localStream || new MediaStream());
      senders[kind].replaceTrack(null);
      placeholder.stop();
    }
  });

  pc.onicecandidate = (e) => {
    if (e.candidate) {
      socket.emit('rtc-signal', { to: peerId, signal: { candidate: e.candidate } });
    }
  };

  const tile = document.createElement('div');
  tile.className = 'peer-video-tile';
  const video = document.createElement('video');
  video.autoplay = true;
  video.playsInline = true;
  const camOff = document.createElement('div');
  camOff.className = 'peer-cam-off hidden';
  const muted = document.createElement('div');
  muted.className = 'peer-muted hidden';
  muted.textContent = '🔇';
  const name = document.createElement('div');
  name.className = 'peer-name';
  tile.append(video, camOff, muted, name);
  putTile(tile, document.getElementById(meetingView ? 'meeting-grid' : 'video-layer'));

  pc.ontrack = (e) => {
    video.srcObject = e.streams[0];
    attachVolume(peerId, e.streams[0], video);
  };

  peers[peerId] = { pc, tile, video, senders, camOff, muted, name };
  refreshPeerTile(peerId);
  refreshMeetingView();

  if (isInitiator) {
    pc.createOffer()
      .then((offer) => pc.setLocalDescription(offer))
      .then(() => {
        socket.emit('rtc-signal', { to: peerId, signal: { sdp: pc.localDescription } });
      });
  }

  return peers[peerId];
}

// Move a video tile into its box. On the map a tile is placed by hand with
// left/top; in the meeting the grid decides where it goes, so those leftover
// coordinates have to be cleared or they shift the tile out of its cell.
function putTile(tile, box) {
  if (box.id !== 'video-layer') { tile.style.left = ''; tile.style.top = ''; }
  box.appendChild(tile);
}

// Fill a "camera is off" panel with the person's character face, the way a
// meeting app shows a round profile picture. Redrawn only when the look
// changes, because this runs on every room update.
function showFaceInstead(box, look) {
  const key = JSON.stringify(look || null);
  if (box.dataset.face === key) return;
  box.dataset.face = key;
  box.innerHTML = '';
  const face = document.createElement('canvas');
  face.width = 40; face.height = 40;
  face.style.imageRendering = 'pixelated';
  drawLookIcon(face, look, true);
  box.appendChild(face);
}

// show the other person's name, and whether their camera / mic is off
function refreshPeerTile(peerId) {
  const entry = peers[peerId];
  const u = usersInRoom[peerId];
  if (!entry || !u) return;
  entry.name.textContent = u.name;
  const camOn = u.cam !== false;
  entry.camOff.classList.toggle('hidden', camOn);
  if (entry.video) entry.video.style.visibility = camOn ? '' : 'hidden';
  if (!camOn) showFaceInstead(entry.camOff, u.look);
  entry.muted.classList.toggle('hidden', u.mic !== false);
}

function closePeer(peerId) {
  delete signalQueues[peerId];
  const entry = peers[peerId];
  if (!entry) return;
  try { entry.pc.close(); } catch (e) {}
  if (entry.audio) {
    try { entry.audio.source.disconnect(); entry.audio.comp.disconnect(); entry.audio.gain.disconnect(); } catch (e) {}
  }
  if (entry.tile && entry.tile.parentNode) entry.tile.parentNode.removeChild(entry.tile);
  delete peers[peerId];
  refreshMeetingView();
}

// ---------- Meeting view ----------
// Same video tiles, shown two ways: small ones floating over your character on
// the map, or one big grid like a normal meeting app. Switching just moves the
// tiles to another box - the calls themselves are untouched, so nothing drops.
let meetingView = false;

function setMeetingView(on) {
  meetingView = on;
  const view = document.getElementById('meeting-view');
  view.classList.toggle('hidden', !on);
  // hide the people sidebar so the videos get the whole window, like Meet
  document.getElementById('app').classList.toggle('in-meeting', on);
  document.getElementById('toggle-meeting').classList.toggle('active', on);
  const target = document.getElementById(on ? 'meeting-grid' : 'video-layer');
  Object.values(peers).forEach((entry) => putTile(entry.tile, target));
  if (on) {
    keys = {}; // don't keep walking while the map is covered
    // the map is a scrolling box: if it was scrolled, the meeting (which sits
    // inside it) would be scrolled too and leave a strip of office showing
    const wrap = document.querySelector('.map-wrap');
    wrap.scrollTop = 0; wrap.scrollLeft = 0;
    showMyMeetingTile();
  } else {
    const mine = document.getElementById('my-meeting-tile');
    if (mine) mine.remove();
    document.getElementById('meeting-pip').innerHTML = '';
    returnMediaSettings();
    positionVideoTiles();
  }
  refreshMeetingView();
}

// My own camera. Like Google Meet: small in the bottom-right corner while
// other people are on screen, and big in the middle when I'm on my own.
function showMyMeetingTile() {
  const alone = Object.keys(peers).length === 0;
  const grid = document.getElementById(alone ? 'meeting-grid' : 'meeting-pip');
  let tile = document.getElementById('my-meeting-tile');
  if (!tile) {
    tile = document.createElement('div');
    tile.id = 'my-meeting-tile';
    tile.className = 'peer-video-tile';
    const video = document.createElement('video');
    video.autoplay = true; video.playsInline = true; video.muted = true; // never hear yourself
    const name = document.createElement('div');
    name.className = 'peer-name';
    const camOff = document.createElement('div');
    camOff.className = 'peer-cam-off hidden';
    camOff.textContent = '📷';
    tile.append(video, camOff, name);
  }
  if (tile.parentElement !== grid) { tile.style.left = ''; tile.style.top = ''; grid.prepend(tile); }
  const video = tile.querySelector('video');
  if (localStream && video.srcObject !== localStream) video.srcObject = localStream;
  tile.querySelector('.peer-name').textContent = myName + ' (you)' + (media.mic ? '' : ' 🔇');
  // camera off (or not allowed): show my character's face instead of a black box
  const camOff = tile.querySelector('.peer-cam-off');
  const camOn = !!currentTrack('video');
  camOff.classList.toggle('hidden', camOn);
  video.style.visibility = camOn ? '' : 'hidden';
  if (!camOn) showFaceInstead(camOff, myLook);
  if (!localStream) ensureLocalStream().then(() => { if (meetingView) showMyMeetingTile(); });
}

// Google Meet style: as more people join, the grid gets more columns and every
// tile shares the space equally - 2 people sit side by side, 4 make a square.
function meetingLayout(count) {
  const grid = document.getElementById('meeting-grid');
  const cols = count <= 1 ? 1 : count <= 2 ? 2 : count <= 4 ? 2 : count <= 9 ? 3 : 4;
  const rows = Math.ceil(count / cols);
  grid.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  grid.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
}

// called whenever someone joins or leaves the circle around you
function refreshMeetingView() {
  if (!meetingView) return;
  const n = Object.keys(peers).length;
  Object.keys(peers).forEach(refreshPeerTile); // names, 🔇 and faces stay right
  document.getElementById('meeting-count').textContent = n ? `${n + 1} people in this conversation` : 'Only you so far';
  document.getElementById('meeting-empty').classList.toggle('hidden', n > 0);
  showMyMeetingTile();
  // lay out whatever ended up in the grid: everyone else, or just me when alone
  meetingLayout(document.getElementById('meeting-grid').children.length || 1);
}

// The bar floating at the bottom of the meeting view. The mic and camera
// buttons do exactly what the ones in the sidebar do; the ⚙️ panel borrows the
// sidebar's settings box (device pickers, mic meter, volume) and gives it back
// when you leave, so there is only ever one copy of it.
function initMeetingBar() {
  document.getElementById('mt-mic').addEventListener('click', () => toggleMedia('audio'));
  document.getElementById('mt-cam').addEventListener('click', () => toggleMedia('video'));
  document.getElementById('mt-leave').addEventListener('click', () => setMeetingView(false));
  document.getElementById('mt-settings').addEventListener('click', () => {
    const panel = document.getElementById('mt-settings-panel');
    const settings = document.getElementById('media-settings');
    const opening = panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !opening);
    if (opening) {
      panel.appendChild(settings);
      settings.classList.remove('hidden');
      ensureLocalStream().then(fillDeviceLists); // so the lists show real names
    } else {
      returnMediaSettings();
    }
  });
}

// put the settings box back in the sidebar where it lives normally
function returnMediaSettings() {
  const settings = document.getElementById('media-settings');
  const panel = document.getElementById('mt-settings-panel');
  if (settings.parentElement === panel) {
    settings.classList.add('hidden');
    document.querySelector('.me-preview').appendChild(settings);
  }
  panel.classList.add('hidden');
}

function initMeetingView() {
  initMeetingBar();
  document.getElementById('toggle-meeting').addEventListener('click', () => setMeetingView(!meetingView));
  document.getElementById('meeting-close').addEventListener('click', () => setMeetingView(false));
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.repeat) return;
    if (e.key.toLowerCase() === 'g') setMeetingView(!meetingView);
    else if (e.key === 'Escape' && meetingView) setMeetingView(false);
  });
}

function positionVideoTiles() {
  if (meetingView) return; // the grid handles the layout instead
  Object.keys(peers).forEach((pid) => {
    const u = usersInRoom[pid];
    const entry = peers[pid];
    if (!u || !entry) return;
    // tiles live in screen space, so convert the peer's room position through the camera
    // (and through the zoom: world distance x zoom = screen distance)
    entry.tile.style.left = (u.x - camera.x) * zoom - 45 + 'px';
    entry.tile.style.top = (u.y + CHAR_FEET_OFFSET - CHAR_HEIGHT_UNITS * CHAR_PIXEL - 22 - camera.y) * zoom - 72 + 'px';
  });
}
