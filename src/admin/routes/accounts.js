// src/admin/routes/accounts.js - 网页端账号管理（多账号签到 / 抽奖 / 积分）
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const accounts = require('../../accounts');
const web = require('../../dumate-web');
const loginHelper = require('../../login-helper');
const loginBrowser = require('../../login-browser');
const authImport = require('../../auth-import');
const { createZip } = require('../../zip-store');
const { clientIP } = require('../iputil');
const webPool = require('../../web-pool');
const accountPool = require('../../pool').pool;
const taskRunner = require('../../task-runner');
const taskScheduler = require('../../task-scheduler');
const records = require('../../records');
const taskCaps = require('../../task-caps');
const ledger = require('../../checkin-ledger');
const pointsAgg = require('../../points-agg');
// 临期积分快照（FEFO 数据源）：写方在 /web-accounts，读方在 web-pool.js
const expiringSnap = require('../../expiring');
// 余额变动流水（施工包 C）：签到与手动刷新查到的余额都在这里留痕
const balanceHist = require('../../balance-hist');
const { sendJSON } = require('../router');
const { gatewayPort } = require('../data-plane-proxy');

// 登录链接。百度 SSO 的登录页，登录后 cookie 落在 .baidu.com 域，
// 正是调 console/dumate 接口需要的。
const LOGIN_URL = 'https://login.bce.baidu.com/?passport_phone=true&from=dumate&loginScene=dumate&redirect=' +
  encodeURIComponent('https://console.bce.baidu.com/');

// 逐账号的完整明细只放在内存里缓存：额度包常有上百个，写回
// web-accounts.json 会让账号文件无谓膨胀，而它每次账号操作都要读写。
// 磁盘上仍只落 left/total/used 摘要（accounts.js 自己管）。
const DETAIL_CACHE_TTL_MS = 60 * 1000;
const detailCache = new Map();

/**
 * 从上游补回账号的真实昵称与 uid（**幂等，已有昵称时不打上游**）。
 *
 * 为什么需要它：`nickname` 早先只在**浏览器登录**那条路径（`/login/poll`）回填，
 * 而手动粘贴 cookie 添加的账号走 `POST /web-accounts`，那条路径从不写 nickname
 * ——于是这些账号的显示名永久停在 `create()` 生成的占位名「账号 N」，
 * 即使上游明明返回了「张三」。界面上就是「为什么显示账号 1 而不是用户名」。
 *
 * 修法是**自愈而不是一次性迁移**：任何一次触达上游的路径顺手补一次，
 * 已经补过的直接返回，不打上游。这样不用写迁移脚本，老账号也会在
 * 下次签到/刷新状态时自动补上。
 *
 * 只补 `nickname` 与 `uid` 两个**上游权威字段**，不动用户自己填的 `name`
 * ——`name` 是用户可见可改的标签，覆盖它等于替用户做决定。
 *
 * 三层保护，缺一不可（都针对「这是个读路径，不能拖慢主流程」）：
 *   1. **负缓存**：取不到昵称的账号在 TTL 内不重试。桌面凭证失效的账号
 *      永远取不到昵称，没有这层的话每次进仪表盘都要为它白等一次超时。
 *   2. **并发去重**：同一账号的并发请求只打一次上游（仪表盘 + 积分明细
 *      可能同时开火）。
 *   3. **显式超时**：`userInfo` 自身超时 20s，而前端 axios 是 30s——几个
 *      失效账号叠加就能把整页拖垮。这里压到 8s，失败即走负缓存。
 *
 * @returns {Promise<string>} 补到的昵称；取不到时返回已有的（可能为 ''）
 */
const NICK_FAIL_TTL_MS = 10 * 60 * 1000;
const NICK_TIMEOUT_MS = 8000;
// 最近一次补昵称失败的时刻（按账号 id）。TTL 内不重试
const nickFailAt = new Map();
// 正在飞的补昵称请求（按账号 id），并发去重
const nickInflight = new Map();
// 正在飞的签到请求（按账号 id）：点击/一键/自动任务可能并发，只发一次
// POST /points/loginBonus，其余调用复用同一个 Promise（2026-12-17 P0-5）。
const checkinInflight = new Map();

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}

function poolEntries(list) {
  accountPool.reloadIfChanged();
  return list.map((a) => ({
    ...accountPool.status(a.id),
    id: a.id,
    name: accounts.displayName(a),
    enabled: a.enabled,
  }));
}

function readGatewayHealth(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 3000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return resolve(null);
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('error', () => resolve(null));
      res.on('end', () => {
        try {
          const health = JSON.parse(body);
          resolve(health?.service === 'dumate2api' && health.status === 'ok' ? health : null);
        } catch (e) { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

/**
 * 给 /health 补上 accounts_ready / accounts_total。
 *
 * 主网关（9080）的 /health 只报通道级 ready，不报账号数——那是已废弃的
 * 9084（web-gateway.js）专有字段。但界面要显示「可用 N / 共 M」，所以这里
 * 用本地池状态补齐。网关没响应时保持 health 为 null，界面据此显示
 * 「网关未启动」，不会把离线状态伪装成 0 / 0。
 */
function withPoolCounts(health, poolState) {
  const entries = (poolState && poolState.entries) || [];
  const counts = {
    accounts_total: entries.length,
    // 「可用」= 参与轮询且不在冷却（与 web-gateway.js 的 /health 同口径）
    accounts_ready: entries.filter((a) => a.enabled !== false && !a.cooling && a.state !== 'disabled' && a.state !== 'paused').length,
    cooling: entries.filter((a) => a.cooling).length,
  };
  return Object.assign({}, health || {}, counts);
}

async function backfillNickname(account) {
  if (!account) return '';
  if (account.nickname) return account.nickname;
  const id = account.id;
  const failedAt = nickFailAt.get(id);
  if (failedAt && Date.now() - failedAt < NICK_FAIL_TTL_MS) return account.nickname || '';
  const flying = nickInflight.get(id);
  if (flying) return flying;

  const task = (async () => {
    try {
      // 出站代理（E 包收口补点）：与对话同出口；失败走 catch 不影响主流程
      const agent = web.agentFor(account);
      const info = await withTimeout(web.api.userInfo(account.cookie, { agent }), NICK_TIMEOUT_MS);
      if (!info || !info.ok || !info.nickname) {
        nickFailAt.set(id, Date.now());
        return account.nickname || '';
      }
      // 防串号（2026-12-17 P1-2）：user/info 返回的 bceAccountId 与账号记录
      // 已有 uid 不一致时，说明这份 cookie 属于另一个账号——不覆盖昵称/uid，
      // 如实记一笔错误供排查（下次触发再判）。
      // 存量记录的 uid 可能是旧版 userInfo 的 userId（UUID）而非 bceAccountId：
      // 以 cookie 的 bce-login-accountid（与 user/info.bceAccountId 同值）为准，
      // 不一致时把 uid 迁移成权威值；只有 cookie 身份也对不上才判串号。
      const cookieUid = accounts.cookieSummary(account.cookie).account_id;
      const knownUid = cookieUid || account.uid;
      const mismatch = knownUid && info.uid && String(knownUid) !== String(info.uid);
      if (mismatch) {
        nickFailAt.set(id, Date.now());
        try {
          accounts.patchInternal(id, {
            last_error: `cookie 身份不一致（记录 uid=${account.uid}，user/info=${info.uid}）`,
          });
        } catch (e) { /* 标记失败不影响主流程 */ }
        return account.nickname || '';
      }
      // 302 + Set-Cookie 轮换（P1-2）：user/info 合并出新 cookie 时写回账号
      // 记录（update 内的身份校验仍生效：uid 不一致会被拒）。
      if (info.cookie && info.cookie !== account.cookie) {
        try { accounts.update(id, { cookie: info.cookie }); } catch (e) { /* 轮换写回失败不影响补昵称 */ }
      }
      accounts.patchInternal(id, {
        nickname: info.nickname,
        ...(info.uid ? { uid: info.uid } : {}),
      });
      nickFailAt.delete(id);
      return info.nickname;
    } catch (e) {
      // 补昵称失败绝不能影响主流程（签到、查积分都不该因此中断）
      nickFailAt.set(id, Date.now());
      return account.nickname || '';
    } finally {
      nickInflight.delete(id);
    }
  })();
  nickInflight.set(id, task);
  return task;
}

/**
 * 批量补昵称，**只对启用且昵称为空的账号**打上游。
 *
 * 抽出来是因为挂载点不止一处（仪表盘、账号详情、积分明细），
 * 各写一遍必然漏掉某个保护。禁用账号不必补——它不参与任何操作。
 */
async function backfillAll(list) {
  const need = (list || []).filter((a) => a && a.enabled !== false && !a.nickname);
  if (!need.length) return;
  await Promise.all(need.map((a) => backfillNickname(a)));
}

// 服务端自动发放的登录奖励，补记到操作流里。
//
// 为什么需要它：实测 login_bonus 的 granted_at 是当天 00:00:00，服务端按天
// 自动发，不依赖任何签到调用。于是每次点签到都命中 already，「签到成功 +500」
// 这条记录永远不出现——但 500 是真到账了，只是没进操作记录，于是看起来像
// 「签到从来没给过分」。
//
// 数据取自 quota_overview 的额度包本身（真实发放记录），不是估算，
// 也不冒充签到结果：type 记 'grant'、result 记 'auto_login_bonus'，
// 与「本系统主动做的动作」区分开。
async function recordAutoGrant(account, beforeSnapshot) {
  try {
    // 出站代理（E 包收口补点）：配置非法走 catch 返 null（少记一笔，不直连）
    const agent = web.agentFor(account);
    const r = await web.api.quotaOverview(account.cookie, { agent });
    if (!r.ok) return null;

    // 只认今天发的登录奖励：历史包也在 packages 里，全取会把过去每天
    // 都补一遍，造成重复记录
    const dayStart = new Date();
    dayStart.setHours(0, 0, 0, 0);
    const today = dayStart.getTime();
    const pkg = (r.packages || []).find(
      (p) => p.source === 'login_bonus' && p.granted_at && p.granted_at >= today,
    );
    if (!pkg || !(pkg.total > 0)) return null;

    // 先探测再写：同一天可能被点很多次签到（实测一天点过 4 次），
    // 每次都补会刷出一堆重复行，看不出「这天就发了一次」
    if (alreadyRecordedGrant(account.id, pkg.granted_at)) return null;

    const amount = pkg.total;
    const before = beforeSnapshot ? beforeSnapshot.left : null;
    // 发放前余额推不出来（发放发生在我们第一次观测之前），所以只给
    // 发放后的真实余额和金额，不反推 before——编一个 before 出来
    // 就是伪造数据。
    const after = r.left;

    records.append({
      type: 'grant',
      account_id: account.id,
      account: accounts.displayName(account),
      ok: true,
      result: 'auto_login_bonus',
      source: pkg.source,
      // 发放时刻用包自己的 granted_at，不是「我们查到的时刻」：
      // 记录要反映真实发生时间，否则会显示成「点签到才发的」
      granted_at: pkg.granted_at,
      points_delta: amount,
      points_before: null,
      points_after: after,
      note: '服务端自动发放，非本系统触发',
    });
    return { amount, granted_at: pkg.granted_at };
  } catch (e) {
    // 补记录失败不影响签到本身
    return null;
  }
}

// 同一天只补一次：签到可能被点很多次（实测一天点过 4 次），
// 每次都补会刷出一堆重复行，看不出「这天就发了一次」。
function alreadyRecordedGrant(accountId, grantedAt) {
  const { rows } = records.read({ limit: 0, type: 'grant' });
  return rows.some(
    (r) => Number(r.account_id) === Number(accountId) && r.granted_at === grantedAt,
  );
}

// 签到结果写回账号记录。抽出来单独一个函数是因为「一键签到」和
// 「单账号签到」两条路径都要用，且都要在失败时记下原因。
//
// 2026-12-17 P0-5：同一账号的并发签到（手点/一键/自动任务）共享一次调用——
// 两次 loginBonusInfo(false) 同时通过后各发一次 POST 是拿用户账号试错。
function doCheckin(account) {
  const id = account && account.id;
  if (id == null) return doCheckinOnce(account);
  if (checkinInflight.has(id)) return checkinInflight.get(id);
  const task = doCheckinOnce(account).finally(() => {
    if (checkinInflight.get(id) === task) checkinInflight.delete(id);
  });
  checkinInflight.set(id, task);
  return task;
}

async function doCheckinOnce(account) {
  // 出站代理（E 包收口补点）：签到全链路与对话同出口。配置非法直接失败，
  // 绝不静默回退直连（否则代理配置形同虚设）。
  let agent;
  try { agent = web.agentFor(account); } catch (e) {
    return { ok: false, error: e.message };
  }
  // 动作前的积分快照，用于算这次签到带来多少积分变化。
  // 放在最前面取：已签到的分支不需要它，但多取一次的成本远低于
  // 「有的分支有差值、有的没有」造成的记录不一致。
  account._pointsBefore = await records.pointsSnapshot(account.cookie, account);

  const info = await web.api.loginBonusInfo(account.cookie, { agent });
  if (!info.ok) {
    accounts.patchInternal(account.id, {
      last_error: info.error,
      last_login_ok_at: info.expired ? null : account.last_login_ok_at,
    });
    records.append({
      type: 'checkin', account_id: account.id, account: accounts.displayName(account),
      ok: false, result: 'failed', error: info.error,
    });
    return { id: account.id, name: accounts.displayName(account), ok: false, error: info.error, expired: !!info.expired };
  }

  // 已签到就不再打上游：签到接口本身幂等，但重复调用没有意义，
  // 而且会让「今天是否签到成功」这件事难以判断
  if (info.has_issued) {
    accounts.patchInternal(account.id, {
      last_error: '',
      last_login_ok_at: Date.now(),
      checkin: {
        ...account.checkin,
        last_result: 'already',
        total_times: info.total_times,
        sign_in_days: info.sign_in_days,
        month_points: info.month_points,
      },
    });
    // 已签到的分支：这次调用没有触发任何发放，所以不放 delta=0。
    // 0 会被读成「测过了、这次没给分」，而真相是「压根没打发放接口、无从测量」——
    // 与 pointsDelta 的约定一致（测不到返回 null，不返回 0）。
    //
    // 今日的额度通常已经由服务端在 00:00 自动发过（实测 login_bonus 的
    // granted_at 是当天 00:00:00），那份 500 属于「当天早些时候的发放」，
    // 不是这次调用带来的，记到这次头上会把两件事混成一件事。
    const cur = account._pointsBefore ? account._pointsBefore.left : null;
    const ret = {
      id: account.id, name: accounts.displayName(account), ok: true, already: true, info,
      points_delta: null, points_before: cur, points_after: cur,
    };

    // 补一条服务端自动发放的记录：500 确实到账了，只是不由这次调用触发。
    // 放在 already 分支里——签到成功时上游自己会带差额，不需要补。
    const grant = await recordAutoGrant(account, account._pointsBefore);
    if (grant) ret.auto_grant = grant;

    // 余额流水观测（web 键位 = 裸 String(id)）：已签到分支的当前值也是一次
    // 真实观测，基线比对留给 balance-hist
    if (Number.isFinite(cur)) {
      try { balanceHist.observe({ account: String(account.id), channel: 'web', balance: cur, source: 'checkin' }); } catch (e) { /* 记账失败不影响签到 */ }
    }
    records.append({
      type: 'checkin', account_id: account.id, account: accounts.displayName(account),
      ok: true, result: 'already', total_times: info.total_times,
      total_points: info.total_points,
      points_delta: null, points_before: cur, points_after: cur,
    });
    // 签到账本：某天某账号签到了（按月/按年的签到详情用它）。
    // 与 activity.jsonl 不同，这里只记「签成了」，且按天幂等。
    ledger.append({
      channel: 'dumate', account_id: account.id, account: accounts.displayName(account),
      at: Date.now(), source: 'already',
    });
    return ret;
  }

  // 传 account 以便 claimLoginBonus 带该账号的 X-Dumate-Device-Id
  // （issue #30：签到必须用桌面形状头，缺 device 头也仍是旧 web 形状）
  const res = await web.api.claimLoginBonus(account.cookie, { agent, account });
  // 签到前先取一次积分快照，签完再取一次，差值就是这次签到发了多少。
  // 上游不返回金额，只能用余额差值——这是实测真值，不是估算。
  const afterPoints = res.ok ? await records.pointsSnapshot(account.cookie, account) : null;
  const pd = records.pointsDelta(account._pointsBefore, afterPoints);

  // 严格回读（L0NE-6/DuMate-Daily 2026-12-14 v1.1.0 同口径）：
  // claim 只回 HTTP 200/信封 code:0 不代表积分真发了——必须再读 loginBonusInfo，
  // 同时满足 hasIssued=true 且积分有正差额（累计签到 totalPoints 或余额差值
  // 任一可测为正）才算 claimed；读不到/没翻转一律 ok:false 并保留原因，不写账本。
  let ok = !!res.ok;
  let error = res.error || '';
  let verify = null;
  if (ok) {
    verify = await web.api.loginBonusInfo(account.cookie, { agent });
    if (!verify.ok) {
      ok = false;
      error = `签到回读失败，无法确认是否到账：${verify.error || '上游错误'}`;
    } else {
      const bonusDelta = (verify.total_points != null && info.total_points != null)
        ? Number(verify.total_points) - Number(info.total_points)
        : null;
      const quotaDelta = Number(pd.delta);
      const positive = (Number.isFinite(quotaDelta) && quotaDelta > 0)
        || (Number.isFinite(bonusDelta) && bonusDelta > 0);
      if (verify.has_issued !== true) {
        ok = false;
        error = '签到未生效（回读 hasIssued=false）';
      } else if (!positive) {
        ok = false;
        error = '签到回读已签但积分变化未确认（差额不可测或不为正）';
      }
    }
  }
  const fresh = verify && verify.ok ? verify : info;

  accounts.patchInternal(account.id, {
    last_error: ok ? '' : error,
    last_login_ok_at: ok ? Date.now() : account.last_login_ok_at,
    checkin: {
      ...account.checkin,
      last_at: ok ? Date.now() : account.checkin.last_at,
      last_result: ok ? 'claimed' : 'failed',
      total_times: fresh.total_times,
      sign_in_days: fresh.sign_in_days,
      month_points: fresh.month_points,
    },
  });
  records.append({
    type: 'checkin', account_id: account.id, account: accounts.displayName(account),
    ok, result: ok ? 'claimed' : 'failed',
    total_times: fresh.total_times,
    total_points: fresh.total_points,
    points_delta: pd.delta,
    points_before: pd.before,
    points_after: pd.after,
    error: error || '',
  });
  if (ok) {
    ledger.append({
      channel: 'dumate', account_id: account.id, account: accounts.displayName(account),
      at: Date.now(), credits: pd.delta, source: 'claim',
    });
    // 余额流水观测（web 键位 = 裸 String(id)）：签到后的真实余额
    if (Number.isFinite(pd.after)) {
      try { balanceHist.observe({ account: String(account.id), channel: 'web', balance: pd.after, source: 'checkin' }); } catch (e) { /* 记账失败不影响签到 */ }
    }
  }
  return {
    id: account.id, name: accounts.displayName(account), ok, error, info: fresh,
    points_delta: pd.delta, points_before: pd.before, points_after: pd.after,
  };
}

/**
 * 把积分包按到期日聚合成「哪天会损失多少」。
 *
 * 为什么按天而不是逐包：
 *   实测单账号 105 个包、其中 32 个同一天到期。逐包列出来是一屏噪音，
 *   而用户真正要回答的问题是「我哪天会损失多少积分」——按天合并就是那个答案。
 *
 * 窗口取 30 天而不是 7 天：搭子的包**最早也要 25 天后才到期**（实测 47 个包
 * 全落在 15-30 天区间，7 天内一个都没有），照抄 TRAE 的 7 天窗口这里会恒为空。
 * 两个通道的到期节奏不同（TRAE 是签到奖励天天有、搭子是月度包批量发），
 * 窗口必须按各自的分布取，不能共用。
 *
 * 只算 left > 0 的包：已用完的包到期不构成损失，报出来只是噪音。
 *
 * @returns {Array<{date:string, points:number, count:number, sources:string[]}>}
 *   按到期日升序。date 是本地日期 YYYY-MM-DD。
 */
function aggregateExpiring(packages, accountId, days = 30) {
  const now = Date.now();
  const limit = now + days * 86400000;
  const byDay = new Map();
  for (const p of (packages || [])) {
    if (!p || !p.expire_at || !(p.left > 0)) continue;
    if (p.expire_at > limit) continue;
    const d = new Date(p.expire_at);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const cur = byDay.get(key) || { date: key, points: 0, count: 0, sources: new Set(), latest: 0 };
    cur.points += p.left;
    cur.count += 1;
    // 记下这一天的**最晚**到期时刻，用它算「还剩几天」——按当天末尾算会
    // 出现「30 天窗口里显示还剩 31 天」这种自相矛盾的行。
    if (p.expire_at > cur.latest) cur.latest = p.expire_at;
    // 来源名保留原样（login_bonus / growth_plan_2026_bonus 等）——它是判断
    // 「这笔是签到送的还是成长计划发的」的唯一线索
    cur.sources.add(String(p.source || p.package_type || ''));
    byDay.set(key, cur);
  }
  return [...byDay.values()]
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .map((x) => ({
      date: x.date,
      points: Number(x.points.toFixed(4)),
      count: x.count,
      sources: [...x.sources].filter(Boolean),
      daysLeft: Math.max(0, Math.ceil((x.latest - now) / 86400000)),
      // 该日**最晚**到期时刻（毫秒）——前端「≤1 天显示小时」用它，
      // 只有 ceil 后的天数看不出最后一天还剩几小时
      latest: x.latest,
    }));
}


async function createBrowserAccount(cookie, wantName, auditSource, opts = {}) {
  let info = null;
  let infoError = '';
  try {
    info = await web.api.userInfo(cookie, { agent: web.agentFor(null) });
  } catch (e) {
    info = null;
    infoError = e.message;
  }
  if (opts.requireUserInfo && (!info || !info.ok)) {
    throw new Error(
      `百度凭证验证失败：${info?.error || infoError || '上游未返回有效账号信息'}`,
    );
  }
  const name = String(wantName || '').trim() || info?.nickname || '';
  const created = accounts.create({ cookie, name });
  if (info && info.ok) {
    accounts.patchInternal(created.id, {
      uid: info.uid || '',
      nickname: info.nickname || '',
      last_login_ok_at: Date.now(),
      last_error: '',
    });
    // 新账号静默检查一次新用户 7 天免费体验会员（非新号/已领/网络异常均不阻塞加号）
    try {
      const exp = await web.api.claimExperience(cookie, { agent: web.agentFor(null) });
      if (exp && exp.ok && !exp.already) {
        require('../../admin/auth').audit(
          'admin',
          'web_claim_experience',
          accounts.displayName(created),
          `auto reward=${exp.reward_points ?? ''}`,
        );
      }
    } catch (e) { /* 静默忽略，用户仍可在卡片点「领体验会员」重试 */ }
  }
  require('../../admin/auth').audit(
    'admin',
    'web_account_create',
    accounts.displayName(created),
    auditSource,
  );
  const fresh = accounts.getRaw(created.id) || created;
  return accounts.toPublic({
    ...fresh,
    uid: fresh.uid || info?.uid || '',
    nickname: fresh.nickname || info?.nickname || '',
  });
}

const routes = [
  // 回收站四路由（批次十六）：列表/清空/恢复/永久删除。放最前——
  // 字面 /trash 必须先于下方 PATCH/DELETE '/:id' 这类参数路由被匹配到
  ...require('../trash').routesFor('dumate'),
  {
    // Docker/远程部署读不到用户电脑上的桌面端文件。浏览器只负责把两份
    // 文件内容提交过来，解密、域过滤、去重与落库全部在服务器完成。
    method: 'POST',
    path: '/import-desktop-upload',
    handler: ({ res, body }) => {
      const authContent = body && body.authContent;
      let keyBuffer;
      try {
        keyBuffer = authImport.decodeCookieKeyBase64(body && body.cookieKeyBase64);
      } catch (e) {
        keyBuffer = null;
      }
      if (typeof authContent !== 'string' || !authContent) {
        return sendJSON(res, 400, { ok: false, error: '缺少 auth.json 内容' });
      }
      if (!keyBuffer) {
        return sendJSON(res, 400, {
          ok: false,
          error: '.cookie-key 不是合法 Base64，或解码后不是 32 字节',
        });
      }
      const r = authImport.importAuthContentProfiles({ authContent, keyBuffer });
      if (!r.ok) return sendJSON(res, 400, r);
      const wantAll = !!(body && body.all);
      const wantProfile = body && body.profileId != null && body.profileId !== ''
        ? String(body.profileId) : '';
      let targets;
      if (wantAll) {
        targets = r.profiles;
      } else if (wantProfile) {
        const hit = r.profiles.find((p) => p.profileId === wantProfile);
        if (!hit) return sendJSON(res, 404, { ok: false, error: `未找到指定的桌面账号配置（profileId=${wantProfile}）` });
        targets = [hit];
      } else {
        // 当前账号不可用时，不能把用户填写的备注赋给另一个账号。
        if (r.active_profile_id && !r.profiles.some((x) => x.active)) {
          return sendJSON(res, 400, { ok: false, error: '当前激活账号不可导入，请在客户端重新登录后再上传' });
        }
        const p = r.profiles.find((x) => x.active)
          || r.profiles.slice().sort((a, b) => (b.last_login || 0) - (a.last_login || 0))[0]
          || r.profiles[0];
        targets = p ? [p] : [];
      }
      if (!targets.length) return sendJSON(res, 400, { ok: false, error: '没有可导入的桌面端账号 profile' });

      const results = wantAll ? (r.failed || []).map((p) => ({
        ok: false, status: 'failed', profile_id: p.profileId, error: p.error,
      })) : [];
      for (const p of targets) {
        const uid = p.uid || '';
        const nm = (targets.length === 1 && body && body.name ? String(body.name).trim() : '') || p.name_hint || '';
        try {
          const created = accounts.create({ cookie: p.cookie, name: nm, uid });
          // 把桌面 profile 的身份/昵称落进账号记录（旧实现只塞进响应，
          // 下次读库又变回空——昵称与 uid 永远停在占位值）
          const patch = {};
          if (uid && !created.uid) patch.uid = uid;
          if (p.name_hint && !created.nickname) patch.nickname = p.name_hint;
          if (Object.keys(patch).length) accounts.patchInternal(created.id, patch);
          require('../../admin/auth').audit('admin', 'web_account_create', accounts.displayName(created), `via uploaded desktop auth files（${p.cookie_count} 条 cookie）`);
          const fresh = accounts.getRaw(created.id) || created;
          results.push({
            ok: true, status: 'created', profile_id: p.profileId, uid,
            cookie_count: p.cookie_count, skipped_domains: p.skipped_domains,
            account: accounts.toPublic(fresh),
          });
        } catch (e) {
          const isDup = /已存在/.test(e.message);
          results.push({
            ok: false, status: isDup ? 'exists' : 'failed',
            profile_id: p.profileId, uid, name: p.name_hint || '', error: e.message,
          });
        }
      }

      if (!wantAll) {
        const one = results[0];
        if (!one.ok) {
          // 已存在同账号等：409 如实报，不吞（旧前端兼容）
          return sendJSON(res, one.status === 'exists' ? 409 : 400, { ok: false, error: one.error });
        }
        return sendJSON(res, 200, {
          ok: true,
          cookie_count: one.cookie_count,
          skipped_domains: one.skipped_domains,
          account: one.account,
          profile_id: one.profile_id,
          profiles_count: r.profiles.length,
        });
      }
      const createdList = results.filter((x) => x.ok);
      const existsList = results.filter((x) => x.status === 'exists');
      const failedList = results.filter((x) => x.status === 'failed');
      return sendJSON(res, 200, {
        ok: true,
        all: true,
        total: results.length,
        created_count: createdList.length,
        exists_count: existsList.length,
        failed_count: failedList.length,
        accounts: createdList.map((x) => x.account),
        results,
      });
    },
  },
  {
    // 本机助手通过一次性配对码提交登录 Cookie。管理端运行在远程 Docker
    // 时无法读取用户电脑上的浏览器凭证，因此配对码就是这条公开路径的
    // 安全边界：15 分钟 TTL、单次消费和来源 IP 限速。
    method: 'GET',
    path: '/login/helper/download',
    handler: ({ res }) => {
      try {
        const root = path.resolve(__dirname, '..', '..', '..', 'login-helper');
        const names = ['dumate-login-helper.ps1', 'start-login-helper.cmd', 'README.txt'];
        const files = names.map((name) => ({
          name,
          data: fs.readFileSync(path.join(root, name)),
        }));
        const zip = createZip(files);
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': 'attachment; filename="dumate-login-helper.zip"',
          'Content-Length': zip.length,
          'Cache-Control': 'no-store',
        });
        res.end(zip);
      } catch (e) {
        return sendJSON(res, 500, { error: `登录助手包生成失败：${e.message}` });
      }
    },
  },
  {
    // 本机助手没有管理端登录 Cookie，所以此路由必须公开；Cookie 只在
    // 这个请求体里出现，之后由 createBrowserAccount 验证，绝不进入轮询快照。
    method: 'POST',
    path: '/login/helper/submit',
    public: true,
    handler: async ({ res, body, req }) => {
      const cookie = accounts.normalizeCookie(body && body.cookie);
      const claimed = loginHelper.claim(
        body && body.pairing_code,
        cookie,
        { remoteKey: clientIP(req) || req.socket.remoteAddress || '' },
      );
      if (!claimed.ok) {
        return sendJSON(res, claimed.status || 401, { error: claimed.error });
      }
      try {
        const account = await createBrowserAccount(
          claimed.cookie,
          claimed.name,
          'via local login helper',
          { requireUserInfo: true },
        );
        const session = loginHelper.complete(claimed.session_id, account);
        return sendJSON(res, 200, {
          ok: true,
          ...session,
          account,
        });
      } catch (e) {
        loginHelper.fail(claimed.session_id, e.message);
        return sendJSON(res, 409, { ok: false, error: e.message });
      }
    },
  },
  {
    // 生成一次性配对码。真正的百度登录在用户电脑上的 Chrome/Edge 临时
    // 配置里完成，服务器不代理登录页，也不接收百度账号密码或短信验证码。
    method: 'POST',
    path: '/login/start',
    handler: ({ res, body }) => {
      const name = (body && body.name) || '';
      const r = loginHelper.start({ name });
      require('../../admin/auth').audit(
        'admin',
        'web_login_start',
        '',
        'via local login helper',
      );
      return sendJSON(res, 200, r);
    },
  },
  {
    // 只轮询助手会话状态，不返回 Cookie。
    method: 'GET',
    path: '/login/poll',
    handler: ({ res, req }) => {
      const params = new URL(req.url, 'http://localhost').searchParams;
      const sessionId = params.get('session_id');
      const session = sessionId ? loginHelper.getSnapshot(sessionId) : null;
      return sendJSON(res, 200, session || {
        active: false,
        mode: 'helper',
        status: 'idle',
        message: sessionId ? '登录会话不存在或已过期' : '',
      });
    },
  },
  {
    method: 'POST',
    path: '/login/cancel',
    handler: ({ res, body }) => {
      const sessionId = body && body.session_id;
      return sendJSON(res, 200, (sessionId && loginHelper.cancel(sessionId)) || {
        active: false,
        mode: 'helper',
        status: 'cancelled',
        message: '已取消',
      });
    },
  },
  {
    method: 'POST',
    path: '/login/remote/start',
    handler: async ({ res, body }) => {
      const name = (body && body.name) || '';
      const r = await loginBrowser.startRemote({
        name,
        onCookie: (cookie, wantName) => createBrowserAccount(
          cookie,
          wantName,
          'via remote browser window',
          { requireUserInfo: true },
        ),
      });
      if (!r.ok) {
        return sendJSON(res, r.browser_available === false ? 503 : 409, r);
      }
      require('../../admin/auth').audit(
        'admin',
        'web_login_start',
        '',
        'via remote browser window',
      );
      return sendJSON(res, 200, r);
    },
  },
  {
    method: 'GET',
    path: '/login/remote/stream',
    handler: ({ res, req }) => {
      const params = new URL(req.url, 'http://localhost').searchParams;
      const sessionId = params.get('session_id');
      if (!sessionId) {
        return sendJSON(res, 400, { error: '缺少 session_id' });
      }
      const snap = loginBrowser.remoteSnapshot(sessionId);
      if (!snap) {
        return sendJSON(res, 404, { error: '远程浏览器会话不存在或已结束' });
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        ...(res._cors || {}),
      });
      const writeEvent = (event, data) => {
        try {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        } catch (e) { /* 连接已断 */ }
      };
      const unsub = loginBrowser.subscribeRemote(sessionId, writeEvent);
      const keepAlive = setInterval(() => {
        try { res.write(': ping\n\n'); } catch (e) { clearInterval(keepAlive); }
      }, 15000);
      const cleanup = () => {
        clearInterval(keepAlive);
        if (unsub) unsub();
      };
      req.once('close', cleanup);
      res.once('close', cleanup);
    },
  },
  {
    method: 'POST',
    path: '/login/remote/input',
    handler: async ({ res, body }) => {
      const sessionId = body && body.session_id;
      if (!sessionId) return sendJSON(res, 400, { error: '缺少 session_id' });
      const r = await loginBrowser.sendRemoteInput(sessionId, body && body.event);
      return sendJSON(res, r.ok ? 200 : (r.status || 400), r);
    },
  },
  {
    method: 'POST',
    path: '/login/remote/cancel',
    handler: ({ res, body }) => {
      const sessionId = body && body.session_id;
      const r = loginBrowser.cancelRemote(sessionId);
      return sendJSON(res, 200, r || {
        active: false,
        mode: 'remote',
        status: 'cancelled',
        message: '已取消',
      });
    },
  },
  {
    // 手动粘贴入口（保留）：浏览器登录器不可用时（无 Edge/Chrome）的兜底
    method: 'GET',
    path: '/login-url',
    handler: ({ res }) => {
      const browserFound = !!loginBrowser.findBrowser();
      return sendJSON(res, 200, {
        url: loginHelper.LOGIN_URL,
        steps: [
          '点击上方链接打开百度登录页，使用「百度账号」完成登录（勿用云账号/子用户）',
          '登录后确认进入 console.bce.baidu.com（或再打开一次 www.dumate.cn/app）',
          '按 F12 打开开发者工具 → 切换到「网络 (Network)」并刷新页面',
          '点击任意请求 → 在「请求标头 (Request Headers)」复制完整 Cookie 值（勿用控制台 document.cookie，会漏掉 HttpOnly 的 BDUSS）',
        ],
        note: '手动复制容易漏掉 HttpOnly Cookie，推荐优先使用左侧「浏览器登录助手」',
        recommended_mode: 'helper',
        helper_available: true,
        helper_download_url: '/api/admin/web-accounts/login/helper/download',
        remote_browser_available: browserFound,
        browser_available: browserFound && !!loginBrowser.hasDisplay(),
      });
    },
  },
  {
    method: 'GET',
    path: '',
    handler: ({ res }) => sendJSON(res, 200, {
      accounts: accounts.list(),
      login_url: LOGIN_URL,
      file: accounts.filePath(),
    }),
  },
  {
    method: 'POST',
    path: '',
    handler: ({ res, body }) => {
      try {
        const created = accounts.create(body || {});
        require('../../admin/auth').audit('admin', 'web_account_create', accounts.displayName(created));
        return sendJSON(res, 200, created);
      } catch (e) {
        return sendJSON(res, 400, { error: e.message });
      }
    },
  },
  {
    // 验证 cookie 是否可用：调用 user/info，顺便把昵称回填到账号记录
    method: 'POST',
    path: '/verify',
    handler: async ({ res, body }) => {
      const cookie = accounts.normalizeCookie(body && body.cookie);
      if (!cookie) return sendJSON(res, 400, { error: 'cookie 不能为空' });
      // 出站代理（E 包收口补点）：验证时还没有账号，走全局默认代理；
      // 配置非法如实报错，不回退直连
      let r;
      try { r = await web.api.userInfo(cookie, { agent: web.agentFor(null) }); } catch (e) {
        return sendJSON(res, 502, { ok: false, error: e.message });
      }
      // 401 是管理端会话失效的专用信号（前端拦截器据此跳登录页）。这里校验
      // 的是「提交的搭子 Cookie」这一业务凭据，无效时是请求内容问题而不是
      // 管理员未登录——回 400 并把 error/expired 交给弹窗就地展示。
      return sendJSON(res, r.ok ? 200 : 400, r.ok
        ? { ok: true, uid: r.uid, nickname: r.nickname }
        : { ok: false, error: r.error, expired: !!r.expired });
    },
  },
  {
    method: 'PATCH',
    path: '/:id',
    handler: ({ res, body, params }) => {
      try {
        const updated = accounts.update(params[0], body || {});
        if (!updated) return sendJSON(res, 404, { error: '账号不存在' });
        return sendJSON(res, 200, updated);
      } catch (e) {
        return sendJSON(res, 400, { error: e.message });
      }
    },
  },
  {
    method: 'DELETE',
    path: '/:id',
    handler: ({ res, params }) => {
      // 批次十六：删除 = 移入回收站（30 天可恢复）；永久删除走 DELETE /trash/:key
      const r = require('../trash').trashAccount('dumate', params[0]);
      if (!r.ok) return sendJSON(res, 404, { error: r.error });
      require('../../admin/auth').audit('admin', 'web_account_delete', params[0]);
      return sendJSON(res, 200, { ok: true, trashed: true, name: r.name });
    },
  },
  {
    // 单账号签到
    method: 'POST',
    path: '/:id/checkin',
    handler: async ({ res, params }) => {
      const acc = accounts.getRaw(params[0]);
      if (!acc) return sendJSON(res, 404, { error: '账号不存在' });
      const result = await doCheckin(acc);
      require('../../admin/auth').audit('admin', 'web_checkin', accounts.displayName(acc), result.ok ? 'ok' : result.error);
      return sendJSON(res, result.ok ? 200 : 502, result);
    },
  },
  {
    // 一键签到：并发跑所有启用账号，单个失败不影响其余
    method: 'POST',
    path: '/checkin-all',
    handler: async ({ res }) => {
      const targets = accounts.load().accounts.filter((a) => a.enabled);
      if (!targets.length) return sendJSON(res, 200, { results: [], ok_count: 0, fail_count: 0 });
      // 签到记录里要写账号名，先补昵称——否则 activity.jsonl 会冻结占位名
      await backfillAll(targets);
      const results = await Promise.all(targets.map((a) => doCheckin(a)));
      const ok = results.filter((r) => r.ok).length;
      require('../../admin/auth').audit('admin', 'web_checkin_all', '', `${ok}/${results.length}`);
      return sendJSON(res, 200, { results, ok_count: ok, fail_count: results.length - ok });
    },
  },
  {
    // 账号详情：签到信息 + 抽奖状态 + 积分，并发取
    method: 'GET',
    path: '/:id/status',
    handler: async ({ res, params }) => {
      const acc = accounts.getRaw(params[0]);
      if (!acc) return sendJSON(res, 404, { error: '账号不存在' });

      const [bonus, draw, points, tasks] = await Promise.all([
        web.api.loginBonusInfo(acc.cookie, { agent: web.agentFor(acc) }),
        web.api.drawStatus(acc.cookie, { agent: web.agentFor(acc) }),
        web.api.quotaOverview(acc.cookie, { agent: web.agentFor(acc) }),
        web.api.tasks(acc.cookie, { agent: web.agentFor(acc) }),
      ]);

      // 登录态失效是最需要立刻知道的状态，单独置顶
      const expired = [bonus, draw, points].some((r) => r.expired);

      // 顺手回填缓存，列表页不必再单独请求
      accounts.patchInternal(acc.id, {
        last_error: expired ? '登录态已失效' : '',
        checkin: bonus.ok ? {
          ...acc.checkin,
          last_result: bonus.has_issued ? 'already' : acc.checkin.last_result,
          total_times: bonus.total_times,
          sign_in_days: bonus.sign_in_days,
          month_points: bonus.month_points,
        } : acc.checkin,
        lottery: draw.ok ? {
          ...acc.lottery,
          remaining: draw.remaining_draws,
          my_prizes: draw.my_prizes,
        } : acc.lottery,
        points: points.ok ? { left: points.left, total: points.total, used: points.used } : acc.points,
        points_at: points.ok ? Date.now() : acc.points_at,
      });

      return sendJSON(res, 200, {
        id: acc.id,
        name: accounts.displayName(acc),
        expired,
        checkin: bonus.ok ? {
          has_issued: bonus.has_issued,
          total_times: bonus.total_times,
          sign_in_days: bonus.sign_in_days,
          month_points: bonus.month_points,
        } : { error: bonus.error },
        lottery: draw.ok ? {
          remaining_draws: draw.remaining_draws,
          prizes: draw.prizes,
          my_prizes: draw.my_prizes,
          winning_records: draw.winning_records,
        } : { error: draw.error },
        points: points.ok ? {
          left: points.left, total: points.total, used: points.used,
          subscribed: points.subscribed, throttled: points.throttled,
          packages: points.packages,
        } : { error: points.error },
        tasks: tasks.ok ? tasks.tasks : { error: tasks.error },
      });
    },
  },
  {
    // 抽奖。次数由服务端扣减，这里只负责发起并把结果写回。
    method: 'POST',
    path: '/:id/draw',
    handler: async ({ res, params, body }) => {
      const acc = accounts.getRaw(params[0]);
      if (!acc) return sendJSON(res, 404, { error: '账号不存在' });
      const times = Math.max(1, Math.min(10, parseInt((body && body.times) || 1, 10)));

      const results = [];
      for (let i = 0; i < times; i++) {
        // 幂等键必须每次不同：复用会让服务端把后续请求当成重复提交
        const rid = crypto.randomUUID();
        const r = await web.api.draw(acc.cookie, rid, { agent: web.agentFor(acc) });
        results.push(r);
        if (!r.ok) break;
        if (r.remaining_draws !== null && r.remaining_draws <= 0) break;
      }

      const last = results[results.length - 1] || {};
      accounts.patchInternal(acc.id, {
        lottery: {
          ...acc.lottery,
          remaining: last.remaining_draws !== undefined ? last.remaining_draws : acc.lottery.remaining,
          last_at: Date.now(),
          last_result: results.every((r) => r.ok) ? 'ok' : 'failed',
        },
      });
      require('../../admin/auth').audit('admin', 'web_draw', accounts.displayName(acc), `${results.length} 次`);
      return sendJSON(res, 200, {
        results,
        ok_count: results.filter((r) => r.ok).length,
        remaining_draws: last.remaining_draws,
      });
    },
  },
  {
    // 领奖
    method: 'POST',
    path: '/:id/claim-prize',
    handler: async ({ res, params, body }) => {
      const acc = accounts.getRaw(params[0]);
      if (!acc) return sendJSON(res, 404, { error: '账号不存在' });
      const prizeId = body && body.prize_id;
      if (!prizeId) return sendJSON(res, 400, { error: '缺少 prize_id' });
      const r = await web.api.claimPrize(acc.cookie, prizeId, undefined, { agent: web.agentFor(acc) });
      return sendJSON(res, r.ok ? 200 : 502, r);
    },
  },
  {
    method: 'GET',
    path: '/:id/points',
    handler: async ({ res, params }) => {
      const acc = accounts.getRaw(params[0]);
      if (!acc) return sendJSON(res, 404, { error: '账号不存在' });
      const [points, charge, usage] = await Promise.all([
        web.api.quotaOverview(acc.cookie, { agent: web.agentFor(acc) }),
        web.api.chargeRecords(acc.cookie, { agent: web.agentFor(acc) }),
        web.api.usageRecords(acc.cookie, { agent: web.agentFor(acc) }),
      ]);
      if (!points.ok) return sendJSON(res, 502, { error: points.error, expired: !!points.expired });
      return sendJSON(res, 200, {
        ...points,
        charge_records: charge.ok ? charge.records : null,
        usage_records: usage.ok ? usage.records : null,
      });
    },
  },
  {
    // 所有账号的积分明细（并发拉取）。
    // 积分明细页原先只看本地后端那一个账号，但账号管理里可以有多份网页凭证，
    // 每份都能独立查积分——只看一个会漏掉其余账号。
    //
    // 每个账号除余额外还要带完整的派生视图（按来源 / 每日发放 / 临期 /
    // 逐笔），这样前端切换账号时不必再逐账号打一次上游。
    method: 'GET',
    path: '/points-all',
    handler: async ({ res, req }) => {
      const force = /[?&]refresh=1/.test(req.url || '');
      const list = accounts.load().accounts.filter((a) => a.enabled);

      // 回包要带显示名，先补昵称——这条路径也触达上游，没理由不顺手补
      await backfillAll(list);

      const results = await Promise.all(list.map(async (a) => {
        // name 给**解析后的显示名**（占位名会被真实昵称顶掉），
        // nickname 保持原义（上游真实昵称，可能为空）——两个都留着，
        // 前端与操作记录各自按需取用
        const base = { id: a.id, name: accounts.displayName(a), nickname: a.nickname || '' };
        // 明细只缓存在内存里：额度包可能有上百个，写回 web-accounts.json
        // 会让账号文件无谓膨胀。磁盘上仍然只留 left/total/used 摘要。
        const hit = detailCache.get(a.id);
        if (!force && hit && Date.now() - hit.at < DETAIL_CACHE_TTL_MS) {
          // **base 后展开**：缓存里冻着入缓存那一刻的 name，而 base 是本次
          // 刚解析的显示名。反过来写会让 60s 内改好的昵称被旧名盖回去——
          // 仪表盘显示「张三」、积分明细显示「账号 1」。
          return { ...hit.data, ...base, cached: true };
        }

        // 出站代理（E 包收口补点）：配置非法该账号出错误行，其余账号照常
        let agent;
        try { agent = web.agentFor(a); } catch (e) {
          return { ...base, ok: false, error: e.message, expired: false };
        }
        const r = await web.api.quotaOverview(a.cookie, { agent });
        if (!r.ok) {
          accounts.patchInternal(a.id, { last_error: r.error });
          return { ...base, ok: false, error: r.error, expired: !!r.expired };
        }

        const data = {
          ...base,
          ok: true,
          left: r.left,
          total: r.total,
          used: r.used,
          subscribed: r.subscribed,
          throttled: r.throttled,
          // 与本地后端共用同一份聚合，两边口径才不会分叉
          ...pointsAgg.aggregate(r.packages),
        };
        detailCache.set(a.id, { at: Date.now(), data });
        accounts.patchInternal(a.id, {
          points: { left: r.left, total: r.total, used: r.used },
          points_at: Date.now(),
          last_error: '',
        });
        return { ...data, cached: false };
      }));

      const ok = results.filter((r) => r.ok);
      // 汇总口径：失败账号不进合计；**查询成功但读数未知（null）的也不进**，
      // 但要在 partial / unknown_accounts 里如实标出——部分和不能冒充全量
      // （余额 null ≠ 0，review #10）。
      const sumOf = (key) => {
        const vals = ok.map((r) => r[key]).filter((v) => Number.isFinite(v));
        return { sum: vals.reduce((s, v) => s + v, 0), known: vals.length };
      };
      const left = sumOf('left');
      const total = sumOf('total');
      const used = sumOf('used');
      return sendJSON(res, 200, {
        accounts: results,
        totals: {
          accounts: results.length,
          ok_accounts: ok.length,
          left: left.sum,
          total: total.sum,
          used: used.sum,
          // 有余额读数的账号数；少于 ok_accounts 时说明合计是部分和
          known_accounts: left.known,
          unknown_accounts: ok.length - left.known,
          partial: left.known !== ok.length,
        },
      });
    },
  },
  {
    // 任务状态（只读）。列出每个账号的任务与完成情况，不执行任何动作。
    method: 'GET',
    path: '/tasks',
    handler: async ({ res }) => {
      const list = await taskRunner.listTasks();
      return sendJSON(res, 200, {
        accounts: list,
        auto_types: [...taskRunner.AUTO_TYPES],
        // 说明自动化边界，避免「为什么这几个没做」被当成漏跑
        not_automatable: {
          PC_PUSH: '网页端不支持，需在桌面端或移动端完成',
          INVITATION: '需要真人注册',
          INVITED: '需要他人的邀请码',
        },
        runs: taskRunner.recentRuns(50),
      });
    },
  },
  {
    // 任务执行历史（常驻列表用）。与 /tasks 里的 runs 同源，
    // 但独立成一个接口，便于列表单独刷新而不必重算各账号的任务状态。
    method: 'GET',
    path: '/tasks/runs',
    handler: async ({ res, req }) => {
      const limit = Math.min(500, Math.max(1, parseInt((req.url.match(/[?&]limit=(\d+)/) || [])[1] || '100', 10) || 100));
      return sendJSON(res, 200, { limit, rows: taskRunner.recentRuns(limit) });
    },
  },
  {
    // 跑任务：把各账号可自动完成的任务做完（QUERY_INPUT / USE_SKILL）
    method: 'POST',
    path: '/tasks/run',
    handler: async ({ res, body }) => {
      const only = body && body.account_id ? Number(body.account_id) : null;
      let results;
      if (only) {
        const acc = accounts.getRaw(only);
        if (!acc) return sendJSON(res, 404, { error: '账号不存在' });
        results = [await taskRunner.runForAccount(acc)];
      } else {
        results = await taskRunner.runAll();
      }
      const done = results.reduce((s, r) => s + (r.done_count || 0), 0);
      const fail = results.reduce((s, r) => s + (r.fail_count || 0), 0);
      // 账号级异常（如执行器抛错）要透传给界面：runAll 把异常吞进
      // { ok:false, error } 里，不透传的话界面只会显示「没有可自动完成的任务」，
      // 真实原因（代码炸了）被静默吞掉
      const errors = results.filter((r) => r.error && !r.ok).map((r) => `${r.name || r.account_id}: ${r.error}`);
      require('../../admin/auth').audit('admin', 'task_run', '', `完成 ${done}，失败 ${fail}${errors.length ? '，异常 ' + errors.length : ''}`);
      return sendJSON(res, 200, { results, done_count: done, fail_count: fail, errors });
    },
  },
  {
    // 一键抽奖：把所有账号的可用次数抽完（可选自动领奖）
    method: 'POST',
    path: '/draw-all',
    handler: async ({ res, body }) => {
      const autoClaim = !body || body.claim !== false;
      const list = accounts.load().accounts.filter((a) => a.enabled);
      const out = [];

      for (const a of list) {
        // 出站代理（E 包收口补点）：配置非法该账号出错误行，其余账号照常
        let agent;
        try { agent = web.agentFor(a); } catch (e) {
          out.push({ id: a.id, name: accounts.displayName(a), ok: false, error: e.message });
          continue;
        }
        // 活动页闸（P1-6）：显式关闭/不在时间窗直接跳过；状态查不到如实报错
        const page = await web.api.pageStatus(a.cookie, { agent });
        if (!page || !page.ok) {
          out.push({
            id: a.id, name: accounts.displayName(a), ok: false,
            error: `查询活动状态失败：${(page && page.error) || '未知错误'}`,
            expired: !!(page && page.expired),
          });
          continue;
        }
        if (web.pageOpen(page) === false) {
          out.push({
            id: a.id, name: accounts.displayName(a), ok: true, skipped: true, activity_closed: true,
            reason: '活动未开启/不在时间窗', drawn: 0, results: [], claimed: [], won: [], points_delta: null,
          });
          continue;
        }
        const st = await web.api.drawStatus(a.cookie, { agent });
        if (!st.ok) { out.push({ id: a.id, name: accounts.displayName(a), ok: false, error: st.error }); continue; }

        // 抽奖前后的积分快照：抽到积分类奖品会让总量上涨，
        // 差值就是这一轮实际到手的积分。
        const beforePoints = await records.pointsSnapshot(a.cookie, a);

        // 双重闸门（P1-6）：服务端 remaining_draws + 本地每日上限（北京日界，
        // 默认 3 次/账号）。remaining_draws 为 null（上游没报）时只靠本地日上限
        // 兜底，不再把 null 当成 0 提前停抽。上限 20 次防服务端计数异常无限循环。
        const dailyLeft = taskCaps.remaining(a.id, 'draw');
        const beforeRemaining = st.remaining_draws;
        let remaining = st.remaining_draws;
        const draws = [];
        for (let i = 0; i < Math.min(dailyLeft, 20); i++) {
          if (remaining !== null && remaining <= 0) break;
          const r = await web.api.draw(a.cookie, crypto.randomUUID(), { agent });
          draws.push(r);
          if (r.ok) { try { taskCaps.consume(a.id, 'draw'); } catch (e) { /* 计数失败不阻断 */ } }
          if (!r.ok) break;
          if (r.remaining_draws !== null) remaining = r.remaining_draws;
          else if (remaining !== null) remaining = Math.max(0, remaining - 1);
        }

        // 领奖：只有「非 SUCCESS 且需要联系方式」的奖品才需要领。
        // 实测所有积分/会员奖品抽到即 status=SUCCESS，自动到账，无需领取；
        // 之前按 claimed 字段判断（该字段不存在）导致把已完成的当成待领，
        // 逐个去领反而报「参数错误:DrawRecordID」。
        // P1-6：实物/月卡类奖品需要用户本人的联系方式——**只在请求显式给了
        // contact 时才领**，绝不自动填/伪造；没给就标 skipped 如实报告。
        let claimed = [];
        if (autoClaim) {
          const contact = String((body && body.contact) || '').trim();
          const after = await web.api.drawStatus(a.cookie, { agent });
          const pending = (after.ok ? after.my_prizes : []).filter(
            (p) => p.status && p.status !== 'SUCCESS' && p.draw_record_id,
          );
          for (const p of pending.slice(0, 10)) {
            const ptype = String(p.prize_type || '').trim().toUpperCase();
            const needsContact = p.need_contact === true || p.needContact === true
              || (ptype && ptype !== 'POINTS') || /实物/.test(String(p.prize_name || ''));
            if (needsContact && !contact) {
              claimed.push({
                prize: p.prize_name, ok: false, skipped: true,
                error: '实物/权益奖需要联系方式领取（请在请求里传 contact）',
              });
              continue;
            }
            const c = await web.api.claimPrize(a.cookie, p.draw_record_id, needsContact ? contact : undefined, { agent });
            claimed.push({ prize: p.prize_name, ok: c.ok, error: c.error || '' });
          }
        }

        // 抽到的奖品按类型汇总，让界面能直接说「抽到了什么」
        const finalStatus = await web.api.drawStatus(a.cookie, { agent });
        const wonPrizes = [];
        if (finalStatus.ok) {
          const before = new Set((st.my_prizes || []).map((p) => p.draw_record_id));
          for (const p of (finalStatus.my_prizes || [])) {
            if (!before.has(p.draw_record_id)) {
              wonPrizes.push({ name: p.prize_name, type: p.prize_type, value: p.prize_value, status: p.status });
            }
          }
        }

        // 一次抽奖可能连抽多次，按「每次抽到的奖品」逐条记录，
        // 这样记录页能列出具体中了什么而不是只写「抽了 N 次」。
        // 积分变化记在第一条上（整轮的总变化），避免每条都重复同一个数。
        const dp = records.pointsDelta(beforePoints, await records.pointsSnapshot(a.cookie, a));
        for (let i = 0; i < wonPrizes.length; i++) {
          const w = wonPrizes[i];
          records.append({
            type: 'draw', account_id: a.id, account: accounts.displayName(a),
            ok: true, prize: w.name, prize_type: w.type, prize_value: w.value,
            points_delta: i === 0 ? dp.delta : null,
            points_before: i === 0 ? dp.before : null,
            points_after: i === 0 ? dp.after : null,
          });
        }
        if (!wonPrizes.length && draws.length) {
          records.append({
            type: 'draw', account_id: a.id, account: accounts.displayName(a),
            ok: draws.some((d) => d.ok), count: draws.filter((d) => d.ok).length,
            points_delta: dp.delta, points_before: dp.before, points_after: dp.after,
          });
        }

        out.push({
          id: a.id, name: accounts.displayName(a), ok: true,
          before: beforeRemaining,
          drawn: draws.filter((d) => d.ok).length,
          remaining_after: draws.length ? draws[draws.length - 1].remaining_draws : beforeRemaining,
          cap_limited: dailyLeft <= 0 && beforeRemaining !== 0,
          results: draws,
          claimed,
          won: wonPrizes,
          points_delta: dp.delta,
        });
      }

      const total = out.reduce((s, r) => s + (r.drawn || 0), 0);
      require('../../admin/auth').audit('admin', 'draw_all', '', `抽奖 ${total} 次`);
      return sendJSON(res, 200, { results: out, drawn_count: total });
    },
  },
  {
    // 任务轮询开关与状态。间隔的定法（含抖动）写在 rationale 里一并返回，
    // 界面直接展示，避免「这个间隔是怎么来的」只能靠猜。
    method: 'GET',
    path: '/tasks/schedule',
    handler: ({ res }) => sendJSON(res, 200, taskScheduler.snapshot()),
  },
  {
    method: 'POST',
    path: '/tasks/schedule',
    handler: ({ res, body }) => {
      try {
        const r = taskScheduler.configure(body || {});
        require('../../admin/auth').audit('admin', 'task_schedule_config',
          r.enabled ? 'on' : 'off', `${r.minutes} 分钟`);
        return sendJSON(res, 200, r);
      } catch (e) {
        return sendJSON(res, 400, { error: e.message });
      }
    },
  },
  {
    // 立即跑一轮（不等定时器），用于验证配置
    method: 'POST',
    path: '/tasks/poll-now',
    handler: async ({ res }) => {
      const r = await taskScheduler.runOnce('manual');
      return sendJSON(res, 200, r);
    },
  },
  {
    // 操作记录：签到 / 任务 / 抽奖，按时间倒序。
    // 支持按账号、类型、天数过滤，前端用同一份数据出列表和日历两种视图。
    method: 'GET',
    path: '/records',
    handler: ({ res, req }) => {
      const q = (k) => (req.url.match(new RegExp(`[?&]${k}=([^&]*)`)) || [])[1];
      const limit = Math.min(1000, parseInt(q('limit') || '200', 10) || 200);
      const accountId = q('account_id') ? Number(decodeURIComponent(q('account_id'))) : null;
      const type = q('type') ? decodeURIComponent(q('type')) : null;
      const days = Math.min(180, Math.max(1, parseInt(q('days') || '30', 10) || 30));
      const since = Date.now() - days * 86400000;

      const { rows, total } = records.read({ limit, account_id: accountId, type, since });
      const daily = records.dailySummary(days);
      // 历史记录里的 account 是**写入当时冻结的字符串**：改昵称前写的那些行
      // 会永远停在占位名「账号 N」，而签到日历（实时解析）已经显示「张三」
      // ——同一页两个名字。记录本身是既成事实不该改写，但**显示名是账号的
      // 属性**，所以读取时按 account_id 重解析一次。账号已删除时回落到
      // 冻结值（那时它确实只剩这个名字了）。
      const nameOf = (id, fallback) => {
        const raw = accounts.getRaw(id);
        return raw ? accounts.displayName(raw) : (fallback || '');
      };
      for (const r of rows) r.account = nameOf(r.account_id, r.account);
      for (const d of daily) d.account = nameOf(d.account_id, d.account);
      return sendJSON(res, 200, {
        rows,
        total,
        days,
        // 日历视图要的按天聚合
        daily,
        // 记录类型与含义，前端据此渲染标签，避免各处自己硬编码
        types: {
          checkin: '签到',
          task: '任务',
          draw: '抽奖',
          // 服务端自动发放，不是本系统触发的动作，单独一类
          grant: '自动发放',
        },
      });
    },
  },
  {
    // 各账号的签到日历（直接取上游的 sign_in_days，不受本地记录起点限制）
    method: 'GET',
    path: '/checkin-calendar',
    handler: async ({ res, req }) => {
      const months = Math.min(6, Math.max(1, parseInt((req.url.match(/[?&]months=(\d+)/) || [])[1] || '1', 10)));
      const list = accounts.load().accounts.filter((a) => a.enabled);
      const out = [];

      for (const a of list) {
        // 出站代理（E 包收口补点）：配置非法该账号出错误行，其余账号照常
        let agent;
        try { agent = web.agentFor(a); } catch (e) {
          out.push({ account_id: a.id, name: accounts.displayName(a), ok: false, error: e.message });
          continue;
        }
        const info = await web.api.loginBonusInfo(a.cookie, { agent });
        out.push({
          account_id: a.id,
          name: accounts.displayName(a),
          nickname: a.nickname || '',
          ok: info.ok,
          error: info.ok ? '' : info.error,
          has_issued_today: info.ok ? info.has_issued : null,
          total_times: info.ok ? info.total_times : null,
          // 上游返回的是「哪些天签过」，这是权威数据；
          // 本地记录只能回答「我什么时候去点的」，两者互补
          sign_in_days: info.ok ? (info.sign_in_days || []) : [],
        });
      }
      return sendJSON(res, 200, { accounts: out, months });
    },
  },
  {
    // 仪表盘聚合：一次给全所有账号的关键指标，避免前端为每个账号发多次请求。
    //
    // 只聚合我们真实拥有的数据。参考实现里的「连败降权」「Redis 模式」
    // 在这套系统里没有对应机制（池是轮询 + 冷却，没有降权，也不用 Redis），
    // 所以不编造这两个字段——界面上缺一个格子好过填一个假数字。
    method: 'GET',
    path: '/dashboard',
    handler: async ({ res }) => {
      const list = accounts.load().accounts;
      const port = gatewayPort(process.env.DUMATE_ADMIN_GATEWAY_PORT);

      // 先补昵称再算指标：下面各处（健康快照、即将过期明细）都要用显示名，
      // 补完这一轮后续全部拿到真实昵称。**只对启用且昵称为空的账号**打上游，
      // 失败走负缓存——见 backfillAll 的注释。
      await backfillAll(list);

      const gw = await readGatewayHealth(port);

      // 每个账号的积分与订阅到期，用于健康快照。
      // 用缓存优先：仪表盘是高频页面，不必每次都为每个账号打一次上游。
      //
      // 顺路把**积分包的到期分布**算出来（顶部「即将过期」卡与明细表要用）。
      // 上游 packages 里每个包都带 left 与 expire_at，但原实现只挑了
      // subscription 的到期日，包维度整个丢了——于是答不出「哪些积分快作废」。
      //
      // **按天聚合而不是逐包列**：实测搭子单账号有 105 个包、其中 32 个同一天
      // 到期，逐包列出来是一屏噪音；按天合并后是几行，一眼看得出「哪天要损失多少」。
      const detail = await Promise.all(list.map(async (a) => {
        const cachedFresh = a.points && a.points_at && Date.now() - a.points_at < 60_000;
        if (cachedFresh && a.points.expire_at) {
          return {
            id: a.id, points: a.points, expire_at: a.points.expire_at,
            expiring: a.points.expiring || [], cached: true,
          };
        }
        // 出站代理（E 包收口补点）：配置非法该账号出错误行，其余账号照常
        let agent;
        try { agent = web.agentFor(a); } catch (e) {
          return {
            id: a.id, points: a.points || null,
            expire_at: a.points ? a.points.expire_at : null,
            expiring: (a.points && a.points.expiring) || [],
            error: e.message,
          };
        }
        const r = await web.api.quotaOverview(a.cookie, { agent });
        if (!r.ok) {
          return {
            id: a.id, points: a.points || null,
            expire_at: a.points ? a.points.expire_at : null,
            expiring: (a.points && a.points.expiring) || [],
            error: r.error,
          };
        }
        const sub = (r.packages || []).find((p) => p.kind === 'subscription' && p.expire_at);
        const summary = {
          left: r.left, total: r.total, used: r.used,
          expire_at: sub ? sub.expire_at : null,
          subscribed: r.subscribed,
          expiring: aggregateExpiring(r.packages, a.id),
        };
        accounts.patchInternal(a.id, { points: summary, points_at: Date.now(), last_error: '' });
        return { id: a.id, points: summary, expire_at: summary.expire_at, expiring: summary.expiring };
      }));

      const byId = new Map(detail.map((d) => [d.id, d]));
      const now = Date.now();

      const enriched = list.map((a) => {
        const d = byId.get(a.id) || {};
        const p = d.points || {};
        const daysLeft = d.expire_at ? Math.ceil((d.expire_at - now) / 86400000) : null;
        return {
          id: a.id,
          name: accounts.displayName(a),
          nickname: a.nickname || '',
          enabled: a.enabled,
          points: p.left !== undefined ? p.left : null,
          points_total: p.total !== undefined ? p.total : null,
          subscribed: !!p.subscribed,
          // 会员剩余天数：参考图的健康条用它当「寿命」
          days_left: daysLeft,
          // 账号存活天数（从 created_at 算到今天）。与 days_left 是两回事——
          // 那个是订阅有效期，这是账号用了多久。没有 created_at 就 null
          days_alive: a.created_at ? Math.floor((now - a.created_at) / 86400000) : null,
          expire_at: d.expire_at || null,
          checkin_result: (a.checkin && a.checkin.last_result) || '',
          last_error: a.last_error || '',
        };
      });

      const enabled = enriched.filter((a) => a.enabled);
      const withPoints = enabled.filter((a) => a.points !== null);
      // 低余额阈值：低于 200 视为需要注意（与参考图口径一致）
      const lowPoints = withPoints.filter((a) => a.points < 200).length;
      const expiringSoon = enabled.filter((a) => a.days_left !== null && a.days_left <= 7).length;

      // 即将过期的积分（按账号 × 到期日摊平，供仪表盘明细表）。
      // 与上面的 expiring_soon 不是一回事：那个数的是**账号订阅**快到期，
      // 这个是**积分包**快作废。两者都叫「即将过期」但含义不同，
      // 界面上要分开写，否则会把「订阅要续费」误读成「积分要没了」。
      const expiringPoints = [];
      for (const a of enriched) {
        const d = byId.get(a.id) || {};
        for (const x of (d.expiring || [])) {
          expiringPoints.push({
            account: accounts.displayName(a),
            accountId: a.id,
            date: x.date,
            points: x.points,
            count: x.count,
            sources: x.sources,
            daysLeft: x.daysLeft,
            // 最晚到期时刻（前端 ≤1 天显示小时用它）——这里是**重新映射**
            // 字段，不加 latest 前端就拿不到（2026-11-01）
            latest: x.latest,
          });
        }
      }
      expiringPoints.sort((x, y) => (x.date < y.date ? -1 : 1));

      // 临期快照（FEFO 数据源）：网关选号读它优先消耗临期积分。这里本就在
      // 拉额度概览，顺手落盘；快照陈旧时网关自动退回普通轮询，可用性
      // 不依赖这份数据（src/expiring.js）。按账号取最早到期日（latest）。
      // 概览失败的账号走 keepIds 保留旧条目——「查不到」不等于「无临期」
      const fefoMin = new Map();
      for (const x of expiringPoints) {
        const p = fefoMin.get(x.accountId);
        if (p == null || x.latest < p) fefoMin.set(x.accountId, x.latest);
      }
      expiringSnap.update('dumate',
        [...fefoMin].map(([accountId, nearest]) => ({ accountId, nearest })),
        { keepIds: [...byId.values()].filter((d) => d.error).map((d) => d.id) });

      return sendJSON(res, 200, {
        // 顶部卡片
        summary: {
          total: enriched.length,
          enabled: enabled.length,
          disabled: enriched.length - enabled.length,
          // 「有效期内」= 有凭证且订阅未过期
          valid: enabled.filter((a) => a.days_left === null || a.days_left > 0).length,
          expiring_soon: expiringSoon,
          low_points: lowPoints,
          // 已知余额的账号数：全部查不到时 points_left 只是空和 0，不能当「余额为零」显示
          points_known: withPoints.length,
          points_unknown: enabled.length - withPoints.length,
          points_left: withPoints.reduce((s, a) => s + (a.points || 0), 0),
          points_total: withPoints.reduce((s, a) => s + (a.points_total || 0), 0),
          // 30 天内会作废的积分合计（与 expiring_soon 的账号数分开报）
          expiring_points: Number(expiringPoints.reduce((s, x) => s + x.points, 0).toFixed(4)),
          expiring_days: 30,
        },
        // FEFO 快照的新鲜度（排障用：网关有没有在按临期优先选号）
        fefo: expiringSnap.info('dumate'),
        // 即将过期的积分明细（账号 × 到期日）。空数组 = 30 天内无损失
        expiring_points_rows: expiringPoints,
        // 上游/池状态
        upstream: (() => {
          // 主网关的 /health 不报账号数，用本地池状态补；
          // 网关未启动时这些数字没有意义，如实标 null 而不是填 0。
          const ps = { entries: poolEntries(list) };
          const h = withPoolCounts(gw, ps);
          return {
            gateway_online: !!gw,
            gateway_port: port,
            accounts_total: gw ? h.accounts_total : null,
            accounts_ready: gw ? h.accounts_ready : null,
            cooling: gw ? (ps.entries || []).filter((x) => x.cooling).length : null,
          };
        })(),
        accounts: enriched,
      });
    },
  },
  {
    // 账号池运维端点（GAP F6a,随施工包 A）。惩罚态落在 data/pool-state.json
    // （src/pool.js,跨进程共享）:这里的动作立即写盘,网关进程 5s 防抖落盘前会
    // 按记录级 rev（锁内单调版本号）吸纳本进程的更新,不会被覆盖。
    //
    // 动作语义:
    //   freeze  冻结（hard 冷却,余额恢复可解冻）
    //   revive  复活:清禁用+暂停+全部冷却+熔断+防误杀计数
    //   pause   暂停选号（不动惩罚域,保活/签到照常）
    //   resume  解除暂停
    //   balance 手动余额刷新:快照写入 + 余额>0 解冻硬冷却（签到→解冻闭环的
    //           手动等价,B 包把这条链路自动化）
    method: 'POST',
    path: '/pool/:id/freeze',
    handler: ({ res, params, body }) => {
      const acc = accounts.getRaw(params[0]);
      if (!acc) return sendJSON(res, 404, { error: '账号不存在' });
      const b = body || {};
      const ms = Number(b.ms != null ? b.ms : (Number(b.minutes) || 0) * 60000);
      if (!Number.isFinite(ms) || ms <= 0) return sendJSON(res, 400, { error: '缺少冻结时长（ms 或 minutes）' });
      accountPool.freeze(acc.id, ms, String(b.reason || '人工冻结'));
      require('../../admin/auth').audit('admin', 'pool_freeze', accounts.displayName(acc),
        `${Math.round(ms / 60000)} 分钟 ${b.reason || ''}`);
      return sendJSON(res, 200, { ok: true, state: accountPool.status(acc.id) });
    },
  },
  {
    method: 'POST',
    path: '/pool/:id/revive',
    handler: ({ res, params }) => {
      const acc = accounts.getRaw(params[0]);
      if (!acc) return sendJSON(res, 404, { error: '账号不存在' });
      accountPool.revive(acc.id);
      require('../../admin/auth').audit('admin', 'pool_revive', accounts.displayName(acc));
      return sendJSON(res, 200, { ok: true, state: accountPool.status(acc.id) });
    },
  },
  {
    method: 'POST',
    path: '/pool/:id/pause',
    handler: ({ res, params }) => {
      const acc = accounts.getRaw(params[0]);
      if (!acc) return sendJSON(res, 404, { error: '账号不存在' });
      accountPool.pause(acc.id);
      require('../../admin/auth').audit('admin', 'pool_pause', accounts.displayName(acc));
      return sendJSON(res, 200, { ok: true, state: accountPool.status(acc.id) });
    },
  },
  {
    method: 'POST',
    path: '/pool/:id/resume',
    handler: ({ res, params }) => {
      const acc = accounts.getRaw(params[0]);
      if (!acc) return sendJSON(res, 404, { error: '账号不存在' });
      accountPool.resume(acc.id);
      require('../../admin/auth').audit('admin', 'pool_resume', accounts.displayName(acc));
      return sendJSON(res, 200, { ok: true, state: accountPool.status(acc.id) });
    },
  },
  {
    method: 'POST',
    path: '/pool/:id/balance',
    handler: async ({ res, params }) => {
      const acc = accounts.getRaw(params[0]);
      if (!acc) return sendJSON(res, 404, { error: '账号不存在' });
      // 出站代理（E 包收口补点）：手动余额刷新与对话同出口，配置非法如实报 502
      let agent;
      try { agent = web.agentFor(acc); } catch (e) {
        return sendJSON(res, 502, { ok: false, error: e.message });
      }
      const r = await web.api.quotaOverview(acc.cookie, { agent });
      if (!r.ok) return sendJSON(res, 502, { ok: false, error: r.error, expired: !!r.expired });
      accountPool.setCredits(acc.id, r.left, r.total);
      const { unfrozen } = accountPool.reenableIfCredits(acc.id, r.left, r.total);
      // 余额流水观测（C 包挂钩）：手动刷新点，web 键位 = 裸 String(id)
      try { balanceHist.observe({ account: String(acc.id), channel: 'web', balance: r.left, source: 'manual' }); } catch (e) { /* 记账失败不影响刷新 */ }
      // 余额顺手回写账号记录（仪表盘复用现有缓存口径）
      accounts.patchInternal(acc.id, {
        points: { left: r.left, total: r.total, used: r.used },
        points_at: Date.now(),
        last_error: '',
      });
      require('../../admin/auth').audit('admin', 'pool_balance_refresh',
        accounts.displayName(acc), `left=${r.left}${unfrozen ? ',已解冻' : ''}`);
      return sendJSON(res, 200, {
        ok: true, left: r.left, total: r.total, unfrozen,
        state: accountPool.status(acc.id),
      });
    },
  },
  {
    method: 'GET',
    path: '/pool',
    handler: async ({ res }) => {
      const port = gatewayPort(process.env.DUMATE_ADMIN_GATEWAY_PORT);
      const health = await readGatewayHealth(port);
      const all = accounts.load().accounts;
      const poolState = {
        entries: poolEntries(all),
        counts: accountPool.counts(),
      };
      const list = all.map((a) => ({
        id: a.id,
        name: accounts.displayName(a),
        nickname: a.nickname || '',
        enabled: a.enabled,
        last_error: a.last_error || '',
        points: a.points ? a.points.left : null,
        checkin_result: (a.checkin && a.checkin.last_result) || '',
      }));

      return sendJSON(res, 200, {
        gateway_port: port,
        gateway_online: !!health,
        health: health ? withPoolCounts(health, poolState) : null,
        accounts: list,
        pool_state: poolState,
      });
    },
  },
  {
    // 只读限流诊断（2026-12-17 P2-4）：查上游 modelThrottleInfo（模型降级），
    // 不是用户级交互窗口（user_rate_limit_exceeded）——返回体 note 写明。
    // 不喂池、不改账号状态、不消耗积分（只读 GET）。
    method: 'GET',
    path: '/:id/rate-limit',
    handler: async ({ res, params }) => {
      const acc = accounts.getRaw(params[0]);
      if (!acc) return sendJSON(res, 404, { error: '账号不存在' });
      let agent;
      try { agent = web.agentFor(acc); } catch (e) {
        return sendJSON(res, 502, { ok: false, error: e.message });
      }
      const r = await web.api.rateLimitCheck(acc.cookie, { agent });
      if (!r.ok) return sendJSON(res, 502, { ok: false, error: r.error, expired: !!r.expired });
      const poolSt = accountPool.status(acc.id);
      return sendJSON(res, 200, {
        ok: true,
        id: acc.id,
        name: accounts.displayName(acc),
        throttled: r.throttled,
        model_throttle_info: r.model_throttle_info,
        // 本仓池状态（429 软冷却才是真正的用户级限流观测）
        cooling: !!(poolSt && poolSt.cooling),
        cool_kind: (poolSt && poolSt.cool_kind) || '',
        cool_remaining_s: (poolSt && poolSt.cool_remaining_s) || 0,
        note: '上游 rate_limit/check 只回答模型降级（modelThrottleInfo.throttled），不是用户级交互窗口；用户级限流看本仓池的软冷却',
      });
    },
  },
  {
    // 探测某账号能否跑模型（走一次真实的 1-token 调用）
    method: 'POST',
    path: '/:id/probe-model',
    handler: async ({ res, params }) => {
      const acc = accounts.getRaw(params[0]);
      if (!acc) return sendJSON(res, 404, { error: '账号不存在' });
      const r = await webPool.probe(acc.id);
      return sendJSON(res, r.ok ? 200 : 502, r);
    },
  },
  {
    // 手动兑换好友邀请码（INVITED 任务）
    method: 'POST',
    path: '/:id/redeem-invite',
    handler: async ({ res, params, body }) => {
      const acc = accounts.getRaw(params[0]);
      if (!acc) return sendJSON(res, 404, { error: '账号不存在' });
      const code = String((body && (body.invitation_code ?? body.invitationCode ?? body.code)) || '').trim();
      if (!code || code.length > 64) {
        return sendJSON(res, 400, { ok: false, error: '邀请码格式无效' });
      }
      const agent = web.agentFor(acc);
      const before = await records.pointsSnapshot(acc.cookie, acc);
      const r = await web.api.redeemInvitationCode(acc.cookie, code, { agent });
      if (!r.ok) {
        return sendJSON(res, 502, { ok: false, error: r.error || '兑换失败', expired: !!r.expired });
      }
      const after = await records.pointsSnapshot(acc.cookie, acc);
      const pd = records.pointsDelta(before, after);
      require('../../admin/auth').audit(
        'admin',
        'web_redeem_invite',
        accounts.displayName(acc),
        `code=${code}${pd.delta != null ? ` delta=${pd.delta}` : ''}`,
      );
      return sendJSON(res, 200, {
        ok: true,
        code,
        message: r.message || '兑换成功',
        ...pd,
        result: r.result,
      });
    },
  },
  {
    // 领取新用户限时免费体验会员（plan_experience）
    method: 'POST',
    path: '/:id/claim-experience',
    handler: async ({ res, params }) => {
      const acc = accounts.getRaw(params[0]);
      if (!acc) return sendJSON(res, 404, { error: '账号不存在' });
      const agent = web.agentFor(acc);
      const before = await records.pointsSnapshot(acc.cookie, acc);
      const r = await web.api.claimExperience(acc.cookie, { agent });
      if (!r.ok) {
        if (r.ineligible) {
          return sendJSON(res, 200, { ok: false, ineligible: true, error: r.error });
        }
        return sendJSON(res, 502, { ok: false, error: r.error || '领取失败', expired: !!r.expired });
      }
      const after = await records.pointsSnapshot(acc.cookie, acc);
      const pd = records.pointsDelta(before, after);
      if (!r.already) {
        require('../../admin/auth').audit(
          'admin',
          'web_claim_experience',
          accounts.displayName(acc),
          `manual reward=${r.reward_points ?? ''}${pd.delta != null ? ` delta=${pd.delta}` : ''}`,
        );
      }
      return sendJSON(res, 200, {
        ok: true,
        already: !!r.already,
        reward_points: r.reward_points ?? null,
        message: r.message || '已领取',
        ...pd,
      });
    },
  },
];

module.exports = { routes, LOGIN_URL, doCheckin };
