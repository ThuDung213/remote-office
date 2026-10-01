// ---------- Accounts & login ----------
// Passwords: never stored as-is. We store scrypt(password + random salt);
// at login we compute it again and compare.
// Sessions: after login the browser gets a random token in an HttpOnly cookie
// (JavaScript on the page can't read it). The database only keeps a SHA-256 of
// the token, so a leaked database doesn't let anyone log in.
const crypto = require('crypto');
const express = require('express');
const { q } = require('./db');

const COOKIE = 'sid';
const SESSION_DAYS = 30;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function checkPassword(password, stored) {
  const [, saltHex, hashHex] = String(stored).split('$');
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

// the account for a request/socket's cookie header, or null
function accountFromCookie(cookieHeader) {
  const token = parseCookies(cookieHeader)[COOKIE];
  if (!token) return null;
  return q.sessionAccount.get(sha256(token), Date.now()) || null;
}

function startSession(req, res, accountId) {
  const token = crypto.randomBytes(32).toString('hex');
  const maxAge = SESSION_DAYS * 24 * 60 * 60 * 1000;
  q.createSession.run(sha256(token), accountId, Date.now() + maxAge);
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure, // true behind HTTPS (needs app.set('trust proxy') on hosts)
    maxAge
  });
}

// What the browser is allowed to see about an account (no password hash!)
function publicProfile(a) {
  let look = null;
  try { look = a.look ? JSON.parse(a.look) : null; } catch (e) {}
  return { username: a.username, email: a.email || null, displayName: a.display_name, look };
}

// Very small brute-force protection: at most 10 failed logins per IP per 15 min.
const failures = new Map(); // ip -> { count, resetAt }
function tooManyFailures(ip) {
  const f = failures.get(ip);
  return f && f.resetAt > Date.now() && f.count >= 10;
}
function recordFailure(ip) {
  const f = failures.get(ip);
  if (!f || f.resetAt <= Date.now()) failures.set(ip, { count: 1, resetAt: Date.now() + 15 * 60 * 1000 });
  else f.count++;
}

// good enough for "looks like an email": something@something.something
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const cleanEmail = (email) => String(email || '').trim().toLowerCase();
const validEmail = (email) => email.length <= 254 && EMAIL_RE.test(email);

// Email accounts still get a short @username (used when inviting people to
// meetings). Made from the part before the @, plus digits if it's taken.
function usernameFromEmail(email) {
  let base = email.split('@')[0].toLowerCase().replace(/[^a-z0-9_.]/g, '').slice(0, 16);
  if (base.length < 3) base = (base + 'user').slice(0, 16);
  let name = base;
  while (q.accountByUsername.get(name)) name = base + Math.floor(1000 + Math.random() * 9000);
  return name;
}

// the login box takes an email, or the old-style username
const findAccount = (login) =>
  login.includes('@') ? q.accountByEmail.get(cleanEmail(login)) : q.accountByUsername.get(login);

function cleanDisplayName(name) {
  return String(name || '').replace(/\s+/g, ' ').trim().slice(0, 24);
}

function authRouter({ cleanLook }) {
  const router = express.Router();
  router.use(express.json({ limit: '10kb' }));

  router.post('/register', (req, res) => {
    const { password, displayName } = req.body || {};
    const email = cleanEmail(req.body && req.body.email);
    if (!validEmail(email)) {
      return res.status(400).json({ error: 'That email address does not look right.' });
    }
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
      return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    }
    if (q.accountByEmail.get(email)) {
      return res.status(409).json({ error: 'That email already has an account. Please log in.' });
    }
    const username = usernameFromEmail(email);
    const name = cleanDisplayName(displayName) || email.split('@')[0];
    const result = q.createAccount.run(username, email, hashPassword(password), name, Date.now());
    startSession(req, res, Number(result.lastInsertRowid));
    res.status(201).json(publicProfile(q.accountById.get(result.lastInsertRowid)));
  });

  router.post('/login', (req, res) => {
    const { password } = req.body || {};
    const login = String((req.body && (req.body.login || req.body.username)) || '').trim();
    if (tooManyFailures(req.ip)) {
      return res.status(429).json({ error: 'Too many failed attempts. Try again in 15 minutes.' });
    }
    const account = login && findAccount(login);
    if (!account || typeof password !== 'string' || !checkPassword(password, account.password_hash)) {
      recordFailure(req.ip);
      // same message either way, so nobody can probe which usernames exist
      return res.status(401).json({ error: 'Wrong email or password.' });
    }
    q.deleteExpiredSessions.run(Date.now());
    startSession(req, res, account.id);
    res.json(publicProfile(account));
  });

  router.post('/logout', (req, res) => {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) q.deleteSession.run(sha256(token));
    res.clearCookie(COOKIE);
    res.json({ ok: true });
  });

  router.get('/me', (req, res) => {
    const account = accountFromCookie(req.headers.cookie);
    if (!account) return res.status(401).json({ error: 'Not logged in' });
    res.json(publicProfile(account));
  });

  // save display name + character look (+ email, for old accounts made before emails)
  router.put('/me', (req, res) => {
    const account = accountFromCookie(req.headers.cookie);
    if (!account) return res.status(401).json({ error: 'Not logged in' });
    const email = cleanEmail(req.body && req.body.email);
    if (email && !account.email) {
      if (!validEmail(email)) return res.status(400).json({ error: 'That email address does not look right.' });
      if (q.accountByEmail.get(email)) return res.status(409).json({ error: 'That email belongs to another account.' });
      q.setEmail.run(email, account.id);
    }
    const name = cleanDisplayName(req.body && req.body.displayName) || account.display_name;
    const look = cleanLook(req.body && req.body.look);
    q.updateProfile.run(name, look ? JSON.stringify(look) : account.look, account.id);
    res.json(publicProfile(q.accountById.get(account.id)));
  });

  return router;
}

// for other routers: the logged-in account, or answer 401
function requireAccount(req, res, next) {
  const account = accountFromCookie(req.headers.cookie);
  if (!account) return res.status(401).json({ error: 'Not logged in' });
  req.account = account;
  next();
}

module.exports = { authRouter, accountFromCookie, publicProfile, requireAccount, hashPassword, checkPassword };
