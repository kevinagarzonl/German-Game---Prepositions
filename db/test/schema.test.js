const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startDb, event, ingest } = require('./helpers');

let pg;
before(async () => { pg = await startDb(); });
after(async () => { if (pg) await pg.stop(); });

const one = async (sql, params) => (await pg.db.query(sql, params)).rows[0];
const daysFromNow = (d) => new Date(Date.now() + d * 864e5).toISOString();

test('ingest guarda y no duplica', async () => {
  const p = randomUUID(), batch = [event(), event()];
  assert.equal(await ingest(pg.db, p, 'curso', batch), 2);
  assert.equal(await ingest(pg.db, p, 'curso', batch), 0);
  assert.equal((await one('select count(*)::int n from app.events where player_id=$1', [p])).n, 2);
});

test('un canal desconocido queda como directo', async () => {
  const p = randomUUID();
  await ingest(pg.db, p, 'xyz', [event()]);
  assert.equal((await one('select source from app.players where player_id=$1', [p])).source, 'directo');
});

test('el primer canal gana', async () => {
  const p = randomUUID();
  await ingest(pg.db, p, 'curso', [event()]);
  await ingest(pg.db, p, 'hhl', [event()]);
  assert.equal((await one('select source from app.players where player_id=$1', [p])).source, 'curso');
});

test('un reloj mal puesto descarta solo ese evento', async () => {
  const p = randomUUID(), good = event();
  const n = await ingest(pg.db, p, 'curso', [good, event({ client_ts: daysFromNow(2) }), event({ client_ts: '2020-01-01T00:00:00Z' })]);
  assert.equal(n, 1);
  assert.equal((await one('select event_id from app.events where player_id=$1', [p])).event_id, good.event_id);
});

test('el consentimiento suma por día y canal', async () => {
  for (const yes of [true, true, false]) await pg.db.query('select app.count_consent($1, $2)', ['curso', yes]);
  const { rows } = await pg.db.query("select yes, no from app.consent_counts where source='curso'");
  assert.deepEqual(rows, [{ yes: 2, no: 1 }]);
});

test('forget borra solo a ese jugador', async () => {
  const p = randomUUID(), other = randomUUID();
  await ingest(pg.db, p, 'curso', [event()]);
  await ingest(pg.db, other, 'curso', [event()]);
  await pg.db.query('select app.forget($1)', [p]);
  const count = 'select (select count(*) from app.players where player_id=$1)::int p, (select count(*) from app.events where player_id=$1)::int e';
  assert.deepEqual(await one(count, [p]), { p: 0, e: 0 });
  assert.deepEqual(await one(count, [other]), { p: 1, e: 1 });
});

test('purge_old borra lo que pasa de 12 meses', async () => {
  const p = randomUUID(), old = event(), recent = event();
  await ingest(pg.db, p, 'curso', [old, recent]);
  const age = "update app.events set server_ts = now() - $2::interval where event_id=$1";
  await pg.db.query(age, [old.event_id, '13 months']);
  await pg.db.query(age, [recent.event_id, '11 months']);
  assert.equal((await one('select app.purge_old() n')).n, 1);
  assert.equal((await one('select event_id from app.events where player_id=$1', [p])).event_id, recent.event_id);
});

test('el usuario de la API no lee tablas, pero sí puede ingresar eventos', async () => {
  const api = pg.as('praepo_api');
  await assert.rejects(api.query('select * from app.events'), { code: '42501' });
  assert.equal(await ingest(api, randomUUID(), 'curso', [event()]), 1);
});
