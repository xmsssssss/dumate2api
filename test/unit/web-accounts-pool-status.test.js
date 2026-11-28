const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { tmpDir } = require('../helpers/tmpdir');

process.env.DUMATE_ADMIN_DATA = tmpDir('web-pool-status');
process.env.DUMATE_POOL_STATE = path.join(process.env.DUMATE_ADMIN_DATA, 'pool-state.json');
const { routes } = require('../../src/admin/routes/accounts');
const { pool } = require('../../src/pool');

async function route(path) {
  let json;
  await routes.find((r) => r.method === 'GET' && r.path === path).handler({ res: {
    writeHead(status) { assert.equal(status, 200); },
    end(body) { json = JSON.parse(body); },
  } });
  return json;
}

test('dashboard and web accounts use the same local pool counts and gateway health', async (t) => {
  const list = [1, 2, 3, 4, 5].map((id) => ({
    id, nickname: `test-${id}`, enabled: id !== 2, points_at: Date.now(),
    points: { left: 500, total: 1000, expire_at: Date.now() + 86400000 },
  }));
  fs.writeFileSync(path.join(process.env.DUMATE_ADMIN_DATA, 'web-accounts.json'), JSON.stringify({ accounts: list }));
  pool.pause(3);
  pool.freeze(4, 60000, 'test');
  pool.disable(5, 'test');

  let live = true;
  const gateway = http.createServer((req, res) => {
    assert.equal(req.url, '/health');
    res.writeHead(live ? 200 : 503);
    res.end(JSON.stringify({ service: 'dumate2api', status: 'ok', role: 'gateway' }));
  });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => gateway.close());
  process.env.DUMATE_ADMIN_GATEWAY_PORT = String(gateway.address().port);

  const snapshot = await route('/pool');
  const { upstream } = await route('/dashboard');
  assert.equal(snapshot.gateway_online, true);
  assert.equal(snapshot.gateway_port, gateway.address().port);
  assert.equal(snapshot.pool_state.entries.find((a) => a.id === 2).enabled, false);
  assert.deepEqual(upstream, {
    gateway_online: true, gateway_port: gateway.address().port, accounts_total: 5, accounts_ready: 1, cooling: 1,
  });
  for (const key of ['accounts_total', 'accounts_ready', 'cooling']) {
    assert.equal(snapshot.health[key], upstream[key]);
  }

  live = false;
  const offline = await route('/pool');
  assert.equal(offline.gateway_online, false);
  assert.equal(offline.health, null);
  const dash = (await route('/dashboard')).upstream;
  assert.equal(dash.gateway_online, false);
  assert.equal(dash.accounts_ready, null);
});
