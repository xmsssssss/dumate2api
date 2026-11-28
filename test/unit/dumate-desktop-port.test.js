const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const path = require('node:path');
const { tmpDir } = require('../helpers/tmpdir');

async function listen(handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

function backend(label) {
  return listen((req, res) => {
    assert.equal(req.url, '/api/qianfanproxy/v1/chat/completions');
    req.resume();
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: label } }] }));
  });
}

async function gateway(t, discovered, explicit = '') {
  const holder = await listen();
  const { port } = holder.address();
  await new Promise((resolve) => holder.close(resolve));
  const child = spawn(process.execPath, ['-e', `
    const discovery = require('./src/discovery');
    const clock = Date.now;
    let offset = 0;
    let port = ${discovered};
    let scans = 0;
    Date.now = () => clock() + offset;
    discovery.discoverPort = async () => { scans++; await new Promise(r => setTimeout(r, 60)); return port; };
    discovery.verifyPort = async () => true;
    process.on('message', (update) => {
      if (update.advance) offset += update.advance;
      if ('port' in update) port = update.port;
      process.send(scans);
    });
    require('./src/server');
  `], {
    cwd: path.resolve(__dirname, '../..'),
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    windowsHide: true,
    env: {
      ...process.env,
      DUMATE_ADMIN_DATA: tmpDir('desktop-port'),
      DUMATE_POOL_STATE: '',
      DUMATE2API_PORT: String(port),
      DUMATE2API_HOST: '127.0.0.1',
      DUMATE2API_KEY: 'local-desktop-port-test',
      DUMATE_DUMATE_SOURCE: 'auto',
      DUMATE_UPSTREAM_PORT: String(explicit),
      DUMATE_AUTOSTART: 'off',
      DUMATE_QWENWORK_AUTOSTART: 'off',
      DUMATE_TRAEWORK_AUTOSTART: 'off',
      DUMATE_QODER_AUTOSTART: 'off',
    },
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const closed = once(child, 'close');
  t.after(async () => { child.kill(); await closed; });
  const request = (url, options) => fetch(`http://127.0.0.1:${port}${url}`, {
    ...options, signal: AbortSignal.timeout(4000),
  });
  for (let i = 0; i < 100; i++) {
    assert.equal(child.exitCode, null, stderr);
    try {
      if ((await request('/health')).ok) break;
    } catch (e) { /* wait for the listener */ }
    assert.ok(i < 99, `Gateway did not start: ${stderr}`);
    await sleep(50);
  }
  return {
    async update(update = {}) {
      const next = once(child, 'message');
      child.send(update);
      return (await next)[0];
    },
    async chat() {
      const res = await request('/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: 'Bearer local-desktop-port-test', 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'model-text', messages: [{ role: 'user', content: 'test' }] }),
      });
      assert.equal(res.status, 200);
      return (await res.json()).choices[0].message.content;
    },
  };
}

test('desktop requests use the discovered port and share one refresh after cache expiry', { timeout: 12000 }, async (t) => {
  const first = await backend('first');
  const second = await backend('second');
  t.after(() => first.close());
  t.after(() => second.close());
  const gw = await gateway(t, first.address().port);
  assert.equal(await gw.chat(), 'first');
  assert.equal(await gw.update({ port: second.address().port }), 1);
  assert.equal(await gw.chat(), 'first');
  await gw.update({ advance: 31000 });
  assert.deepEqual(await Promise.all([gw.chat(), gw.chat(), gw.chat()]), ['second', 'second', 'second']);
  assert.equal(await gw.update(), 2);
});

test('an explicit desktop port takes precedence over discovery', { timeout: 12000 }, async (t) => {
  const first = await backend('discovered');
  const second = await backend('explicit');
  t.after(() => first.close());
  t.after(() => second.close());
  const gw = await gateway(t, first.address().port, second.address().port);
  await gw.update({ advance: 31000 });
  assert.equal(await gw.chat(), 'explicit');
  assert.equal(await gw.update(), 1);
});

test('a missing desktop at startup can be discovered after the miss expires', { timeout: 12000 }, async (t) => {
  const desktop = await backend('late');
  t.after(() => desktop.close());
  const gw = await gateway(t, null);
  assert.equal(await gw.update({ port: desktop.address().port, advance: 31000 }), 1);
  assert.equal(await gw.chat(), 'late');
  assert.equal(await gw.update(), 2);
});
