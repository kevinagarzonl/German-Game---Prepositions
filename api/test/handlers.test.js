const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createHandlers } = require('../src/handlers');
const { startDb, event } = require('../../db/test/helpers');

let pg, api;
before(async () => { pg = await startDb(); api = pg.as('praepo_api'); });
after(async () => { if (pg) await pg.stop(); });

const make = (over = {}) => createHandlers({ query: (sql, params) => api.query(sql, params), now: Date.now, ...over });
const body = (events, player_id = randomUUID()) => JSON.stringify({ player_id, source: 'curso', events });

test('guarda un lote una sola vez', async () => {
  const h = make(), b = body([event(), event()]);
  assert.deepEqual(await h.events(b, 'ip'), { status: 202, body: { accepted: 2 } });
  assert.deepEqual(await h.events(b, 'ip'), { status: 202, body: { accepted: 0 } });
});

test('responde 400 a un cuerpo que no es JSON', async () => {
  assert.equal((await make().events('{', 'ip')).status, 400);
});

test('responde 413 por encima de 64 KB', async () => {
  assert.equal((await make().events('x'.repeat(64 * 1024 + 1), 'ip')).status, 413);
});

test('limita a 300 envíos por minuto y por IP', async () => {
  let clock = 0;
  const h = make({ now: () => clock });
  for (let i = 0; i < 300; i++) assert.equal((await h.events('{', 'a')).status, 400);
  assert.equal((await h.events('{', 'a')).status, 429);
  assert.equal((await h.events('{', 'b')).status, 400);
  clock = 60_000;
  assert.equal((await h.events('{', 'a')).status, 400);
});

test('guarda un intento de inyección como texto', async () => {
  const evil = "'; drop table app.events; --", p = randomUUID();
  assert.equal((await make().events(body([event({ verb_key: evil })], p), 'ip')).status, 202);
  const { rows } = await pg.db.query('select verb_key from app.events where player_id=$1', [p]);
  assert.deepEqual(rows, [{ verb_key: evil }]);
});

test('responde 503 sin detalles si la base falla', async () => {
  const h = make({ query: async () => { throw new Error('password=secreto'); }, log: () => {} });
  assert.deepEqual(await h.events(body([event()]), 'ip'), { status: 503, body: { error: 'unavailable' } });
});

test('cuenta el consentimiento y exige un sí o no', async () => {
  const h = make();
  assert.equal((await h.consent(JSON.stringify({ source: 'curso', accepted: false }), 'ip')).status, 204);
  assert.equal((await h.consent(JSON.stringify({ source: 'curso', accepted: 'no' }), 'ip')).status, 400);
  const { rows } = await pg.db.query("select yes, no from app.consent_counts where source='curso'");
  assert.deepEqual(rows, [{ yes: 0, no: 1 }]);
});

test('forget borra al jugador y acepta códigos inexistentes', async () => {
  const h = make(), p = randomUUID();
  await h.events(body([event()], p), 'ip');
  assert.equal((await h.forget(JSON.stringify({ player_id: p }), 'ip')).status, 204);
  assert.equal((await h.forget(JSON.stringify({ player_id: p }), 'ip')).status, 204);
  assert.equal((await h.forget(JSON.stringify({ player_id: 'x' }), 'ip')).status, 400);
  const { rows } = await pg.db.query('select 1 from app.players where player_id=$1', [p]);
  assert.equal(rows.length, 0);
});
