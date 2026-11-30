const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTmpData, reload } = require('../helpers/tmpdata');

test('claimExperience checks activity/info, joins plan_experience when eligible, and handles already/ineligible', async () => {
  const tmp = makeTmpData('exp-claim');
  const prevData = process.env.DUMATE_ADMIN_DATA;
  process.env.DUMATE_ADMIN_DATA = tmp.dir;

  try {
    const accountsMod = reload('../../src/accounts');
    const web = reload('../../src/dumate-web');
    const routesMod = reload('../../src/admin/routes/accounts');

    const acc = accountsMod.create({ cookie: 'BDUSS=b1; bce-long-term-sessionid=s1', name: 'newbie' });

    let state = 'eligible';
    web.api.activityInfo = async () => {
      if (state === 'already') {
        return { ok: true, enabled: true, user_joined: true, reward_points: 3000, eligible: false };
      }
      if (state === 'ineligible') {
        return { ok: true, enabled: true, user_joined: false, reward_points: 3000, is_new_user: false, eligible: false };
      }
      return { ok: true, enabled: true, user_joined: false, reward_points: 3000, is_new_user: true, eligible: true };
    };
    let joinedCount = 0;
    web.api.joinActivity = async (cookie, activityId) => {
      assert.equal(activityId, 'plan_experience');
      joinedCount += 1;
      return { ok: true, joined: true, result: true };
    };

    const handler = routesMod.routes.find((r) => r.method === 'POST' && r.path === '/:id/claim-experience').handler;
    let out = null;
    const mockRes = () => ({
      writeHead(code) { out = { code, body: null }; },
      end(data) { out.body = JSON.parse(data); },
    });

    await handler({ res: mockRes(), params: [String(acc.id)] });
    assert.equal(out.code, 200);
    assert.equal(out.body.ok, true);
    assert.equal(out.body.already, false);
    assert.equal(out.body.reward_points, 3000);
    assert.equal(joinedCount, 1);

    state = 'already';
    await handler({ res: mockRes(), params: [String(acc.id)] });
    assert.equal(out.code, 200);
    assert.equal(out.body.ok, true);
    assert.equal(out.body.already, true);
    assert.equal(joinedCount, 1);

    state = 'ineligible';
    await handler({ res: mockRes(), params: [String(acc.id)] });
    assert.equal(out.code, 200);
    assert.equal(out.body.ok, false);
    assert.equal(out.body.ineligible, true);
    assert.equal(joinedCount, 1);
  } finally {
    if (prevData === undefined) delete process.env.DUMATE_ADMIN_DATA;
    else process.env.DUMATE_ADMIN_DATA = prevData;
    reload('../../src/accounts');
    reload('../../src/dumate-web');
    reload('../../src/admin/routes/accounts');
    tmp.cleanup();
  }
});
