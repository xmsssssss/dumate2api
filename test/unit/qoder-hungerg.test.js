// test/unit/qoder-hungerg.test.js - 活动模型补充：HungerG（issue #9）
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { tmpDir } = require('../helpers/tmpdir');
const TMP = tmpDir('dumate-qoder-hungerg');
process.env.DUMATE_ADMIN_DATA = TMP;

const supplements = require('../../src/qoder/supplements');
const constants = require('../../src/qoder/constants');
const chat = require('../../src/qoder/chat');

const IN_WINDOW = () => supplements.HUNGERG_FREE_UNTIL_MS - 60000;

test('静态别名：显示名与常见写法都解析成 hmodel（目录缺席也一样）', () => {
  for (const name of ['HungerG', 'hungerg', 'hungerg-free', 'hungerg_free', 'qoder/HungerG', 'qoder/hmodel']) {
    assert.equal(chat.resolveModelKey(name, []), 'hmodel', name);
  }
});

test('补充行形状：0 倍率 / 1M 最大档 / 四档思考 / 多模态，字段与 fetchModels 归一化行同形', () => {
  const rows = supplements.supplementRows({ now: IN_WINDOW() });
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.key, 'hmodel');
  assert.equal(row.name, 'HungerG');
  assert.equal(row.rate, 0);
  assert.equal(row.rateOriginal, null);
  assert.equal(row.maxInputTokens, 1000000);
  assert.deepEqual(row.contextTiers, [200000, 400000, 1000000]);
  assert.deepEqual(row.reasoningEfforts, ['low', 'medium', 'high', 'max']);
  assert.equal(row.multimodal, true);
  assert.equal(row.isReasoning, true);
  assert.equal(row.enabled, true);
  assert.equal(row.status, 'active');
  assert.equal(row.freeUntil, supplements.HUNGERG_FREE_UNTIL_MS);
});

test('思考档位归一化吃补充 meta：max 直认，minimal 收敛到 low', () => {
  const meta = supplements.supplementMetaOf('hmodel');
  assert.ok(meta);
  assert.equal(chat.resolveReasoningEffort({ reasoning_effort: 'max' }, meta), 'max');
  assert.equal(chat.resolveReasoningEffort({ reasoning_effort: 'minimal' }, meta), 'low');
  assert.equal(chat.resolveReasoningEffort({ reasoning_effort: 'max' }, null), 'max');
});

test('过期后：补充行与列表条目都不再自动给出，meta 仍可得', () => {
  const at = supplements.HUNGERG_FREE_UNTIL_MS + 1;
  assert.deepEqual(supplements.supplementRows({ now: at }), []);
  const merged = supplements.mergeSupplementEntries([], { now: at });
  assert.equal(merged.length, 0);
  assert.ok(supplements.supplementMetaOf('hmodel'));
});

test('窗口内：列表条目自动追加，带 catalogSource=supplement 与 freeUntil', () => {
  const merged = supplements.mergeSupplementEntries([], { now: IN_WINDOW() });
  assert.equal(merged.length, 1);
  const e = merged[0];
  assert.equal(e.id, 'qoder/HungerG');
  assert.equal(e.key, 'hmodel');
  assert.equal(e.name, 'HungerG');
  assert.equal(e.catalogSource, 'supplement');
  assert.equal(e.freeUntil, supplements.HUNGERG_FREE_UNTIL_MS);
  assert.equal(e.maxContextWindow, 1000000);
});

test('上游已列出（按 key 或按显示名）时不重复追加；传入数组不被改动', () => {
  const now = { now: IN_WINDOW() };
  const upstream = [{ id: 'qoder/HungerG', name: 'HungerG', status: 'active', catalogSource: 'upstream' }];
  const snapshot = upstream.slice();
  const merged = supplements.mergeSupplementEntries(upstream, now);
  assert.equal(merged.length, 1);
  assert.deepEqual(upstream, snapshot);

  const upstreamByKey = [{ id: 'qoder/hmodel', name: 'hmodel', status: 'active', catalogSource: 'upstream' }];
  assert.equal(supplements.mergeSupplementEntries(upstreamByKey, now).length, 1);

  const other = [{ id: 'qoder/gfmodel', name: 'GLM-5.3-Flash', status: 'active', catalogSource: 'upstream' }];
  assert.equal(supplements.mergeSupplementEntries(other, now).length, 2);
});

test('区域提示：双区可用 → 无提示（选号交给池）；普通模型与空值同样无提示', () => {
  for (const name of ['HungerG', 'hungerg', 'hungerg-free', 'hmodel']) {
    assert.equal(supplements.supplementRegionOf(name), '', name);
  }
  assert.equal(supplements.supplementRegionOf('gfmodel'), '');
  assert.equal(supplements.supplementRegionOf(''), '');
  assert.equal(supplements.supplementRegionOf('qoder/HungerG'), '');
});

test('index.js 三个接线点真的在调用补充模块', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'qoder', 'index.js'), 'utf8');
  assert.ok(src.includes('mergeSupplementEntries('));
  assert.ok(src.includes('supplementMetaOf('));
  assert.ok(src.includes('supplementRegionOf('));
  assert.equal(constants.MODEL_ALIASES.HungerG, 'hmodel');
  assert.equal(constants.MODEL_ALIASES.hungerg, 'hmodel');
  assert.equal(constants.MODEL_ALIASES['hungerg-free'], 'hmodel');
});

test('qoderRows：动态表不含时追加补充行（带活动备注与来源标记）；双区视图都追加', async () => {
  const modelInfo = require('../../src/model-info');
  const auth = require('../../src/qoder/auth');
  const session = require('../../src/qoder/session');
  const origPreferred = auth.preferred;
  const origFindUsable = auth.findUsable;
  const origFetch = session.fetchModels;
  const reset = () => { modelInfo.setQoderModels(null); };
  reset();
  session.fetchModels = async () => ({ ok: true, models: [
    { key: 'gfmodel', name: 'GLM-5.3-Flash', rate: 0.1, contextWindow: 180000, maxInputTokens: 1000000 },
  ] });
  try {
    auth.preferred = () => ({ id: 1, region: 'global' });
    auth.findUsable = () => [{ id: 1, region: 'global', preferred: true }];
    const rows = await modelInfo.qoderRows({ region: 'global' });
    const dyn = rows.filter((r) => r.catalogSource !== 'supplement');
    assert.equal(dyn.length, 1);
    assert.equal(dyn[0].id, 'gfmodel');
    const sup = rows.find((r) => r.catalogSource === 'supplement');
    if (Date.now() < supplements.HUNGERG_FREE_UNTIL_MS) {
      assert.ok(sup, '窗口内补充行要出现在管理端模型页');
      assert.equal(sup.id, 'hmodel');
      assert.equal(sup.prefixed, 'qoder/HungerG');
      assert.equal(sup.rate, 0);
      assert.equal(sup.contextWindow, 1000000);
      assert.ok(sup.note.includes('官方活动模型') && sup.note.includes('2026-11-30'));
    } else {
      assert.equal(sup, undefined, '窗口过期后不再自动追加');
    }

    auth.preferred = () => ({ id: 2, region: 'cn' });
    auth.findUsable = () => [{ id: 2, region: 'cn', preferred: true }];
    const cnRows = await modelInfo.qoderRows({ region: 'cn' });
    const cnSup = cnRows.find((r) => r.catalogSource === 'supplement');
    if (Date.now() < supplements.HUNGERG_FREE_UNTIL_MS) {
      assert.ok(cnSup);
      assert.equal(cnSup.id, 'hmodel');
    } else {
      assert.equal(cnSup, undefined);
    }
  } finally {
    auth.preferred = origPreferred;
    auth.findUsable = origFindUsable;
    session.fetchModels = origFetch;
    reset();
  }
});
