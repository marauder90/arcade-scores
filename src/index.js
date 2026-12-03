// Marauder's Arcade high scores API (Cloudflare Worker + D1).
//
//   GET  /scores/<game>            -> the list as text, best first, one "ABC 1234" per line
//   GET  /scores/<game>?format=json -> [{ name, score }]
//   POST /scores/<game>  "START"   -> { ok, token }: a single-use ticket for one game
//   POST /scores/<game>  {token, name, ...game data}
//                                  -> { ok, rank, score, scores } (rank 0 = didn't make the list)
//
// Rejections come back as 200 { ok: false, error } so games can tell "turned
// down" apart from "unreachable". POST bodies are sent as text/plain so the
// browser doesn't need a CORS preflight.
import games from './games/index.js';

const TICKET_HOURS = 6;            // how long a game ticket stays valid, unless the game sets ticketHours
const CLOCK_SLACK_MS = 15000;      // allowance for network delays when comparing clocks
const MAX_SAVES_PER_HOUR = 30;     // per game, across all players

// Pages allowed to call the API: the arcade and its subdomains, plus local testing
const ALLOWED_ORIGIN = /^(https:\/\/([a-z0-9-]+\.)*maraudersarcade\.com|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const url = new URL(request.url);
    const match = /^\/scores\/([a-z0-9-]+)\/?$/.exec(url.pathname);
    if (!match) return reply('Not found', 404, cors);
    const gameId = match[1];
    const game = games[gameId];
    if (!game) return reply('Unknown game', 404, cors);

    try {
      if (request.method === 'GET') {
        const list = await topScores(env.DB, gameId, game.maxEntries);
        return url.searchParams.get('format') === 'json'
          ? json(list, cors)
          : reply(format(list), 200, cors);
      }
      if (request.method === 'POST') {
        const body = (await request.text()).trim();
        if (body === 'START') return json(await startGame(env.DB, gameId, game), cors);
        let data;
        try { data = JSON.parse(body); } catch { return json({ ok: false, error: 'Bad request' }, cors); }
        return json(await saveScore(env.DB, gameId, game, data), cors);
      }
      return reply('Method not allowed', 405, cors);
    } catch (err) {
      console.error(err);
      return reply('Server error', 500, cors);
    }
  },
};

// How long this game's tickets stay valid, in ms. A game whose runs can be
// paused and resumed later (Tile Blast keeps its run on the player's device)
// sets a longer ticketHours.
const ticketLife = (game) => (game.ticketHours || TICKET_HOURS) * 3600000;

async function topScores(db, gameId, limit) {
  const { results } = await db
    .prepare('SELECT name, score FROM scores WHERE game = ? ORDER BY score DESC, id ASC LIMIT ?')
    .bind(gameId, limit)
    .all();
  return results;
}

// Hand out a ticket and remember when it was issued. This game's expired
// tickets are cleared out here too (each game only clears its own, since
// games keep tickets for different lengths of time).
async function startGame(db, gameId, game) {
  const token = crypto.randomUUID();
  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM tickets WHERE game = ? AND issued_at < ?').bind(gameId, now - ticketLife(game)),
    db.prepare('INSERT INTO tickets (token, game, issued_at) VALUES (?, ?, ?)').bind(token, gameId, now),
  ]);
  return { ok: true, token };
}

// Where a saved score stands now, with the current list
async function result(db, gameId, game, id, score) {
  const above = await db
    .prepare('SELECT COUNT(*) AS n FROM scores WHERE game = ? AND (score > ? OR (score = ? AND id < ?))')
    .bind(gameId, score, score, id)
    .first('n');
  const position = above + 1;
  const list = await topScores(db, gameId, game.maxEntries);
  return { ok: true, rank: position <= game.maxEntries ? position : 0, score, scores: format(list) };
}

// The game was already saved with this ticket. If it's the same player
// sending it again (say the reply was lost when their phone locked), give
// them the original result instead of an error.
async function alreadySaved(db, gameId, game, scoreId, name) {
  const saved = scoreId > 0
    ? await db.prepare('SELECT name, score FROM scores WHERE id = ?').bind(scoreId).first()
    : null;
  if (saved && saved.name === name) return result(db, gameId, game, scoreId, saved.score);
  return { ok: false, error: 'this game was already saved' };
}

async function saveScore(db, gameId, game, data) {
  const now = Date.now();
  const name = String(data.name || '');
  if (!/^[A-Z]{3}$/.test(name)) return { ok: false, error: 'name must be 3 letters A-Z' };
  const token = String(data.token || '');

  // The ticket must exist, be unexpired and not used yet. Nothing below
  // uses it up until the score is actually saved, so a rejected or
  // interrupted attempt can be tried again.
  const ticket = await db
    .prepare('SELECT issued_at, score_id FROM tickets WHERE token = ? AND game = ?')
    .bind(token, gameId)
    .first();
  if (!ticket) return { ok: false, error: 'ticket not recognized (it may have expired)' };
  if (ticket.score_id !== null) return alreadySaved(db, gameId, game, ticket.score_id, name);
  if (ticket.issued_at < now - ticketLife(game)) return { ok: false, error: 'ticket expired' };

  // Slow down anyone trying to flood the list
  const recent = await db
    .prepare('SELECT COUNT(*) AS n FROM scores WHERE game = ? AND created_at > ?')
    .bind(gameId, now - 3600000)
    .first('n');
  if (recent >= MAX_SAVES_PER_HOUR) return { ok: false, error: 'too many scores this hour, try again later' };

  let checked;
  try {
    checked = game.score(data);
  } catch (err) {
    return { ok: false, error: `could not be verified (${err.message})` };
  }
  const score = Math.floor(checked.score);
  if (!(score >= 1)) return { ok: false, error: 'No score' };
  if (checked.playedMs > now - ticket.issued_at + CLOCK_SLACK_MS) {
    return { ok: false, error: 'could not be verified (longer than the time since the game started)' };
  }

  // Claim the ticket (only one request can), then save the score.
  // score_id -1 marks "being saved" for the moment in between.
  const claimed = await db
    .prepare('UPDATE tickets SET score_id = -1 WHERE token = ? AND game = ? AND score_id IS NULL RETURNING token')
    .bind(token, gameId)
    .first();
  if (!claimed) {
    const savedId = await db.prepare('SELECT score_id FROM tickets WHERE token = ?').bind(token).first('score_id');
    return alreadySaved(db, gameId, game, savedId, name);
  }

  // A new score goes below any equal scores already on the list
  const id = await db
    .prepare('INSERT INTO scores (game, name, score, created_at) VALUES (?, ?, ?, ?) RETURNING id')
    .bind(gameId, name, score, now)
    .first('id');
  await db.prepare('UPDATE tickets SET score_id = ? WHERE token = ?').bind(id, token).run();
  return result(db, gameId, game, id, score);
}

const format = (list) => list.map((e) => `${e.name} ${e.score}`).join('\n');

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const headers = { 'Cache-Control': 'no-store', Vary: 'Origin' };
  if (ALLOWED_ORIGIN.test(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
    headers['Access-Control-Max-Age'] = '86400';
  }
  return headers;
}

function reply(text, status, headers) {
  return new Response(text, { status, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' } });
}

function json(data, headers) {
  return new Response(JSON.stringify(data), { headers: { ...headers, 'Content-Type': 'application/json' } });
}
