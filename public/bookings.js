// ---------- Meeting room bookings (browser side) ----------
// The "📅 Book a room" window, the room status on the map, the invisible
// wall around booked rooms, and the password prompt at the door.
// The server (server/bookings.js) makes the real decisions; this file shows them.
//
// Loaded after app.js; uses its globals (myPos, socket, api, PRIVATE_AREAS, ...).

// roomId -> { booked, canEnter, bookingId, title, organizerName, endAt, hasPassword }
let roomStatus = {};

async function refreshRoomStatus() {
  try {
    const list = await api('GET', '/api/rooms/status');
    roomStatus = Object.fromEntries(list.map((r) => [r.roomId, r]));
  } catch (err) {
    console.warn('room status', err);
  }
}

const pad2 = (n) => String(n).padStart(2, '0');
const hhmm = (ms) => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const roomLabel = (roomId) => (PRIVATE_AREAS.find((a) => a.id === roomId) || {}).label || roomId;
function dayLabel(ms) {
  const d = new Date(ms);
  const today = new Date();
  const tomorrow = new Date(Date.now() + 86400000);
  if (ymd(d) === ymd(today)) return 'Today';
  if (ymd(d) === ymd(tomorrow)) return 'Tomorrow';
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`;
}

// ---- rooms I may not enter right now become walls ----
function lockedRoomObstacles() {
  return PRIVATE_AREAS.filter((area) => {
    const st = roomStatus[area.id];
    if (!st || st.canEnter) return false;
    // already inside (the server will walk me out): don't trap me
    const here = privateAreaAt(myPos.x, myPos.y);
    return !(here && here.id === area.id);
  }).map((a) => ({ x: a.x, y: a.y, w: a.w, h: a.h, lockedRoom: a.id }));
}

// Bumping into a locked room opens the door prompt (at most every 3 s).
let lastDoorPrompt = 0;
function checkLockedDoor(nextX, nextY) {
  const wall = lockedRoomObstacles().find((o) => blocked(nextX, nextY, [o]));
  if (!wall || performance.now() - lastDoorPrompt < 3000 || doorPromptOpen()) return;
  lastDoorPrompt = performance.now();
  openDoorPrompt(wall.lockedRoom);
}

function dialogOpen() {
  return doorPromptOpen() || !document.getElementById('booking-modal').classList.contains('hidden');
}

// ---- map labels ----
// extra text after a meeting room's name, and the outline colour
function roomBadge(roomId) {
  const st = roomStatus[roomId];
  if (!st) return { text: '…', color: 'rgba(107,116,136,0.95)', outline: null };
  if (!st.booked) return { text: 'Not booked · locked', color: 'rgba(107,116,136,0.95)', outline: 'rgba(107,116,136,0.8)' };
  const when = st.startAt > Date.now() ? `starts ${hhmm(st.startAt)}` : `until ${hhmm(st.endAt)}`;
  return {
    text: `${st.canEnter ? '🟢' : '⛔'} ${st.title} · ${when}`,
    color: st.canEnter ? 'rgba(39,174,96,0.95)' : 'rgba(192,57,43,0.95)',
    outline: st.canEnter ? 'rgba(39,174,96,0.9)' : 'rgba(192,57,43,0.9)'
  };
}

// ---- door prompt ----
function doorPromptOpen() {
  return !document.getElementById('door-modal').classList.contains('hidden');
}

function openDoorPrompt(roomId) {
  const st = roomStatus[roomId];
  if (!st) return;
  keys = {};
  const modal = document.getElementById('door-modal');
  const bookBtn = document.getElementById('door-book');
  bookBtn.dataset.roomId = roomId;
  bookBtn.classList.toggle('hidden', st.booked);
  if (!st.booked) {
    // locked because nobody booked it
    document.getElementById('door-title').textContent = `🔒 ${roomLabel(roomId)} is not booked`;
    document.getElementById('door-info').textContent = 'Meeting rooms only open during a booking.';
    document.getElementById('door-note').textContent = 'Book it starting now to go straight in.';
    document.getElementById('door-form').classList.add('hidden');
    modal.classList.remove('hidden');
    return;
  }
  document.getElementById('door-title').textContent = `⛔ ${roomLabel(roomId)} has a meeting in progress`;
  document.getElementById('door-info').textContent =
    `“${st.title}”, booked by ${st.organizerName}, ${hhmm(st.startAt)}–${hhmm(st.endAt)}.`;
  const form = document.getElementById('door-form');
  const note = document.getElementById('door-note');
  form.classList.toggle('hidden', !st.hasPassword);
  note.textContent = st.hasPassword
    ? 'Type the password the organizer gave you, or ask them to add you to the member list.'
    : 'This room is for invited members only. Ask the organizer to add you.';
  document.getElementById('door-error').textContent = '';
  document.getElementById('door-password').value = '';
  form.dataset.bookingId = st.bookingId;
  modal.classList.remove('hidden');
  if (st.hasPassword) setTimeout(() => document.getElementById('door-password').focus(), 0);
}

function closeDoorPrompt() {
  document.getElementById('door-modal').classList.add('hidden');
  lastDoorPrompt = performance.now();
}

// ---- booking window ----
let accountsCache = [];

async function openBookingWindow(tab = 'new', roomId = null, startNow = false) {
  keys = {};
  document.getElementById('booking-modal').classList.remove('hidden');
  showBookingTab(tab);
  if (roomId) document.getElementById('bk-room').value = roomId;
  const date = document.getElementById('bk-date');
  if (!date.value || startNow) {
    // next half hour (or right now), one hour long
    const start = startNow ? new Date(Math.floor(Date.now() / 60000) * 60000) : new Date(Math.ceil(Date.now() / 1800000) * 1800000);
    date.value = ymd(start);
    document.getElementById('bk-start').value = `${pad2(start.getHours())}:${pad2(start.getMinutes())}`;
    const end = new Date(start.getTime() + 3600000);
    document.getElementById('bk-end').value = `${pad2(end.getHours())}:${pad2(end.getMinutes())}`;
  }
  try {
    accountsCache = await api('GET', '/api/accounts');
  } catch (err) {
    accountsCache = [];
  }
  renderMemberList();
  renderDaySchedule();
  renderMyBookings();
}

function closeBookingWindow() {
  document.getElementById('booking-modal').classList.add('hidden');
}

function showBookingTab(tab) {
  document.querySelectorAll('.bk-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
  document.getElementById('bk-new').classList.toggle('hidden', tab !== 'new');
  document.getElementById('bk-list').classList.toggle('hidden', tab !== 'list');
  if (tab === 'list') renderMyBookings();
}

function renderMemberList() {
  const box = document.getElementById('bk-members');
  const filter = document.getElementById('bk-member-search').value.trim().toLowerCase();
  const checked = new Set([...box.querySelectorAll('input:checked')].map((i) => i.value));
  box.innerHTML = '';
  const others = accountsCache.filter((a) => !myProfile || a.username !== myProfile.username);
  if (!others.length) {
    box.textContent = 'There are no other accounts to invite yet.';
    return;
  }
  others
    .filter((a) => !filter || a.displayName.toLowerCase().includes(filter) || a.username.toLowerCase().includes(filter) || checked.has(a.username))
    .forEach((a) => {
      const label = document.createElement('label');
      label.className = 'bk-member';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = a.username;
      input.checked = checked.has(a.username);
      const name = document.createElement('span');
      name.textContent = `${a.displayName} `;
      const user = document.createElement('small');
      user.textContent = `@${a.username}`;
      label.append(input, name, user);
      box.appendChild(label);
    });
}

// the chosen room's bookings on the chosen day, so free slots are easy to see
async function renderDaySchedule() {
  const box = document.getElementById('bk-day');
  const roomId = document.getElementById('bk-room').value;
  const date = document.getElementById('bk-date').value;
  if (!date) return;
  const dayStart = new Date(`${date}T00:00`).getTime();
  box.textContent = 'Loading…';
  try {
    const list = (await api('GET', `/api/bookings?from=${dayStart}&to=${dayStart + 86400000}`)).filter((b) => b.roomId === roomId);
    box.innerHTML = '';
    if (!list.length) {
      box.textContent = `${roomLabel(roomId)} is free all day.`;
      return;
    }
    list.forEach((b) => {
      const row = document.createElement('div');
      row.className = 'bk-slot';
      row.textContent = `${hhmm(b.start)}–${hhmm(b.end)} · ${b.title} (${b.organizerName})`;
      box.appendChild(row);
    });
  } catch (err) {
    box.textContent = err.message;
  }
}

async function submitBooking(e) {
  e.preventDefault();
  const error = document.getElementById('bk-error');
  const btn = document.getElementById('bk-submit');
  error.textContent = '';
  const date = document.getElementById('bk-date').value;
  const start = new Date(`${date}T${document.getElementById('bk-start').value}`).getTime();
  const end = new Date(`${date}T${document.getElementById('bk-end').value}`).getTime();
  if (!(end > start)) {
    error.textContent = 'The end time must be after the start time.';
    return;
  }
  btn.disabled = true;
  try {
    await api('POST', '/api/bookings', {
      roomId: document.getElementById('bk-room').value,
      title: document.getElementById('bk-title').value,
      start,
      end,
      password: document.getElementById('bk-password').value,
      members: [...document.querySelectorAll('#bk-members input:checked')].map((i) => i.value)
    });
    document.getElementById('bk-title').value = '';
    document.getElementById('bk-password').value = '';
    document.querySelectorAll('#bk-members input:checked').forEach((i) => { i.checked = false; });
    await refreshRoomStatus();
    showBookingTab('list');
  } catch (err) {
    error.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}

async function renderMyBookings() {
  const box = document.getElementById('bk-upcoming');
  box.textContent = 'Loading…';
  try {
    const list = await api('GET', `/api/bookings?from=${Date.now()}`);
    box.innerHTML = '';
    if (!list.length) {
      box.textContent = 'No meetings booked in the next 7 days.';
      return;
    }
    list.forEach((b) => {
      const row = document.createElement('div');
      row.className = 'bk-row' + (b.mine ? ' mine' : '');
      const info = document.createElement('div');
      const title = document.createElement('b');
      title.textContent = b.title;
      const when = document.createElement('div');
      when.className = 'bk-when';
      const now = Date.now();
      const live = b.start <= now && b.end > now ? ' · 🔴 happening now' : '';
      when.textContent = `${roomLabel(b.roomId)} · ${dayLabel(b.start)} ${hhmm(b.start)}–${hhmm(b.end)}${live}`;
      const who = document.createElement('div');
      who.className = 'bk-when';
      const access = [b.hasPassword ? '🔑 password set' : null, b.members && b.members.length ? `👥 ${b.members.join(', ')}` : null]
        .filter(Boolean).join(' · ');
      who.textContent = b.mine
        ? `Booked by you${access ? ' · ' + access : ''}`
        : `Booked by ${b.organizerName}${b.invited ? ' · ✅ you are invited' : b.unlocked ? ' · 🔓 you unlocked it' : ''}`;
      info.append(title, when, who);
      row.appendChild(info);
      if (b.mine) {
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = 'Cancel';
        cancel.addEventListener('click', async () => {
          if (!confirm(`Cancel the booking “${b.title}”?`)) return;
          try {
            await api('DELETE', `/api/bookings/${b.id}`);
            await refreshRoomStatus();
            renderMyBookings();
          } catch (err) {
            alert(err.message);
          }
        });
        row.appendChild(cancel);
      }
      box.appendChild(row);
    });
  } catch (err) {
    box.textContent = err.message;
  }
}

function toast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.add('hidden'), 5000);
}

function initBookings() {
  const roomSelect = document.getElementById('bk-room');
  PRIVATE_AREAS.forEach((a) => {
    const opt = document.createElement('option');
    opt.value = a.id;
    opt.textContent = a.label;
    roomSelect.appendChild(opt);
  });
  document.getElementById('open-bookings').addEventListener('click', () => openBookingWindow('new'));
  document.getElementById('booking-close').addEventListener('click', closeBookingWindow);
  document.querySelectorAll('.bk-tab').forEach((t) => t.addEventListener('click', () => showBookingTab(t.dataset.tab)));
  document.getElementById('bk-new').addEventListener('submit', submitBooking);
  document.getElementById('bk-member-search').addEventListener('input', renderMemberList);
  roomSelect.addEventListener('change', renderDaySchedule);
  document.getElementById('bk-date').addEventListener('change', renderDaySchedule);

  document.getElementById('door-close').addEventListener('click', closeDoorPrompt);
  document.getElementById('door-book').addEventListener('click', (e) => {
    const roomId = e.currentTarget.dataset.roomId;
    closeDoorPrompt();
    openBookingWindow('new', roomId, true);
  });
  document.getElementById('door-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    try {
      await api('POST', `/api/bookings/${form.dataset.bookingId}/unlock`, {
        password: document.getElementById('door-password').value
      });
      await refreshRoomStatus();
      closeDoorPrompt();
      toast('🔓 Password accepted — you can go in now.');
    } catch (err) {
      document.getElementById('door-error').textContent = err.message;
    }
  });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (doorPromptOpen()) closeDoorPrompt();
    else closeBookingWindow();
  });

  socket.on('bookings-changed', () => {
    refreshRoomStatus();
    if (!document.getElementById('booking-modal').classList.contains('hidden')) {
      renderMyBookings();
      renderDaySchedule();
    }
  });
  // tried to step in without permission: the server put me back
  socket.on('room-locked', ({ roomId, x, y }) => {
    myPos = { x, y };
    if (!doorPromptOpen()) openDoorPrompt(roomId);
  });
  // a booking started while I was inside
  socket.on('room-evicted', ({ roomId, x, y }) => {
    mySeat = null;
    myPos = { x, y };
    refreshRoomStatus();
    toast(`A booked meeting just started in ${roomLabel(roomId)}, so you were moved outside.`);
  });

  socket.on('connect', refreshRoomStatus); // e.g. after the server restarted
  refreshRoomStatus();
  setInterval(refreshRoomStatus, 30 * 1000);
}
