// ---------- Meeting room bookings ----------
// Meeting rooms are LOCKED unless booked. While a booking is running (and
// from EARLY_MINUTES before it starts, to get ready), only these people may be
// inside the room:
//  - the organizer
//  - members they invited
//  - anyone who typed the booking's password (they're then added as a member)
// When the booking ends, the room locks again and everyone is walked out.
//
// The server is the judge: index.js asks canEnterRoom() on every move, so a
// modified browser still can't walk in.
const express = require('express');
const { q } = require('./db');
const { requireAccount, hashPassword, checkPassword } = require('./auth');
const { PRIVATE_AREAS } = require('../public/private-areas.js');

const ROOM_IDS = PRIVATE_AREAS.map((a) => a.id);
const MIN_MINUTES = 15;
const MAX_HOURS = 8;
const MAX_DAYS_AHEAD = 30;
const EARLY_MINUTES = 5; // members may go in this long before the start

// ---- what's happening right now (kept in memory, checked on every move) ----
// roomId -> list of bookings that are running now or start within EARLY_MINUTES
// (usually one; two when one meeting ends right as the next one begins)
// each: { id, title, organizerId, organizerName, startAt, endAt, hasPassword, memberIds: Set }
let active = new Map();

function loadActive(now = Date.now()) {
  const next = new Map();
  q.bookingsBetween.all(now, now + EARLY_MINUTES * 60 * 1000).forEach((b) => {
    const memberIds = new Set(q.bookingMembers.all(b.id).map((m) => m.account_id));
    if (!next.has(b.room_id)) next.set(b.room_id, []);
    next.get(b.room_id).push({
      id: b.id,
      title: b.title,
      organizerId: b.organizer_id,
      organizerName: b.organizer_name,
      startAt: b.start_at,
      endAt: b.end_at,
      hasPassword: !!b.password_hash,
      memberIds
    });
  });
  const changed = signature(next) !== signature(active);
  active = next;
  return changed;
}
// short text describing the active bookings + members, to notice changes
const signature = (map) =>
  [...map.entries()]
    .map(([room, list]) => `${room}:${list.map((b) => `${b.id}(${[...b.memberIds].sort().join(',')})`).join(';')}`)
    .sort().join('|');

const allowedIn = (b, accountId) => b.organizerId === accountId || b.memberIds.has(accountId);

// no booking = locked for everyone
function canEnterRoom(roomId, accountId) {
  return (active.get(roomId) || []).some((b) => allowedIn(b, accountId));
}

// what one person needs to know about each room right now
function roomStatusFor(accountId) {
  const now = Date.now();
  return ROOM_IDS.map((roomId) => {
    const list = active.get(roomId) || [];
    if (!list.length) return { roomId, booked: false, canEnter: false };
    // show the meeting that's running; if none yet, the one about to start
    const b = list.find((x) => x.startAt <= now) || list[0];
    return {
      roomId,
      booked: true,
      canEnter: canEnterRoom(roomId, accountId),
      bookingId: b.id,
      title: b.title,
      organizerName: b.organizerName,
      startAt: b.startAt,
      endAt: b.endAt,
      hasPassword: b.hasPassword
    };
  });
}

// ---- password guessing protection: 5 wrong tries per account per 10 minutes ----
const wrongTries = new Map();
function tooManyTries(accountId) {
  const t = wrongTries.get(accountId);
  return t && t.resetAt > Date.now() && t.count >= 5;
}
function recordWrongTry(accountId) {
  const t = wrongTries.get(accountId);
  if (!t || t.resetAt <= Date.now()) wrongTries.set(accountId, { count: 1, resetAt: Date.now() + 10 * 60 * 1000 });
  else t.count++;
}

// onChange: called after anything changed, so index.js can tell everyone
function bookingsRouter({ onChange }) {
  const router = express.Router();
  router.use(express.json({ limit: '20kb' }));
  router.use(requireAccount);

  const changed = () => { loadActive(); onChange(); };

  // everyone who can be invited
  router.get('/accounts', (req, res) => {
    res.json(q.listAccounts.all().map((a) => ({ username: a.username, displayName: a.display_name })));
  });

  // bookings in a time window (default: from now for 7 days)
  router.get('/bookings', (req, res) => {
    const from = Number(req.query.from) || Date.now() - 12 * 3600 * 1000;
    const to = Math.min(Number(req.query.to) || Date.now() + 7 * 24 * 3600 * 1000, from + 62 * 24 * 3600 * 1000);
    const me = req.account.id;
    const list = q.bookingsBetween.all(from, to).map((b) => {
      const members = q.bookingMembers.all(b.id);
      const mine = b.organizer_id === me;
      return {
        id: b.id,
        roomId: b.room_id,
        title: b.title,
        start: b.start_at,
        end: b.end_at,
        organizerName: b.organizer_name,
        mine,
        hasPassword: !!b.password_hash,
        invited: members.some((m) => m.account_id === me && m.via === 'invite'),
        unlocked: members.some((m) => m.account_id === me && m.via === 'password'),
        // only the organizer sees who is on the list
        members: mine ? members.filter((m) => m.via === 'invite').map((m) => m.display_name) : undefined
      };
    });
    res.json(list);
  });

  // right now: which rooms are booked, and may I go in?
  router.get('/rooms/status', (req, res) => {
    res.json(roomStatusFor(req.account.id));
  });

  router.post('/bookings', (req, res) => {
    const body = req.body || {};
    const now = Date.now();
    const roomId = String(body.roomId || '');
    const title = String(body.title || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const start = Number(body.start);
    const end = Number(body.end);
    const password = typeof body.password === 'string' ? body.password : '';
    const usernames = Array.isArray(body.members) ? body.members.slice(0, 50).map(String) : [];

    if (!ROOM_IDS.includes(roomId)) return res.status(400).json({ error: 'That meeting room does not exist.' });
    if (!title) return res.status(400).json({ error: 'Please give the meeting a title.' });
    if (!Number.isFinite(start) || !Number.isFinite(end)) return res.status(400).json({ error: 'That time is not valid.' });
    if (start < now - 5 * 60 * 1000) return res.status(400).json({ error: 'You cannot book a time in the past.' });
    if (end - start < MIN_MINUTES * 60 * 1000) return res.status(400).json({ error: `A meeting must be at least ${MIN_MINUTES} minutes long.` });
    if (end - start > MAX_HOURS * 3600 * 1000) return res.status(400).json({ error: `A booking can be at most ${MAX_HOURS} hours long.` });
    if (start > now + MAX_DAYS_AHEAD * 24 * 3600 * 1000) return res.status(400).json({ error: `You can only book up to ${MAX_DAYS_AHEAD} days ahead.` });
    if (password && (password.length < 4 || password.length > 64)) return res.status(400).json({ error: 'Room password must be 4–64 characters.' });
    if (!password && usernames.length === 0) {
      return res.status(400).json({ error: 'Set a password or invite at least 1 member (or both).' });
    }
    if (q.overlappingBookings.get(roomId, end, start)) {
      return res.status(409).json({ error: 'That room is already booked for this time.' });
    }

    const result = q.createBooking.run(roomId, title, req.account.id, start, end, password ? hashPassword(password) : null, now);
    const bookingId = Number(result.lastInsertRowid);
    usernames.forEach((username) => {
      const acc = q.accountByUsername.get(username);
      if (acc && acc.id !== req.account.id) q.addBookingMember.run(bookingId, acc.id, 'invite');
    });
    changed();
    res.status(201).json({ id: bookingId });
  });

  router.delete('/bookings/:id', (req, res) => {
    const b = q.bookingById.get(Number(req.params.id));
    if (!b) return res.status(404).json({ error: 'Booking not found.' });
    if (b.organizer_id !== req.account.id) return res.status(403).json({ error: 'Only the organizer can cancel this booking.' });
    q.deleteBookingMembers.run(b.id);
    q.deleteBooking.run(b.id);
    changed();
    res.json({ ok: true });
  });

  // type the password of a running (or upcoming) booking to be let in
  router.post('/bookings/:id/unlock', (req, res) => {
    const b = q.bookingById.get(Number(req.params.id));
    if (!b || b.end_at <= Date.now()) return res.status(404).json({ error: 'This meeting has already ended.' });
    if (!b.password_hash) return res.status(400).json({ error: 'This room has no password — only invited members can enter.' });
    if (tooManyTries(req.account.id)) return res.status(429).json({ error: 'Too many wrong tries. Try again in 10 minutes.' });
    const password = req.body && typeof req.body.password === 'string' ? req.body.password : '';
    if (!checkPassword(password, b.password_hash)) {
      recordWrongTry(req.account.id);
      return res.status(403).json({ error: 'Wrong room password.' });
    }
    q.addBookingMember.run(b.id, req.account.id, 'password');
    changed();
    res.json({ ok: true });
  });

  return router;
}

module.exports = { bookingsRouter, loadActive, canEnterRoom, roomStatusFor, ROOM_IDS };
