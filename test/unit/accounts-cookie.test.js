const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTmpData, reload } = require('../helpers/tmpdata');

test('accounts accepts bce-long-term-sessionid without BDUSS and avoids empty bduss_tail collisions', () => {
  const tmp = makeTmpData('accounts-cookie');
  const prevEnv = process.env.DUMATE_ADMIN_DATA;
  process.env.DUMATE_ADMIN_DATA = tmp.dir;
  try {
    const accounts = reload('../../src/accounts');
    assert.throws(
      () => accounts.create({ cookie: 'BAIDUID=only-id', name: 'bad' }),
      /BDUSS|bce-long-term-sessionid/,
    );

    const a1 = accounts.create({ cookie: 'bce-long-term-sessionid=sess-alpha-1', name: 'acc1' });
    assert.equal(a1.cookie_summary.has_console, true);
    assert.equal(a1.cookie_summary.has_bduss, false);

    const a2 = accounts.create({ cookie: 'bce-long-term-sessionid=sess-beta-2', name: 'acc2' });
    assert.equal(a2.id, 2);

    assert.throws(
      () => accounts.create({ cookie: 'bce-long-term-sessionid=sess-alpha-1', name: 'dup' }),
      /已存在/,
    );

    const updated = accounts.update(a2.id, { cookie: 'bce-long-term-sessionid=sess-beta-3' });
    assert.equal(updated.cookie_summary.console_tail, 'beta-3');
  } finally {
    if (prevEnv === undefined) delete process.env.DUMATE_ADMIN_DATA;
    else process.env.DUMATE_ADMIN_DATA = prevEnv;
    reload('../../src/accounts');
    tmp.cleanup();
  }
});
