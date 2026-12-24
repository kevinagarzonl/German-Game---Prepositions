// The addresses the game calls on Supabase. The role anon is any visitor on the internet.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { startDb, event } = require('./helpers');

const FILE = path.join(__dirname, '..', '003_public_api.sql');
let pg, anon;
before(async () => {
  pg = await startDb({ withViews: false });
  await pg.db.query('create role anon login'); // Supabase brings this role
  if (fs.existsSync(FILE)) await pg.db.query(fs.readFileSync(FILE, 'utf8'));
  anon = pg.as('anon');
});
after(() => pg.stop());

const send = (player, events, source = 'curso') =>
  anon.query('select public.events(player_id => $1, source => $2, events => $3) as n', [player, source, JSON.stringify(events)]).then((r) => r.rows[0].n);
const count = async (player) => (await pg.db.query('select count(*)::int as n from app.events where player_id = $1', [player])).rows[0].n;

test('un visitante guarda eventos y repetir no duplica', async () => {
  const p = randomUUID(), e = event();
  assert.equal(await send(p, [e]), 1);
  assert.equal(await send(p, [e]), 0);
  assert.equal(await count(p), 1);
});
test('un visitante no puede leer ni escribir las tablas', async () => {
  for (const t of ['events', 'players', 'sources', 'consent_counts']) {
    await assert.rejects(anon.query(`select * from app.${t}`), { code: '42501' });
    await assert.rejects(anon.query(`delete from app.${t}`), { code: '42501' });
  }
  await assert.rejects(anon.query('select app.purge_old()'), { code: '42501' });
});
test('las tablas tienen activa la seguridad por filas', async () => {
  const { rows } = await pg.db.query(`select relname from pg_class where relnamespace = 'app'::regnamespace and relkind = 'r' and not relrowsecurity`);
  assert.deepEqual(rows, []);
});
const bad = {
  'no es una lista': { a: 1 },
  'lista vacía': [],
  'más de 100': Array.from({ length: 101 }, () => event()),
  'tipo desconocido': [event({ type: 'otro' })],
  'texto demasiado largo': [event({ verb_key: 'x'.repeat(201) })],
  'detalle demasiado grande': [event({ detail: { x: 'x'.repeat(2100) } })],
  'detalle que no es objeto': [event({ detail: [1] })],
  'nivel imposible': [event({ level: 10 })],
  'fecha imposible': [event({ client_ts: '2027-02-31T10:00:00Z' })],
  'código que no es uuid': [event({ event_id: 'x' })],
  'elemento que no es objeto': [1],
};
for (const [name, events] of Object.entries(bad)) {
  test(`rechaza: ${name}`, async () => {
    const p = randomUUID();
    // Classes 22, 23 and P0 become status 400, so the game drops the batch instead of retrying.
    await assert.rejects(send(p, events), (e) => /^(22|P0001|23514)/.test(e.code) || assert.fail(`${e.code} ${e.message}`));
    assert.equal(await count(p), 0);
  });
}
test('el consentimiento suma y un canal raro queda como directo', async () => {
  await anon.query('select public.consent(source => $1, accepted => $2)', ['amigos', true]);
  await anon.query('select public.consent(source => $1, accepted => $2)', ['raro', false]);
  const { rows } = await pg.db.query('select source, yes, no from app.consent_counts order by source');
  assert.deepEqual(rows, [{ source: 'amigos', yes: 1, no: 0 }, { source: 'directo', yes: 0, no: 1 }]);
});
test('forget borra al jugador', async () => {
  const p = randomUUID();
  await send(p, [event()]);
  await anon.query('select public.forget(player_id => $1)', [p]);
  assert.equal(await count(p), 0);
});
test('con el tope diario lleno responde 429 y no guarda', async () => {
  const p = randomUUID(), late = randomUUID();
  await send(p, [event()]);
  await pg.db.query(`insert into app.events (event_id, player_id, type, client_ts) select gen_random_uuid(), $1, 'visit', now() from generate_series(1, 20000)`, [p]);
  await assert.rejects(send(late, [event()]), { code: 'PT429' });
  assert.equal(await count(late), 0);
});
test('con la base llena no guarda más, pero sí deja borrar', async () => {
  const p = randomUUID();
  await pg.db.query('truncate app.events');
  await send(p, [event()]);
  await pg.db.query(`create or replace function app.max_bytes() returns bigint language sql as 'select 1::bigint'`);
  await assert.rejects(send(randomUUID(), [event()]), { code: 'PT429' });
  await anon.query('select public.forget(player_id => $1)', [p]);
  assert.equal(await count(p), 0);
});
