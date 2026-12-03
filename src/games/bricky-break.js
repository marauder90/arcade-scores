// Bricky Break: the game sends a record of every brick hit and lost ball, and
// the score is worked out here, so made-up or impossible scores are turned away.
// Ported from the game's old Google Apps Script (server/high-scores.gs).
// Keep these in step with js/levels.js and js/main.js in the bricky-break repo.

const LEVEL_HITS = [24, 32, 48, 48, 96];   // hits to clear each level (two-hit bricks count twice)
const STARTING_LIVES = 3;
const POINTS = [10, 30];                   // DIFFICULTY.points in main.js
const MIN_MS_PER_HIT = 250;                // a game can't average faster than this per brick hit

export default {
  maxEntries: 100,

  /**
   * Replay a game record and return its score, or throw if it breaks the rules.
   * data.events: [["h", level, ms], ["l", level, ms], ...] in order, where "h"
   * is a brick hit, "l" a lost ball and ms the time since the game started.
   * elapsedMs: time since this game's ticket was issued (checked by the caller).
   */
  score(data) {
    const events = data.events;
    if (!Array.isArray(events) || events.length === 0 || events.length > 1000) throw new Error('bad record');
    let level = 1, hitsInLevel = 0, heat = 0, score = 0, lost = 0, totalHits = 0, lastT = 0;
    let over = false;

    for (const ev of events) {
      if (over) throw new Error('events after the game ended');
      if (!Array.isArray(ev) || ev.length !== 3) throw new Error('bad event');
      const [type, lv, t] = ev;
      if (typeof t !== 'number' || !(t >= lastT)) throw new Error('bad timing');
      lastT = t;

      if (lv !== level) {
        // Moving on is only allowed straight to the next level, after clearing this one
        if (lv !== level + 1 || hitsInLevel !== LEVEL_HITS[level - 1]) throw new Error('level skipped');
        level = lv;
        hitsInLevel = 0;
      }

      if (type === 'h') {
        hitsInLevel++;
        if (hitsInLevel > LEVEL_HITS[level - 1]) throw new Error('too many hits');
        // Same formula as the game: points rise with difficulty ("heat")
        score += Math.round(POINTS[0] + (POINTS[1] - POINTS[0]) * Math.min(1, Math.max(0, heat)));
        heat += 1 / (LEVEL_HITS.length * LEVEL_HITS[level - 1]);
        totalHits++;
        if (level === LEVEL_HITS.length && hitsInLevel === LEVEL_HITS[level - 1]) over = true;   // won
      } else if (type === 'l') {
        lost++;
        heat = 0;                         // losing a ball resets the difficulty
        if (lost === STARTING_LIVES) over = true;   // game over
      } else {
        throw new Error('bad event');
      }
    }

    if (!over) throw new Error('game not finished');
    if (lastT < totalHits * MIN_MS_PER_HIT) throw new Error('too fast');
    return { score, playedMs: lastT };
  },
};
