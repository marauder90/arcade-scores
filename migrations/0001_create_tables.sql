-- High scores for every arcade game, one row per saved score.
-- Ties: an older score ranks above a newer equal score (lower id first).
CREATE TABLE scores (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  game       TEXT    NOT NULL,             -- e.g. 'bricky-break'
  name       TEXT    NOT NULL,             -- 3 letters A-Z
  score      INTEGER NOT NULL,
  created_at INTEGER NOT NULL              -- ms since epoch
);
CREATE INDEX scores_by_rank ON scores (game, score DESC, id);
CREATE INDEX scores_by_time ON scores (game, created_at);

-- Single-use tickets handed out when a game starts.
CREATE TABLE tickets (
  token     TEXT    PRIMARY KEY,
  game      TEXT    NOT NULL,
  issued_at INTEGER NOT NULL               -- ms since epoch
);
CREATE INDEX tickets_by_time ON tickets (issued_at);
