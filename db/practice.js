// A practice database with invented players, to write queries against. Run: npm run practice
// It lives in a temporary folder and disappears on exit. It never touches your own PostgreSQL.
const { startDb } = require('./test/helpers');

const PORT = 5544; // same port as in .vscode/settings.json

// player number, source, day of the first round (days ago), then rounds: [day, time, verbs, ok pattern, imported]
// Pattern: one letter per verb, y = correct, n = wrong.
const STORIES = [
  [1, 'curso', 20, [[0, '18:00', 'warten denken', 'yn'], [3, '18:10', 'warten denken', 'yy']]],
  [2, 'curso', 20, [[0, '19:00', 'warten achten', 'nn']]],
  [3, 'curso', 18, [[0, '08:30', 'denken', 'y'], [8, '08:40', 'denken', 'y']]],
  [4, 'curso', 15, [[0, '23:58', 'warten', 'y'], [7, '21:00', 'warten', 'n']]],
  [5, 'curso', 14, [[0, '12:00', 'achten warten', 'yy'], [1, '12:00', 'achten warten', 'yn'], [2, '12:00', 'achten warten', 'yy']]],
  [6, 'curso', 2, [[0, '17:00', 'denken', 'n'], [1, '17:00', 'denken', 'y']]],
  [7, 'amigos', 20, [[0, '20:00', 'warten', 'y'], [2, '20:00', 'warten', 'y']]],
  [8, 'directo', 12, [[0, '10:00', 'achten', 'n']]],
  [9, 'curso', 16, [[-5, '18:00', 'warten', 'y', true], [0, '18:00', 'warten', 'y'], [3, '18:00', 'warten', 'y']]],
];

const id = (kind, n) => `${String(kind).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function fill(db) {
  let event = 0, visit = 0;
  for (const [n, source, start, rounds] of STORIES) {
    const player = id(n, 0), seen = new Set();
    await db.query('insert into app.players (player_id, source) values ($1, $2)', [player, source]);
    for (const [day, time, verbs, pattern, imported = false] of rounds) {
      const v = imported ? null : id(100, ++visit), session = `s${n}-${day}`;
      const add = (type, minute, verb, detail) => db.query(`
        insert into app.events (event_id, player_id, visit_id, session_id, type, client_ts, topic, level, deck, lang, verb_key, game_version, imported, detail)
        values ($1, $2, $3, $4, $5,
          ((now() at time zone 'Europe/Berlin')::date - $6::int + $7::int + $8::time + $9::int * interval '1 minute') at time zone 'Europe/Berlin',
          'prep', 1, 'b1', 'es', $10, 'practice', $11, $12)`,
      [id(200, ++event), player, v, session, type, start, day, time, minute, verb, imported, detail]);
      if (!imported) { await add('visit', 0, null, {}); await add('session_start', 0, null, {}); }
      let minute = 0;
      for (const [i, verb] of verbs.split(' ').entries()) {
        await add('answer', ++minute, verb, { ok: pattern[i] === 'y', rv: seen.has(verb) });
        seen.add(verb);
      }
      if (!imported) await add('session_end', ++minute, null, {});
    }
  }
}

async function main() {
  const pg = await startDb({ port: PORT, withViews: false });
  let stopping = false;
  const stop = async () => { if (!stopping) { stopping = true; await pg.stop(); process.exit(0); } };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  // Connections cut by the server on exit are expected.
  pg.db.on('error', () => {});
  try { await fill(pg.db); } catch (e) { await pg.stop(); throw e; }
  console.log(`Base de practica lista en 127.0.0.1:${PORT}. Para cerrarla: Ctrl+C.`);
  setInterval(() => {}, 60_000);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
