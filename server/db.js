// ---------- Database ----------
// SQLite, in one of two places:
//  - no settings: one file on this machine (data/office.db). Good for running
//    at home, and for hosts that give the app a disk of its own.
//  - TURSO_DATABASE_URL + TURSO_AUTH_TOKEN: Turso, a SQLite database in the
//    cloud. Needed on hosts without a disk (e.g. Render's free plan), where a
//    local file would be wiped on every restart.
// The commands below are the same either way.
const fs = require('fs');
const path = require('path');
const Database = require('libsql');

// Settings kept in a .env file next to package.json (never committed to git).
// Missing file = no settings = the local file database below.
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch (e) {}

const TURSO_URL = process.env.TURSO_DATABASE_URL || '';
let db;
if (TURSO_URL) {
  db = new Database(TURSO_URL, { authToken: process.env.TURSO_AUTH_TOKEN });
  try {
    db.prepare('SELECT 1').get(); // fail now, with a clear message, not later
  } catch (err) {
    console.error('Không nối được tới Turso. Kiểm tra lại TURSO_DATABASE_URL và TURSO_AUTH_TOKEN trong file .env.');
    throw err;
  }
  console.log('Database: Turso (cloud)');
} else {
  const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new Database(path.join(DATA_DIR, 'office.db'));
  db.exec('PRAGMA journal_mode = WAL'); // safer and faster for a small web app
  db.exec('PRAGMA foreign_keys = ON');  // deleting a booking also deletes its member rows
  console.log('Database: local file in ' + DATA_DIR);
}

// Tables are created on first start. `IF NOT EXISTS` makes this safe to run
// every time the server starts.
db.exec(`
  CREATE TABLE IF NOT EXISTS accounts (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    display_name  TEXT NOT NULL,
    look          TEXT,              -- character look as JSON
    last_x        REAL,              -- where they were when they left
    last_y        REAL,
    status        TEXT NOT NULL DEFAULT 'online',
    created_at    INTEGER NOT NULL
  );
  -- meeting room bookings
  CREATE TABLE IF NOT EXISTS bookings (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id       TEXT NOT NULL,     -- 'meeting-a', see public/private-areas.js
    title         TEXT NOT NULL,
    organizer_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    start_at      INTEGER NOT NULL,  -- milliseconds since 1970 (Date.now())
    end_at        INTEGER NOT NULL,
    password_hash TEXT,              -- null = no password, members only
    created_at    INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS bookings_room_time ON bookings (room_id, start_at, end_at);
  -- who may enter a booked room: invited, or unlocked it with the password
  CREATE TABLE IF NOT EXISTS booking_members (
    booking_id  INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    via         TEXT NOT NULL,       -- 'invite' | 'password'
    PRIMARY KEY (booking_id, account_id)
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash  TEXT PRIMARY KEY,    -- we store a hash, never the token itself
    account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at  INTEGER NOT NULL
  );
`);

// Added later: log in with email. Old databases get the column on start.
// (SQLite can't add a UNIQUE column directly, so a unique index does that job.)
if (!db.prepare('PRAGMA table_info(accounts)').all().some((c) => c.name === 'email')) {
  db.exec('ALTER TABLE accounts ADD COLUMN email TEXT COLLATE NOCASE');
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS accounts_email ON accounts (email)');

const q = {
  createAccount: db.prepare(
    'INSERT INTO accounts (username, email, password_hash, display_name, created_at) VALUES (?, ?, ?, ?, ?)'
  ),
  accountByUsername: db.prepare('SELECT * FROM accounts WHERE username = ?'),
  accountByEmail: db.prepare('SELECT * FROM accounts WHERE email = ?'),
  setEmail: db.prepare('UPDATE accounts SET email = ? WHERE id = ?'),
  accountById: db.prepare('SELECT * FROM accounts WHERE id = ?'),
  updateProfile: db.prepare('UPDATE accounts SET display_name = ?, look = ? WHERE id = ?'),
  updatePresence: db.prepare('UPDATE accounts SET last_x = ?, last_y = ?, status = ? WHERE id = ?'),
  createSession: db.prepare('INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)'),
  sessionAccount: db.prepare(
    'SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ? AND s.expires_at > ?'
  ),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  deleteExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),

  listAccounts: db.prepare('SELECT id, username, display_name FROM accounts ORDER BY display_name COLLATE NOCASE'),
  // bookings that overlap [start, end) in a room: a.start < end AND a.end > start
  overlappingBookings: db.prepare('SELECT id FROM bookings WHERE room_id = ? AND start_at < ? AND end_at > ?'),
  bookingsBetween: db.prepare(`
    SELECT b.*, a.display_name AS organizer_name, a.username AS organizer_username
    FROM bookings b JOIN accounts a ON a.id = b.organizer_id
    WHERE b.end_at > ? AND b.start_at < ? ORDER BY b.start_at`),
  bookingById: db.prepare('SELECT * FROM bookings WHERE id = ?'),
  createBooking: db.prepare(
    'INSERT INTO bookings (room_id, title, organizer_id, start_at, end_at, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ),
  deleteBooking: db.prepare('DELETE FROM bookings WHERE id = ?'),
  // done by hand too: on Turso we can't count on foreign keys cleaning up
  deleteBookingMembers: db.prepare('DELETE FROM booking_members WHERE booking_id = ?'),
  addBookingMember: db.prepare('INSERT OR IGNORE INTO booking_members (booking_id, account_id, via) VALUES (?, ?, ?)'),
  bookingMembers: db.prepare(`
    SELECT m.account_id, m.via, a.display_name, a.username
    FROM booking_members m JOIN accounts a ON a.id = m.account_id WHERE m.booking_id = ?`)
};

module.exports = { db, q };
