-- One row per game. The 5-digit code is the primary key.
CREATE TABLE IF NOT EXISTS rooms (
  code TEXT PRIMARY KEY,
  exp INTEGER NOT NULL,          -- 1 when the Counterfeiters expansion is on
  source TEXT NOT NULL,          -- which card list the game uses
  rev INTEGER NOT NULL,          -- goes up by one on every stored action
  state TEXT NOT NULL,           -- the whole game state as JSON, including hidden information
  seat0 TEXT NOT NULL,           -- private token of the first seat
  seat1 TEXT,                    -- private token of the second seat, empty until someone joins
  active0 INTEGER NOT NULL,      -- when each seat was last seen, in milliseconds
  active1 INTEGER NOT NULL,
  created INTEGER NOT NULL,
  last_move INTEGER NOT NULL     -- the weekly cleanup deletes rooms where this is over 7 days old
);

-- Every action ever stored for a game, so moves can be replayed later.
CREATE TABLE IF NOT EXISTS moves (
  room TEXT NOT NULL,
  rev INTEGER NOT NULL,
  seat INTEGER NOT NULL,
  action TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (room, rev)
);

-- Quick match. A waiting ticket has no code. Once paired, both tickets hold their room and seat.
CREATE TABLE IF NOT EXISTS queue (
  ticket TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  code TEXT,
  seat INTEGER,
  token TEXT,
  name TEXT,
  exp INTEGER NOT NULL DEFAULT 0 -- 1 when this player wants the Counterfeiters expansion; only equal tickets are paired
);
CREATE INDEX IF NOT EXISTS queue_waiting ON queue (code, at);

-- Who played each online game: the name and the rough place Cloudflare gives for the player's connection.
-- Kept after the weekly cleanup removes the game itself, so it also counts games over time.
CREATE TABLE IF NOT EXISTS players (
  code TEXT NOT NULL,
  seat INTEGER NOT NULL,
  name TEXT,
  city TEXT,
  region TEXT,
  country TEXT,
  at INTEGER NOT NULL,
  account TEXT,          -- the signed-in account in this seat, if any, so the result reaches it when the game ends
  PRIMARY KEY (code, seat)
);
CREATE INDEX IF NOT EXISTS rooms_last_move ON rooms (last_move);

-- Accounts made with Sign in with Google: the Google account ID, email and name, and the player's profile
-- (names and match history, as JSON). A guest gets an account too, with no Google details, so its games count
-- on the leaderboard; signing in with Google moves a guest's games into the Google account and removes the guest.
-- Sessions are the tokens a browser sends.
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  email TEXT,
  name TEXT,
  profile TEXT,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  guest TEXT,                     -- a guest's name, such as guest12345; empty for a Google account
  player TEXT,                    -- the player's own name (player 1 in their profile), shown on the leaderboard
  people_games INTEGER NOT NULL DEFAULT 0, -- leaderboard games online, against people
  people_wins INTEGER NOT NULL DEFAULT 0,
  ai_games INTEGER NOT NULL DEFAULT 0,     -- leaderboard games against the computer; local play is not counted
  ai_wins INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS accounts_guest ON accounts (guest);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  created INTEGER NOT NULL,
  seen INTEGER NOT NULL
);
