-- Tickets are no longer deleted when a score is saved. Instead the saved
-- score's id is written here, so a game that resends the same run (for
-- example after its connection dropped) gets the original result back
-- instead of an error. NULL = not saved yet.
ALTER TABLE tickets ADD COLUMN score_id INTEGER;
