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

const TICKET_HOURS = 6;            // how long a game ticket stays valid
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
        if (body === 'START') return json(await startGame(env.DB, gameId), cors);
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

async function topScores(db, gameId, limit) {
  const { results } = await db
    .prepare('SELECT name, score FROM scores WHERE game = ? ORDER BY score DESC, id ASC LIMIT ?')
    .bind(gameId, limit)
    .all();
  return results;
}

// Hand out a ticket and remember when it was issued. Old tickets are cleared out here too.
async function startGame(db, gameId) {
  const token = crypto.randomUUID();
  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM tickets WHERE issued_at < ?').bind(now - TICKET_HOURS * 3600000),
    db.prepare('INSERT INTO tickets (token, game, issued_at) VALUES (?, ?, ?)').bind(token, gameId, now),
  ]);
  return { ok: true, token };
}

async function saveScore(db, gameId, game, data) {
  const now = Date.now();
  const name = String(data.name || '');
  if (!/^[A-Z]{3}$/.test(name)) return { ok: false, error: 'name must be 3 letters A-Z' };

  // The ticket must exist and can only be used once (deleting it claims it)
  const ticket = await db
    .prepare('DELETE FROM tickets WHERE token = ? AND game = ? RETURNING issued_at')
    .bind(String(data.token || ''), gameId)
    .first();
  if (!ticket || ticket.issued_at < now - TICKET_HOURS * 3600000) {
    return { ok: false, error: 'this game was already saved, or its ticket is invalid' };
  }

  // Slow down anyone trying to flood the list
  const recent = await db
    .prepare('SELECT COUNT(*) AS n FROM scores WHERE game = ? AND created_at > ?')
    .bind(gameId, now - 3600000)
    .first('n');
  if (recent >= MAX_SAVES_PER_HOUR) return { ok: false, error: 'too many scores this hour, try again later' };

  let result;
  try {
    result = game.score(data);
  } catch (err) {
    return { ok: false, error: `could not be verified (${err.message})` };
  }
  const score = Math.floor(result.score);
  if (!(score >= 1)) return { ok: false, error: 'No score' };
  if (result.playedMs > now - ticket.issued_at + CLOCK_SLACK_MS) {
    return { ok: false, error: 'could not be verified (longer than the time since the game started)' };
  }

  // A new score goes below any equal scores already on the list
  const id = await db
    .prepare('INSERT INTO scores (game, name, score, created_at) VALUES (?, ?, ?, ?) RETURNING id')
    .bind(gameId, name, score, now)
    .first('id');
  const above = await db
    .prepare('SELECT COUNT(*) AS n FROM scores WHERE game = ? AND (score > ? OR (score = ? AND id < ?))')
    .bind(gameId, score, score, id)
    .first('n');
  const position = above + 1;
  const list = await topScores(db, gameId, game.maxEntries);
  return { ok: true, rank: position <= game.maxEntries ? position : 0, score, scores: format(list) };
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
