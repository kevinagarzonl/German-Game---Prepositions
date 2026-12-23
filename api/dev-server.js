// Runs the API on this PC, without Azure: npm run dev
const http = require('node:http');
const pool = require('./src/pool');
const { createHandlers } = require('./src/handlers');

const ORIGIN = 'http://localhost:8080';
const handlers = createHandlers({ query: (sql, params) => pool.query(sql, params), now: Date.now });

http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', ORIGIN);
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  const name = req.url.replace('/api/', '');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  if (req.method !== 'POST' || !Object.hasOwn(handlers, name)) return res.writeHead(404).end();
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const { status, body } = await handlers[name](Buffer.concat(chunks).toString(), req.socket.remoteAddress);
  res.writeHead(status, { 'content-type': 'application/json' }).end(body && JSON.stringify(body));
}).listen(7071, '127.0.0.1', () => console.log('API on http://localhost:7071/api'));
