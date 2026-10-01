const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { q } = require('./db');
const { authRouter, accountFromCookie, publicProfile } = require('./auth');
const { canTalk, privateAreaAt } = require('../public/private-areas.js'); // shared with the browser
const { bookingsRouter, loadActive, canEnterRoom } = require('./bookings');

const app = express();
// Hosts like Render/Railway/Fly put an HTTPS proxy in front of the app; this
// lets Express see the real protocol (for Secure cookies) and visitor IP.
app.set('trust proxy', 1);
const server = http.createServer(app);
// Same-origin only: the page and the socket come from this server.
const io = new Server(server);

app.use(express.static(path.join(__dirname, '..', 'public')));

// Live state of who is online right now (the database keeps what must survive
// a restart: accounts, looks, last position).
// users: { socketId: { id, accountId, name, color, look, room, x, y, status, seat } }
const users = {};

const PROXIMITY_RADIUS = 140; // px, avatars closer than this auto-connect video
const POKE_RADIUS = 200; // a bit wider than the video circle: arm's length
const STATUSES = ['online', 'in-meeting', 'focus', 'away'];

function usersInRoom(room) {
  return Object.values(users).filter((u) => u.room === room);
}

function broadcastRoom(room) {
  // everything except the private account id
  const list = usersInRoom(room).map(({ accountId, ...pub }) => pub);
  io.to(room).emit('room-state', list);
}

// Only keep simple, expected values from the client's character look.
function cleanLook(look) {
  if (!look || typeof look !== 'object') return null;
  const color = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined);
  const styles = ['short', 'long', 'bun', 'curly', 'spiky', 'cap', 'bald'];
  return {
    skin: color(look.skin),
    hairColor: color(look.hairColor),
    shirt: color(look.shirt),
    pants: color(look.pants),
    hairStyle: styles.includes(look.hairStyle) ? look.hairStyle : undefined,
    glasses: !!look.glasses
  };
}

app.use('/api', authRouter({ cleanLook }));
app.use('/api', bookingsRouter({ onChange: bookingsChanged }));

// A booking was made/cancelled/unlocked, or one started/ended: everyone
// re-reads the room status, and anyone now inside a room they may not be in
// is walked out to the door.
function bookingsChanged() {
  io.emit('bookings-changed');
  enforceBookings();
}

function enforceBookings() {
  Object.values(users).forEach((u) => {
    const area = privateAreaAt(u.x, u.y);
    if (!area || canEnterRoom(area.id, u.accountId)) return;
    u.x = area.x + area.w / 2;
    u.y = area.y + area.h + 40; // just below the room, on the walkway
    u.seat = null;
    io.to(u.id).emit('room-evicted', { roomId: area.id, x: u.x, y: u.y });
    broadcastRoom(u.room);
  });
}

// every 10 s: did a booking just start or end?
// Nobody online = nothing to check. This matters when the database lives in
// the cloud (Turso): an empty office then asks it nothing at all.
loadActive();
setInterval(() => {
  if (!Object.keys(users).length) return;
  if (loadActive()) io.emit('bookings-changed');
  enforceBookings();
}, 10 * 1000);

// Save where someone is and their status, so next login starts there.
// "Focus" set automatically by sitting at a desk isn't kept.
function savePresence(u) {
  const status = u.status === 'focus' && u.seat ? 'online' : u.status;
  q.updatePresence.run(u.x, u.y, status, u.accountId);
}

// Only logged-in browsers may connect: the session cookie comes along with
// the socket's first request.
io.use((socket, next) => {
  const account = accountFromCookie(socket.handshake.headers.cookie);
  if (!account) return next(new Error('unauthorized'));
  socket.data.accountId = account.id;
  next();
});

io.on('connection', (socket) => {
  socket.on('join', () => {
    const account = q.accountById.get(socket.data.accountId);
    if (!account) return socket.disconnect(true);

    // the same account open in another tab/device: close the older one
    Object.values(users)
      .filter((u) => u.accountId === account.id && u.id !== socket.id)
      .forEach((u) => {
        const old = io.sockets.sockets.get(u.id);
        if (old) {
          old.emit('replaced');
          old.disconnect(true);
        }
      });

    const profile = publicProfile(account);
    const room = 'main';
    const hasSpot = account.last_x !== null && account.last_y !== null;
    users[socket.id] = {
      id: socket.id,
      accountId: account.id,
      name: profile.displayName,
      color: (profile.look && profile.look.shirt) || '#4f8cff',
      look: cleanLook(profile.look), // character appearance, see public/characters.js
      room,
      x: hasSpot ? account.last_x : 100 + Math.floor(Math.random() * 40),
      y: hasSpot ? account.last_y : 100 + Math.floor(Math.random() * 40),
      status: STATUSES.includes(account.status) ? account.status : 'online',
      seat: null, // id of the desk chair they sit on, e.g. 'main:0', or null
      mic: true, // are their microphone / camera switched on (shown to others)
      cam: true,
      item: null // food/drink they're holding or waiting for: { id, station, stage }
    };
    const u = users[socket.id];
    socket.join(room);
    socket.emit('joined', { id: socket.id, room, x: u.x, y: u.y, status: u.status });
    broadcastRoom(room);
    loadActive(); // bookings may have changed while the office was empty
    enforceBookings(); // saved spot might be inside a room that's booked now
  });

  // name or character changed on the profile screen: reload it from the database
  socket.on('refresh-profile', () => {
    const u = users[socket.id];
    const account = u && q.accountById.get(u.accountId);
    if (!account) return;
    const profile = publicProfile(account);
    u.name = profile.displayName;
    u.look = cleanLook(profile.look);
    u.color = (profile.look && profile.look.shirt) || u.color;
    broadcastRoom(u.room);
  });

  socket.on('move', (pos) => {
    const u = users[socket.id];
    if (!u || !pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return;
    // stepping into a booked room without permission: refuse the step
    const area = privateAreaAt(pos.x, pos.y);
    if (area && !canEnterRoom(area.id, u.accountId) && privateAreaAt(u.x, u.y) !== area) {
      socket.emit('room-locked', { roomId: area.id, x: u.x, y: u.y });
      return;
    }
    u.x = pos.x;
    u.y = pos.y;
    broadcastRoom(u.room);
    checkProximity(u);
  });

  socket.on('set-status', (status) => {
    const u = users[socket.id];
    if (!u || !STATUSES.includes(status)) return;
    u.status = status;
    broadcastRoom(u.room);
  });

  // microphone / camera switched on or off
  socket.on('set-media', (media) => {
    const u = users[socket.id];
    if (!u || !media) return;
    u.mic = !!media.mic;
    u.cam = !!media.cam;
    broadcastRoom(u.room);
  });

  // ordering / holding food or a drink (menu lives in public/pantry.js)
  socket.on('set-item', (item) => {
    const u = users[socket.id];
    if (!u) return;
    const word = /^[a-z-]{1,24}$/;
    u.item = item && word.test(item.id) && word.test(item.station) && ['making', 'ready'].includes(item.stage)
      ? { id: item.id, station: item.station, stage: item.stage }
      : null;
    broadcastRoom(u.room);
  });

  // sitting down at / standing up from a desk; everyone sees it
  socket.on('set-seat', (seat) => {
    const u = users[socket.id];
    if (!u) return;
    u.seat = typeof seat === 'string' ? seat.slice(0, 40) : null;
    broadcastRoom(u.room);
  });

  // "poke": a little wave to get someone's attention. Everyone in the room
  // sees the wave above that person, and the person poked also gets a ping.
  // At most one poke per 3 seconds per person, so nobody can spam.
  socket.on('poke', ({ to } = {}) => {
    const from = users[socket.id];
    const target = users[to];
    if (!from || !target || to === socket.id || from.room !== target.room) return;
    // must be close enough to reach them - same rule as the video circle, so
    // you can't poke someone across the office or through a meeting room wall
    if (!canTalk(from, target, POKE_RADIUS)) return;
    const now = Date.now();
    if (now - (from.lastPoke || 0) < 3000) return;
    from.lastPoke = now;
    io.to(from.room).emit('poked', { from: socket.id, fromName: from.name, to });
  });

  // emotes: a little action everyone in the room sees (public/emotes.js)
  socket.on('emote', ({ id } = {}) => {
    const u = users[socket.id];
    if (!u || typeof id !== 'string' || !/^[a-z]{1,12}$/.test(id)) return;
    const now = Date.now();
    if (now - (u.lastEmote || 0) < 1000) return;
    u.lastEmote = now;
    io.to(u.room).emit('emote', { from: socket.id, id });
  });

  // WebRTC signaling relay (mesh P2P), only between people who are online
  socket.on('rtc-signal', ({ to, signal } = {}) => {
    if (!users[socket.id] || !users[to]) return;
    io.to(to).emit('rtc-signal', { from: socket.id, signal });
  });

  socket.on('disconnect', () => {
    const u = users[socket.id];
    if (!u) return;
    savePresence(u);
    const room = u.room;
    delete users[socket.id];
    broadcastRoom(room);
    io.to(room).emit('peer-left', socket.id);
  });

  function checkProximity(u) {
    const room = usersInRoom(u.room);
    room.forEach((other) => {
      if (other.id === u.id) return;
      // close enough, or together in the same private meeting room
      if (canTalk(u, other, PROXIMITY_RADIUS)) {
        // tell both sides they should be connected (client dedupes)
        io.to(u.id).emit('peer-near', other.id);
        io.to(other.id).emit('peer-near', u.id);
      } else {
        io.to(u.id).emit('peer-far', other.id);
        io.to(other.id).emit('peer-far', u.id);
      }
    });
  }
});

// Also save everyone's position every 30 s, so a crash or restart loses little.
setInterval(() => Object.values(users).forEach(savePresence), 60 * 1000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Virtual office server running on http://localhost:${PORT}`);
});
