// Reads PGHOST, PGUSER, PGPASSWORD and PGDATABASE from the environment.
const { Pool } = require('pg');

const local = ['localhost', '127.0.0.1'].includes(process.env.PGHOST || 'localhost');
module.exports = new Pool({ max: 4, connectionTimeoutMillis: 10_000, ssl: local ? false : { rejectUnauthorized: true } });
// An idle connection can drop. Without this listener the process would stop.
module.exports.on('error', (e) => console.error('database connection lost', e.code || 'unknown'));
