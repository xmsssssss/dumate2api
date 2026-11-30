const test = require('node:test');
const assert = require('node:assert/strict');
const loginBrowser = require('../../src/login-browser');

test('extractAuthCookie supports allowConsoleOnly and domain filtering', () => {
  const cookies = [
    { name: 'bce-long-term-sessionid', value: 'sess-1', domain: 'console.bce.baidu.com' },
    { name: 'BAIDUID', value: 'bid', domain: '.baidu.com' },
    { name: 'UNRELATED', value: 'x', domain: 'example.com' },
  ];
  assert.equal(loginBrowser.extractAuthCookie(cookies), null);
  const filtered = loginBrowser.extractAuthCookie(cookies, {
    allowConsoleOnly: true,
    filterDomains: true,
  });
  assert.match(filtered, /bce-long-term-sessionid=sess-1/);
  assert.match(filtered, /BAIDUID=bid/);
  assert.equal(filtered.includes('UNRELATED'), false);
});

test('remote session rejects unknown session inputs and handles idle cancel', async () => {
  assert.equal(loginBrowser.remoteSnapshot('missing-id'), null);
  assert.equal(loginBrowser.subscribeRemote('missing-id', () => {}), null);

  const inputErr = await loginBrowser.sendRemoteInput('missing-id', { type: 'text', text: '123' });
  assert.equal(inputErr.ok, false);
  assert.equal(inputErr.status, 404);

  const cancelled = loginBrowser.cancelRemote();
  assert.equal(cancelled.status, 'cancelled');
});
