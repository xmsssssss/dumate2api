const test = require('node:test');
const assert = require('node:assert/strict');
const { tmpDir } = require('../helpers/tmpdir');

process.env.DUMATE_ADMIN_DATA = tmpDir('points-refresh');
const accounts = require('../../src/accounts');
const web = require('../../src/dumate-web');
const discovery = require('../../src/discovery');

for (const [moduleName, path] of [['points', '/points'], ['accounts', '/points-all']]) {
  test(path + ' refresh=1 bypasses the cache and replaces the cached balance', async (t) => {
    const route = require('../../src/admin/routes/' + moduleName).routes.find((r) => r.path === path);
    const account = { id: 42, enabled: true, nickname: 'test', cookie: 'mock' };
    t.mock.method(discovery, 'discoverPort', async () => null);
    t.mock.method(accounts, 'load', () => ({ accounts: [account] }));
    t.mock.method(accounts, 'patchInternal', () => {});
    t.mock.method(web, 'agentFor', () => undefined);
    let calls = 0;
    t.mock.method(web.api, 'quotaOverview', async () => {
      calls += 1;
      return { ok: true, total: 100, used: calls, left: 100 - calls, packages: [] };
    });

    async function read(query = '') {
      let data;
      const res = {
        writeHead(status) { assert.equal(status, 200); },
        end(body) { data = JSON.parse(body); },
      };
      await route.handler({ req: { url: path + query }, res });
      const { left, cached } = path === '/points' ? data : data.accounts[0];
      return { left, cached };
    }

    assert.deepEqual(await read(), { left: 99, cached: false });
    assert.deepEqual(await read(), { left: 99, cached: true });
    assert.deepEqual(await read('?refresh=1'), { left: 98, cached: false });
    assert.deepEqual(await read(), { left: 98, cached: true });
    assert.equal(calls, 2);
  });
}
