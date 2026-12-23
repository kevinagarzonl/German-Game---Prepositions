// The three views are Kev's exercise. Each block wakes up when its file exists in db/views/.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { startDb } = require('./helpers');

const NAMES = ['v_return_7d', 'v_learned_verbs', 'v_event_log'];
const missing = (name) => (fs.existsSync(path.join(__dirname, '..', 'views', `${name}.sql`)) ? false : `falta db/views/${name}.sql`);

let pg;
before(async () => { if (NAMES.some((n) => !missing(n))) pg = await startDb(); });
after(async () => { if (pg) await pg.stop(); });

const START = 20; // day 0 of every story: 20 days ago
const player = async (source) => {
  const id = randomUUID();
  await pg.db.query('insert into app.players (player_id, source) values ($1, $2)', [id, source]);
  return id;
};
// day: days after day 0. time: Berlin time.
async function add(p, day, time, over = {}) {
  const e = { visit: randomUUID(), type: 'answer', topic: 'prep', verb: 'warten', imported: false, detail: { ok: true }, start: START, ...over };
  await pg.db.query(`
    insert into app.events (event_id, player_id, visit_id, type, client_ts, topic, verb_key, imported, detail)
    values ($1, $2, $3, $4, ((now() at time zone 'Europe/Berlin')::date - $5::int + $6::int + $7::time) at time zone 'Europe/Berlin', $8, $9, $10, $11)`,
  [randomUUID(), p, e.visit, e.type, e.start, day, time, e.topic, e.verb, e.imported, e.detail]);
}
const rows = async (sql, params) => (await pg.db.query(sql, params)).rows;

describe('v_return_7d', { skip: missing('v_return_7d') }, () => {
  const get = (p) => rows('select eligible, returned from app.v_return_7d where player_id = $1', [p]);

  test('A: juega el día 0 y el día 3, regresó', async () => {
    const p = await player('curso');
    await add(p, 0, '18:00'); await add(p, 3, '18:00');
    assert.deepEqual(await get(p), [{ eligible: true, returned: true }]);
  });
  test('B: solo el día 0, no regresó', async () => {
    const p = await player('curso');
    await add(p, 0, '18:00');
    assert.deepEqual(await get(p), [{ eligible: true, returned: false }]);
  });
  test('C: vuelve el día 8, tarde para contar', async () => {
    const p = await player('curso');
    await add(p, 0, '18:00'); await add(p, 8, '18:00');
    assert.deepEqual(await get(p), [{ eligible: true, returned: false }]);
  });
  test('el día 7 todavía cuenta', async () => {
    const p = await player('curso');
    await add(p, 0, '18:00'); await add(p, 7, '23:30');
    assert.deepEqual(await get(p), [{ eligible: true, returned: true }]);
  });
  test('D: una sola visita que cruza la medianoche no es un regreso', async () => {
    const p = await player('curso'), visit = randomUUID();
    await add(p, 0, '23:58', { visit }); await add(p, 1, '00:05', { visit });
    assert.deepEqual(await get(p), [{ eligible: true, returned: false }]);
  });
  test('abrir el juego sin responder no es un regreso', async () => {
    const p = await player('curso');
    await add(p, 0, '18:00'); await add(p, 2, '18:00', { type: 'visit', verb: null, detail: {} });
    assert.deepEqual(await get(p), [{ eligible: true, returned: false }]);
  });
  test('E: empezó hace 2 días, aún no se puede juzgar', async () => {
    const p = await player('curso');
    await add(p, 0, '18:00', { start: 2 });
    assert.deepEqual(await get(p), [{ eligible: false, returned: false }]);
  });
  test('F: el canal amigos no aparece', async () => {
    const p = await player('amigos');
    await add(p, 0, '18:00'); await add(p, 3, '18:00');
    assert.deepEqual(await get(p), []);
  });
  test('G: quien trae historial importado no aparece', async () => {
    const p = await player('curso');
    await add(p, -5, '18:00', { imported: true, visit: null }); await add(p, 0, '18:00'); await add(p, 3, '18:00');
    assert.deepEqual(await get(p), []);
  });
  test('muestra el canal y la primera fecha en Berlín', async () => {
    const p = await player('curso');
    await add(p, 0, '00:15');
    const [r] = await rows(`select source, first_date = (now() at time zone 'Europe/Berlin')::date - 20 as same_day from app.v_return_7d where player_id = $1`, [p]);
    assert.deepEqual(r, { source: 'curso', same_day: true });
  });
});

describe('v_learned_verbs', { skip: missing('v_learned_verbs') }, () => {
  const wrong = { detail: { ok: false } };
  const get = (p) => rows(`select topic, verb_key, (learned_at at time zone 'Europe/Berlin')::date - ((now() at time zone 'Europe/Berlin')::date - 20) as day from app.v_learned_verbs where player_id = $1 order by verb_key`, [p]);

  test('acierta en dos fechas: aprendido en la segunda', async () => {
    const p = await player('curso');
    await add(p, 0, '18:00'); await add(p, 1, '18:00'); await add(p, 2, '18:00');
    assert.deepEqual(await get(p), [{ topic: 'prep', verb_key: 'warten', day: 1 }]);
  });
  test('un fallo en medio reinicia la cuenta', async () => {
    const p = await player('curso');
    await add(p, 0, '18:00'); await add(p, 1, '18:00', wrong); await add(p, 2, '18:00');
    assert.deepEqual(await get(p), []);
  });
  test('dos aciertos el mismo día no bastan', async () => {
    const p = await player('curso');
    await add(p, 0, '18:00'); await add(p, 0, '18:05');
    assert.deepEqual(await get(p), []);
  });
  test('no mezcla verbos distintos', async () => {
    const p = await player('curso');
    await add(p, 0, '18:00', { verb: 'warten' }); await add(p, 1, '18:00', { verb: 'denken' });
    assert.deepEqual(await get(p), []);
  });
  test('no mezcla modos distintos', async () => {
    const p = await player('curso');
    await add(p, 0, '18:00', { topic: 'prep' }); await add(p, 1, '18:00', { topic: 'perf' });
    assert.deepEqual(await get(p), []);
  });
});

describe('v_event_log', { skip: missing('v_event_log') }, () => {
  test('caso verbo: un fallo y un acierto en repaso', async () => {
    const p = await player('curso');
    await add(p, 0, '18:00', { detail: { ok: false, rv: false } }); await add(p, 2, '18:00', { detail: { ok: true, rv: true } });
    const log = await rows(`select case_id, activity, source from app.v_event_log where player_id = $1 and case_type = 'verbo' order by ts`, [p]);
    assert.deepEqual(log.map((r) => r.activity), ['Falla', 'Acierta en repaso']);
    assert.equal(new Set(log.map((r) => r.case_id)).size, 1);
    assert.equal(log[0].source, 'curso');
  });
  test('caso verbo: las otras dos actividades', async () => {
    const p = await player('curso');
    await add(p, 0, '18:00', { detail: { ok: true, rv: false } }); await add(p, 1, '18:00', { detail: { ok: false, rv: true } });
    const log = await rows(`select activity from app.v_event_log where player_id = $1 and case_type = 'verbo' order by ts`, [p]);
    assert.deepEqual(log.map((r) => r.activity), ['Acierta', 'Falla en repaso']);
  });
  test('caso verbo: cada jugador y cada modo es otro caso', async () => {
    const p = await player('curso'), other = await player('curso');
    await add(p, 0, '18:00'); await add(p, 0, '18:01', { topic: 'perf' }); await add(other, 0, '18:00');
    const log = await rows(`select distinct case_id from app.v_event_log where player_id = any($1) and case_type = 'verbo'`, [[p, other]]);
    assert.equal(log.length, 3);
  });
  test('caso visita: el tipo de evento, sin el historial importado', async () => {
    const p = await player('curso'), visit = randomUUID(), none = { verb: null, detail: {} };
    await add(p, -3, '18:00', { imported: true, visit: null });
    await add(p, 0, '18:00', { visit, type: 'visit', ...none }); await add(p, 0, '18:01', { visit, type: 'session_start', ...none }); await add(p, 0, '18:02', { visit });
    const log = await rows(`select case_id, activity from app.v_event_log where player_id = $1 and case_type = 'visita' order by ts`, [p]);
    assert.deepEqual(log.map((r) => r.activity), ['visit', 'session_start', 'answer']);
    assert.equal(new Set(log.map((r) => r.case_id)).size, 1);
  });
});
