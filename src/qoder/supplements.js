// src/qoder/supplements.js - Qoder 限时活动模型补充（上游 issue #9）
//
// 官方限时活动模型不在动态模型清单里，但上游可按真实 key（hmodel）直接调用。
// 独立于 catalog.js 封装，避免强依赖未合入的目录四级降级改造。
'use strict';

const HUNGERG_FREE_UNTIL_MS = 1796054400000; // 2026-11-30 24:00 (UTC+8)

const SUPPLEMENTS = [
  {
    key: 'hmodel',
    name: 'HungerG',
    aliases: ['HungerG', 'hungerg', 'hungerg-free', 'hungerg_free'],
    // 双区可用（国内版与国际版均提供），不做区域限制，交给账号池正常选号
    region: '',
    row: {
      key: 'hmodel',
      name: 'HungerG',
      prefixed: 'qoder/hmodel',
      status: 'active',
      disabledReason: '',
      enabled: true,
      aliasOf: 'HungerG',
      rate: 0,
      rateOriginal: null,
      contextWindow: 180000,
      contextTiers: [200000, 400000, 1000000],
      maxInputTokens: 1000000,
      isDefault: false,
      isFree: true,
      isNew: true,
      isReasoning: true,
      multimodal: true,
      reasoningEfforts: ['low', 'medium', 'high', 'max'],
      reasoningDefault: '',
      reasoningCanDisable: true,
      promotion: null,
      cheap: true,
      supplement: true,
      freeUntil: HUNGERG_FREE_UNTIL_MS,
      freeUntilText: '2026-11-30 24:00 (UTC+8)',
    },
  },
];

function supplementRows({ includeExpired = false, now = Date.now() } = {}) {
  return SUPPLEMENTS
    .filter((s) => includeExpired || now < HUNGERG_FREE_UNTIL_MS)
    .map((s) => ({ ...s.row }));
}

function supplementMetaOf(keyOrAlias) {
  const bare = String(keyOrAlias || '').trim();
  if (!bare) return null;
  const hit = SUPPLEMENTS.find((s) => s.key === bare || s.aliases.includes(bare));
  return hit ? { ...hit.row } : null;
}

function supplementRegionOf(bareName) {
  const bare = String(bareName || '').trim();
  if (!bare) return '';
  const hit = SUPPLEMENTS.find((s) => s.key === bare || s.aliases.includes(bare));
  return hit ? hit.region : '';
}

function mergeSupplementEntries(entries, { now = Date.now() } = {}) {
  const out = Array.isArray(entries) ? entries.slice() : [];
  if (now >= HUNGERG_FREE_UNTIL_MS) return out;
  const present = new Set();
  for (const e of out) {
    if (!e) continue;
    if (e.key) present.add(String(e.key));
    if (e.id) present.add(String(e.id));
    if (e.name) present.add(String(e.name));
  }
  for (const s of SUPPLEMENTS) {
    if (
      present.has(s.key)
      || present.has(s.name)
      || present.has(`qoder/${s.key}`)
      || present.has(`qoder/${s.name}`)
    ) continue;
    out.push({
      id: `qoder/${s.name}`,
      key: s.key,
      name: s.name,
      contextWindow: s.row.maxInputTokens || null,
      maxContextWindow: s.row.maxInputTokens || null,
      status: 'active',
      catalogSource: 'supplement',
      supplement: true,
      freeUntil: HUNGERG_FREE_UNTIL_MS,
    });
  }
  return out;
}

module.exports = {
  HUNGERG_FREE_UNTIL_MS,
  supplementRows,
  supplementMetaOf,
  supplementRegionOf,
  mergeSupplementEntries,
};
