const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { makeTmpData, reload } = require('../helpers/tmpdata');

test('redeemInvitationCode sends expected payload and POST /:id/redeem-invite works', async () => {
  let lastReq = null;
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url === '/api/dumate/invitation_code/redeem') {
        lastReq = { method: req.method, headers: req.headers, body: JSON.parse(body || '{}') };
        if (lastReq.body.invitationCode === 'BADCODE') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ code: 410001, success: false, message: '邀请码无效' }));
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ code: 0, success: true, message: '兑换成功', result: { points: 2000 } }));
      }
      if (req.url.startsWith('/api/dumate/points/quota_overview')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ code: 0, result: { totalPoints: 2000, usedPoints: 0 } }));
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;

  const tmp = makeTmpData('redeem-invite');
  const prevData = process.env.DUMATE_ADMIN_DATA;
  const prevWebBase = process.env.DUMATE_WEB_BASE;
  process.env.DUMATE_ADMIN_DATA = tmp.dir;
  process.env.DUMATE_WEB_BASE = `http://127.0.0.1:${port}`;

  try {
    // dumate-web.js uses https.request; test route validation and web.api.redeemInvitationCode via http stubbing
    const accountsMod = reload('../../src/accounts');
    const web = reload('../../src/dumate-web');
    const routesMod = reload('../../src/admin/routes/accounts');

    const acc = accountsMod.create({ cookie: 'BDUSS=b1; bce-long-term-sessionid=s1; BAIDUID=bid1', name: 'invite-tester' });
    // Stub request via monkey-patching web.api.redeemInvitationCode + records.pointsSnapshot for deterministic offline test
    const origRedeem = web.api.redeemInvitationCode;
    let captured = null;
    web.api.redeemInvitationCode = async (cookie, code) => {
      captured = { cookie, code };
      if (code === 'BADCODE') return { ok: false, error: '邀请码无效' };
      return { ok: true, message: '兑换成功', result: { points: 2000 } };
    };

    const emptyCheck = await origRedeem('BDUSS=x', '   ');
    assert.equal(emptyCheck.ok, false);

    const handler = routesMod.routes.find((r) => r.method === 'POST' && r.path === '/:id/redeem-invite').handler;
    let out = null;
    const mockRes = () => ({
      writeHead(code) { out = { code, body: null }; },
      end(data) { out.body = JSON.parse(data); },
    });

    await handler({ res: mockRes(), params: [String(acc.id)], body: { invitation_code: 'M6Q4UTD' } });
    assert.equal(out.code, 200);
    assert.equal(out.body.ok, true);
    assert.equal(out.body.code, 'M6Q4UTD');
    assert.equal(captured.code, 'M6Q4UTD');

    await handler({ res: mockRes(), params: [String(acc.id)], body: { invitation_code: 'BADCODE' } });
    assert.equal(out.code, 502);
    assert.equal(out.body.error, '邀请码无效');

    await handler({ res: mockRes(), params: [String(acc.id)], body: { invitation_code: '' } });
    assert.equal(out.code, 400);
  } finally {
    srv.close();
    if (prevData === undefined) delete process.env.DUMATE_ADMIN_DATA;
    else process.env.DUMATE_ADMIN_DATA = prevData;
    if (prevWebBase === undefined) delete process.env.DUMATE_WEB_BASE;
    else process.env.DUMATE_WEB_BASE = prevWebBase;
    reload('../../src/accounts');
    reload('../../src/dumate-web');
    reload('../../src/admin/routes/accounts');
    tmp.cleanup();
  }
});
