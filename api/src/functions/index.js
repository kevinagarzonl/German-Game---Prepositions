const { app } = require('@azure/functions');
const pool = require('../pool');
const { createHandlers } = require('../handlers');

const handlers = createHandlers({ query: (sql, params) => pool.query(sql, params), now: Date.now });

// Azure adds the real client address at the end of the list. Earlier entries can be forged.
const clientIp = (req) => (req.headers.get('x-forwarded-for') || 'unknown').split(',').pop().trim().replace(/:\d+$/, '');

for (const name of ['events', 'consent', 'forget']) {
  app.http(name, {
    methods: ['POST'],
    authLevel: 'anonymous',
    handler: async (req) => {
      const { status, body } = await handlers[name](await req.text(), clientIp(req));
      return body ? { status, jsonBody: body } : { status };
    },
  });
}

app.timer('purge', {
  schedule: '0 0 3 * * *', // every day at 03:00 UTC
  handler: async () => { await pool.query('select app.purge_old()'); },
});
