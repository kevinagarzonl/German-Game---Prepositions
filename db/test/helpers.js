// Runs the SQL files on a throwaway PostgreSQL server. Never touches an existing database.
// Needs the PostgreSQL programs (initdb, pg_ctl): set PG_BIN if they are not found.
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { Pool } = require('pg');

const DB_DIR = path.join(__dirname, '..');

function pgBin(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  if (process.env.PG_BIN) return path.join(process.env.PG_BIN, exe);
  for (const root of ['C:/Program Files/PostgreSQL', 'D:/Program Files/PostgreSQL', '/usr/lib/postgresql']) {
    if (!fs.existsSync(root)) continue;
    const versions = fs.readdirSync(root).sort((a, b) => Number(b) - Number(a));
    for (const v of versions) {
      const candidate = path.join(root, v, 'bin', exe);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return exe;
}

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer().on('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = srv.address();
    srv.close(() => resolve(port));
  });
});

async function startDb({ port: fixedPort, withViews = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'praepo-pg-'));
  const data = path.join(dir, 'data');
  const quiet = { stdio: 'ignore' };
  const port = fixedPort || await freePort();
  execFileSync(pgBin('initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-sync'], quiet);
  execFileSync(pgBin('pg_ctl'), ['-D', data, '-w', '-l', path.join(dir, 'log'), '-o', `-p ${port} -c listen_addresses=127.0.0.1 -c fsync=off`, 'start'], quiet);
  const connect = (user) => new Pool({ host: '127.0.0.1', port, user, database: 'postgres' });
  const db = connect('postgres');
  const pools = [db];
  const files = ['001_schema.sql', '002_role.sql'].map((f) => path.join(DB_DIR, f));
  const views = path.join(DB_DIR, 'views');
  if (withViews && fs.existsSync(views)) files.push(...fs.readdirSync(views).filter((f) => f.endsWith('.sql')).sort().map((f) => path.join(views, f)));
  async function stop() {
    await Promise.all(pools.map((p) => p.end()));
    execFileSync(pgBin('pg_ctl'), ['-D', data, '-m', 'immediate', '-w', 'stop'], quiet);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  try {
    for (const f of files) if (fs.existsSync(f)) await db.query(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    await stop();
    throw e;
  }
  return { db, port, stop, as(user) { const p = connect(user); pools.push(p); return p; } };
}

const event = (over = {}) => ({
  event_id: randomUUID(), visit_id: randomUUID(), session_id: 's1', type: 'answer',
  client_ts: new Date().toISOString(), topic: 'prep', level: 1, deck: 'set', lang: 'es',
  verb_key: 'warten', game_version: 'test', imported: false, detail: { ok: true }, ...over,
});

async function ingest(db, player, source, events) {
  const { rows } = await db.query('select app.ingest($1, $2, $3) as n', [player, source, JSON.stringify(events)]);
  return rows[0].n;
}

module.exports = { startDb, event, ingest };
