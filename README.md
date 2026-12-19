# Marauder's Arcade high scores

One small Cloudflare Worker with a D1 database that keeps the high-score lists for every game in the arcade. Live at `https://api.maraudersarcade.com`.

## API

| Request | Reply |
| --- | --- |
| `GET /scores/<game>` | The list as text, best first, one `ABC 1234` per line |
| `GET /scores/<game>?format=json` | `[{ "name": "ABC", "score": 1234 }, …]` |
| `POST /scores/<game>` with body `START` | `{ ok, token }`: a single-use ticket for one game |
| `POST /scores/<game>` with body `{ token, name, …game data }` | `{ ok, rank, score, scores }` (`rank` 0 = didn't make the list) |

- Send POST bodies as `text/plain` so the browser skips the CORS preflight.
- A turned-down score still comes back as HTTP 200 with `{ ok: false, error }`, so a game can tell "rejected" apart from "unreachable".
- Only pages on `maraudersarcade.com` (and its subdomains) and `localhost` may call the API from a browser.
- Each ticket saves one score and expires after 6 hours, or after the game's own `ticketHours` (Tile Blast: 30 days, because a run can be paused and resumed later). Each game only clears out its own expired tickets.
- A ticket is only used up when its score is saved: a rejected or interrupted attempt can be sent again. Resending a game that was already saved, with the same initials, returns the original result, so a reply lost to a dropped connection doesn't cost the player their score.
- Each game takes at most 30 new scores an hour.
- Names are 3 letters A–Z. A new score ranks below any equal score already on the list.

## Adding a game

1. Write `src/games/<game-id>.js` exporting `maxEntries`, `score(data)` and, if runs can last longer than 6 hours, `ticketHours`. `score` gets the JSON the game sent and returns `{ score, playedMs }`, or throws an `Error` explaining why the run isn't valid. See `bricky-break.js`, which replays the game's record of every hit instead of trusting a score, and `tile-blast.js`, which seeds the game's random pieces from its ticket and replays every move. `pixel-glide.js` does the same for a real-time game: the ticket seeds the course, and the game's fixed-step rules (a copy of its `js/sim.js`) replay every flap.
2. Add it to `src/games/index.js`.
3. In the game: `POST "START"` when a run begins, then post `{ token, name, ... }` when it ends, to `https://api.maraudersarcade.com/scores/<game-id>`.

## Database

D1 database `arcade-db` (shared by future arcade features), bound as `DB`. The tables are in `migrations/`:

- `scores` – `game`, `name`, `score`, `created_at` (one row per saved score; the list is the top `maxEntries` rows)
- `tickets` – game tickets; `score_id` is set once the game's score is saved

Removing a score: in the Cloudflare dashboard, open **Storage & Databases → D1 → arcade-db → Console** and run, for example,
`DELETE FROM scores WHERE game = 'bricky-break' AND name = 'XYZ' AND score = 123;`

Changing the tables: add a new numbered file to `migrations/`. The deploy command applies any new migrations before deploying.

## Deploying

Connected to Cloudflare with Workers Builds. Every push to `main` runs:

```
npx wrangler d1 migrations apply arcade-db --remote && npx wrangler deploy
```

## Run it locally

```
npx wrangler d1 migrations apply arcade-db --local
npx wrangler dev
```
