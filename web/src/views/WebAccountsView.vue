<template>
  <div class="page">
    <!-- ============ TRAE Work：凭证自持，多账号可增删 ============ -->
    <TraeworkAccounts v-if="isTw" />

    <!-- ============ 千问办公：多账号池，凭证自持（可增删、可设主账号） ============ -->
    <QwenworkAccounts v-else-if="isQw" />

    <!-- ============ Qoder：多账号池，凭证自持（device flow，不需要客户端） ============ -->
    <QoderAccounts v-else-if="isQd" />

    <!-- ============ WorkBuddy：第五通道，双区域，登录流程后置期用导入 ============ -->
    <WorkBuddyAccounts v-else-if="isWb" />

    <!-- ============ 百度搭子：原有页面 ============ -->
    <template v-else>
    <PageHeader title="账号管理" sub="网页凭证账号池：签到、抽奖、积分与模型轮询">
      <template #actions>
        <TrashButton channel="dumate" @restored="load" />
        <TableDensitySwitch />
</template>
    </PageHeader>

    <a-alert type="info" show-icon>
      <template #message>百度搭子账号管理</template>
      <template #description>
        <div>签到、抽奖、积分都属于网页端（dumate.baidu.com），与本地代理网关是两套东西。</div>
        <div class="mt-1">
          登录态位于百度域（<code>baidu.com</code>）。浏览器登录使用本机登录助手读取凭证，
          再通过一次性配对码提交给管理端；Docker/远程部署不经过服务器登录代理页。
        </div>
      </template>
    </a-alert>

    <a-card :bordered="false">
      <a-alert v-if="loadError" type="error" show-icon :message="loadError" class="mb-3" />
      <div class="card-head-row">
        <div>
          <span class="section-title">账号列表</span>
          <span class="hint-text ml-2">
            共 {{ accounts.length }} 个 · 启用 {{ enabledCount }} 个
          </span>
        </div>
        <a-space wrap>
          <a-tag v-if="readonly" color="default">viewer 只读</a-tag>
          <!-- load() 只在挂载/切通道/操作后触发：列表本身没有手动刷新入口，
               别处改了状态（如另一台设备登录）这里看不到。补一个与任务卡同款 -->
          <a-button size="small" class="ghost-btn" :loading="loading" @click="refresh">刷 新</a-button>
          <a-button v-if="!readonly" :loading="checkingAll" :disabled="!enabledCount" @click="checkinAll">
            一键签到
          </a-button>
          <AccountTransferCard v-if="!readonly" @imported="load" />
          <a-button v-if="!readonly" type="primary" size="small" @click="openAdd">添加账号</a-button>
        </a-space>
      </div>

      <!-- 三态：首次加载中 / 读取失败（loadError，见页头横幅）/ 真没账号。
           原先「还没有添加账号」在加载与失败窗口都会出现，把「还不知道」
           和「确实没有」混成一件事 -->
      <a-spin v-if="loading && !accounts.length" size="small" />
      <a-empty v-else-if="loadError" :description="`读取账号失败：${loadError}`" />
      <a-empty v-else-if="!accounts.length" :description="readonly ? '还没有添加账号（viewer 无添加权限）' : '还没有添加账号'">
        <a-button v-if="!readonly" type="primary" @click="openAdd">添加第一个账号</a-button>
      </a-empty>

      <a-row v-else :gutter="[16, 16]">
        <!-- 响应式栅格：桌面三列（span 8），≤992px 两列，≤576px 单列。
             原先只写 :span="8"，窄屏下三列各只剩 ~120px，
             账号名/积分/操作按钮全被挤成竖排单字。 -->
        <a-col v-for="a in pageAccounts" :key="a.id" :xs="24" :sm="12" :lg="8" :span="8">
          <a-card size="small" :bordered="true" class="h-full">
            <div class="flex items-start justify-between">
              <div>
                <div class="font-medium">
                  {{ a.name }}
                  <a-tag v-if="!a.enabled" color="default" class="ml-1">已停用</a-tag>
                </div>
                <div class="text-xs text-slate-400 font-mono mt-1">
                  {{ a.cookie_summary.bduss_tail
                    ? `BDUSS …${a.cookie_summary.bduss_tail}`
                    : `会话 …${a.cookie_summary.console_tail || '—'}` }}
                </div>
              </div>
              <a-switch
                :aria-label="`启用 ${a.name}`"
                size="small"
                :checked="a.enabled"
                :loading="toggling[a.id]"
                :disabled="readonly || toggling[a.id]"
                @change="(v: boolean) => toggle(a, v)"
              />
            </div>

            <a-alert
              v-if="a.last_error"
              type="error"
              :message="a.last_error"
              show-icon
              class="mt-2"
              style="padding: 4px 8px"
            />

            <!-- 临期角标（批次二十一）：expiring-snapshot 透出；搭子窗口 30 天 -->
            <div v-if="entryOf(a.id)" class="mt-2">
              <ExpiringTag :entry="entryOf(a.id)" :fresh="expFresh" :preferred="preferredOf(a.id)" :window-days="expWindow" />
            </div>

            <div class="mt-3 grid grid-cols-2 gap-2 text-sm">
              <div>
                <div class="text-xs text-slate-400">今日签到</div>
                <div>
                  <a-tag :color="checkinColor(a.checkin.last_result)">
                    {{ checkinText(a.checkin.last_result) }}
                  </a-tag>
                </div>
              </div>
              <div>
                <div class="text-xs text-slate-400">积分余额</div>
                <div class="num">{{ a.points ? fmt(a.points.left) : '—' }}</div>
              </div>
              <div>
                <div class="text-xs text-slate-400">本月已签</div>
                <div class="num">{{ a.checkin.sign_in_days?.length ?? '—' }} 天</div>
              </div>
              <div>
                <div class="text-xs text-slate-400">抽奖次数</div>
                <div class="num">{{ a.lottery.remaining ?? '—' }}</div>
              </div>
            </div>

            <div class="mt-3 flex flex-wrap gap-1">
              <a-button size="small" :loading="busy[a.id]" @click="refreshStatus(a)">刷新</a-button>
              <a-button v-if="!readonly" size="small" :loading="busy[a.id]" @click="checkin(a)">签到</a-button>
              <a-button v-if="!readonly" size="small" :loading="busy[a.id]" @click="claimExperience(a)">领体验会员</a-button>
              <a-popconfirm v-if="!readonly" title="确定用掉一次抽奖机会？" @confirm="draw(a)">
                <a-button size="small" :loading="busy[a.id]" :disabled="!a.lottery.remaining">抽奖</a-button>
              </a-popconfirm>
              <a-button
                v-if="!readonly"
                size="small"
                type="link"
                :title="a.proxy ? '已配置出站代理，点击修改' : '未配置出站代理，点击设置'"
                @click="openProxy(a)"
              >代理{{ a.proxy ? '（已配置）' : '' }}</a-button>
              <a-button size="small" type="link" @click="openDetail(a)">详情</a-button>
              <a-popconfirm v-if="!readonly" title="删除并移入回收站（30 天内可恢复）？" @confirm="remove(a)">
                <a-button size="small" type="link" danger>删除</a-button>
              </a-popconfirm>
            </div>
          </a-card>
        </a-col>
      </a-row>
      <div v-if="sortedAccounts.length > DEFAULT_PAGE_SIZE" class="mt-3 flex items-center justify-between">
        <span class="text-xs text-slate-400">
          第 {{ safeAccountPage }} / {{ accountPageCount }} 页，共 {{ sortedAccounts.length }} 个账号
        </span>
        <a-pagination
          size="small"
          :current="safeAccountPage"
          :page-size="accountPageSize"
          :page-size-options="PAGE_SIZE_TEXT"
          :total="sortedAccounts.length"
          show-size-changer
          show-quick-jumper
          @change="onAccountPageChange"
        />
      </div>
    </a-card>

    <!-- 任务执行历史不在这里。它和签到/抽奖记录是同一份数据（task-runner
         同时写 task-runs.jsonl 与统一记录流），已并入「积分明细 → 操作流水」。
         本页保留的是**操作台**：账号增删、跑任务、开轮询；记录是结果，
         放在操作台上会让「同一件事」在三个页面各有一个视图。
         跑完的即时反馈由上面的 lastRun 提示条给，历史去积分明细查。 -->

    <a-card title="任务与抽奖" :bordered="false">
      <div class="flex items-center justify-between mb-3 flex-wrap gap-2">
        <span class="text-xs text-slate-500">
          可自动完成：发提示词给模型（QUERY_INPUT）、体验技能（USE_SKILL）。
          其余任务网页端无法自动做。
        </span>
        <a-space wrap>
          <a-button size="small" :loading="loadingTasks" @click="refreshTasks">刷新</a-button>
          <a-button v-if="!readonly" size="small" :loading="runningTasks" @click="runTasks">跑任务</a-button>
          <a-popconfirm
            v-if="!readonly"
            :title="drawableCount ? `用掉 ${drawableCount} 个账号的抽奖次数？抽奖不可撤回。` : '当前没有可用的抽奖次数'"
            :description="drawableCount ? `只影响有剩余次数的 ${drawableCount} 个账号（共 ${accounts.length} 个），抽完即扣。` : '先跑任务赚次数，或检查账号抽奖状态是否已刷新。'"
            @confirm="drawAll"
          >
            <a-button type="primary" size="small" :loading="drawing" :disabled="!drawableCount">一键抽奖</a-button>
          </a-popconfirm>
        </a-space>
      </div>

      <a-alert v-if="tasksErr" type="error" show-icon class="mb-3"
        :message="`任务状态读取失败：${tasksErr}——下方表格是上次成功读取的数据`" />

      <a-alert
        v-if="lastRun"
        :type="lastRun.includes('异常') || lastRun.includes('失败') ? 'warning' : 'success'"
        show-icon
        class="mb-3"
        :message="lastRun"
      >
        <template v-if="taskRunDetail.length" #description>
          <ul class="pl-4 mb-0 text-xs">
            <li v-for="(l, i) in taskRunDetail" :key="i">{{ l }}</li>
          </ul>
        </template>
      </a-alert>

      <a-alert
        v-if="checkinDetail.length"
        :type="checkinDetail.some((l) => l.includes('失败')) ? 'warning' : 'success'"
        show-icon
        class="mb-3"
        message="最近一次批量签到（逐账号）"
      >
        <template #description>
          <ul class="pl-4 mb-0 text-xs">
            <li v-for="(l, i) in checkinDetail" :key="i">{{ l }}</li>
          </ul>
        </template>
      </a-alert>

      <div class="poll-bar flex items-center justify-between mb-3 p-3 rounded flex-wrap gap-2">
        <div>
          <div class="text-sm">
            <span class="font-medium">后台自动轮询</span>
            <a-tag :color="sched?.enabled ? 'green' : 'default'" class="ml-2">
              {{ sched?.enabled ? '已开启' : '已关闭' }}
            </a-tag>
          </div>
          <div class="text-xs text-slate-500 mt-1">
            <template v-if="sched?.enabled && sched.next_run_at">
              下次检查 {{ fmtTime(sched.next_run_at) }} ·
              间隔 {{ sched.minutes }} 分钟（±{{ (sched.jitter_ratio * 100) }}% 抖动）
            </template>
            <template v-else>
              开启后每隔一段时间检查有无可完成任务，自动完成并领取抽奖次数
            </template>
          </div>
        </div>
        <a-space wrap>
          <LabSelect
            label="签到时刻（分）"
            v-model:value="schedMinutes"
            size="small"
            style="width: 110px; max-width: 100%"
            :options="minuteOptions"
            :disabled="readonly"
          />
          <a-switch
            aria-label="启用自动签到排程"
            :checked="sched?.enabled"
            :loading="schedSaving"
            :disabled="readonly"
            @change="toggleSchedule"
          />
        </a-space>
      </div>

      <a-alert
        v-if="sched"
        type="info"
        show-icon
        class="mb-3"
        message="间隔是怎么定的"
      >
        <template #description>
          <ul class="pl-4 mb-0 text-xs">
            <li v-for="(r, i) in sched.rationale" :key="i">{{ r }}</li>
          </ul>
        </template>
      </a-alert>

      <a-table
        :size="tableSize()"
        :loading="loading"
        :pagination="false"
        :data-source="taskAccounts"
        :columns="accountTaskColumns"
        row-key="account_id"
        :sticky="{ offsetHeader: 58 }"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'name'">
            <div>{{ record.name }}</div>
            <div v-if="!record.ok" class="text-xs text-red-600">
              <LongErrorCell :message="record.error || '任务执行失败'" :limit="90" />
            </div>
          </template>
          <template v-else-if="column.key === 'tasks'">
            <div v-for="t in record.tasks" :key="t.task_id" class="text-xs leading-5">
              <span :class="t.done ? 'text-green-700' : 'text-slate-400'" class="inline-flex items-center">
                <CheckCircleOutlined v-if="t.done" />
                <ClockCircleOutlined v-else />
              </span>
              <span class="ml-1">{{ t.title }}</span>
              <a-button
                v-if="!readonly && !t.done && t.task_type === 'INVITED'"
                type="link"
                size="small"
                class="ml-1 h-auto px-1 py-0 text-xs"
                @click="openRedeemModal(record)"
              >
                去兑换（默认 M6Q4UTD）
              </a-button>
              <span
                v-else-if="!t.done"
                class="ml-1 inline-block max-w-full truncate align-middle"
                :title="canAuto(t) ? '可自动' : notAutoReason(t)"
              >
                <a-tag :color="canAuto(t) ? 'blue' : 'default'" class="max-w-full">
                  {{ canAuto(t) ? '可自动' : notAutoReason(t) }}
                </a-tag>
              </span>
            </div>
          </template>
          <template v-else-if="column.key === 'draw'">
            <div class="num">{{ record.draw_remaining ?? '—' }} 次</div>
            <div class="text-xs text-slate-400 num">奖品 {{ record.my_prizes ?? '—' }} 个</div>
          </template>
        </template>
      </a-table>
    </a-card>

    <a-card title="模型网关" :bordered="false">
      <a-alert
        :type="poolErr ? 'error' : pool?.gateway_online ? 'success' : 'warning'"
        show-icon
        class="mb-3"
      >
        <template #message>
          <span v-if="poolErr">读取网关池状态失败：{{ poolErr }}——这不等于网关没启动</span>
          <span v-else-if="pool?.gateway_online">
            模型网关运行中 · 当前入口 {{ adminOrigin }} · 端口 {{ pool.gateway_port }} · 可用账号
            <!-- 网关在线但 health 缺失时如实显示「—」：后端在探测超时等
                 情况下给 null，补 0 会报出一个不存在的「0 / 0」 -->
            <template v-if="pool.health?.accounts_ready != null && pool.health?.accounts_total != null">
              {{ pool.health.accounts_ready }} / {{ pool.health.accounts_total }}
            </template>
            <template v-else>—</template>
          </span>
          <span v-else>
            网关未启动（端口 {{ pool?.gateway_port ?? 9080 }}）
          </span>
        </template>
        <template #description>
          <div v-if="poolErr">点「刷新」重试；下方账号表可能是上次成功读取的数据。</div>
          <div v-else-if="!pool?.gateway_online">
            请在启动管理端时同时启动模型网关，并查看管理端日志中的启动状态。
          </div>
          <div v-else>
            用下面的账号跑模型，多账号自动轮询。客户端把 Base URL 指向
            <code>{{ adminOrigin }}</code> 即可。
          </div>
        </template>
      </a-alert>

      <a-table
        :size="tableSize()"
        :pagination="false"
        :data-source="pool?.accounts ?? []"
        :columns="poolColumns"
        row-key="id"
        :sticky="{ offsetHeader: 58 }"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'name'">
            <div>{{ record.name }}</div>
            <div v-if="record.last_error" class="text-xs text-red-600">
              {{ record.last_error }}
            </div>
          </template>
          <template v-else-if="column.key === 'enabled'">
            <a-tag :color="record.enabled ? 'green' : 'default'">
              {{ record.enabled ? '参与轮询' : '已排除' }}
            </a-tag>
          </template>
          <template v-else-if="column.key === 'points'">
            <span class="num">{{ record.points !== null ? fmt(record.points) : '—' }}</span>
          </template>
          <template v-else-if="column.key === 'action'">
            <!-- 测试会真实打一次模型（消耗积分），viewer 不给入口 -->
            <a-button
              v-if="!readonly"
              type="link"
              size="small"
              :loading="probing[record.id]"
              @click="probeModel(record)"
            >
              测试
            </a-button>
            <a-button
              v-if="!readonly"
              type="link"
              size="small"
              :loading="rateChecking[record.id]"
              @click="checkRateLimit(record)"
            >
              限流诊断
            </a-button>
          </template>
        </template>
      </a-table>
    </a-card>

    <!-- 添加账号 -->
    <a-modal
      v-model:open="addOpen"
      title="添加账号"
      :footer="null"
      :width="addMode === 'remote' ? 'min(94vw, 880px)' : 'min(92vw, 680px)'"
      @cancel="cancelAddDialog"
    >
      <a-tabs v-model:activeKey="addMode">
        <a-tab-pane key="remote" tab="远程浏览器（免下载）">
          <a-alert type="info" show-icon class="mb-3">
            <template #message>服务端启动真实浏览器窗口，在当前页面直接扫码或短信登录</template>
            <template #description>
              无需下载脚本或安装插件。点击启动后，管理端会拉起真实 Chromium 打开百度登录页并把画面实时传回这里，登录完成自动提取凭证并入库。
            </template>
          </a-alert>

          <div v-if="!remoteSession || remoteSession.status === 'idle' || remoteSession.status === 'failed' || remoteSession.status === 'cancelled'">
            <a-form layout="vertical">
              <a-form-item label="备注名称（可选）">
                <a-input v-model:value="form.name" placeholder="留空则用账号昵称" />
              </a-form-item>
            </a-form>
            <a-alert
              v-if="remoteSession && remoteSession.status === 'failed'"
              type="error"
              show-icon
              class="mb-3"
              :message="remoteSession.message || '远程浏览器登录失败'"
            />
            <a-alert
              v-else-if="!remoteBrowserAvailable"
              type="warning"
              show-icon
              class="mb-3"
              message="当前服务端环境未检测到 Chromium，若启动失败请重建最新 Docker 镜像或使用「本机登录助手」"
            />
            <a-button type="primary" :loading="remoteStarting" @click="startRemoteBrowser">
              启动远程浏览器登录
            </a-button>
          </div>

          <div v-else>
            <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
              <a-alert
                class="flex-1"
                :type="remoteSession.status === 'saved' ? 'success' : remoteSession.status === 'saving' ? 'info' : 'info'"
                show-icon
                :message="remoteSession.message || '请在下方窗口内完成百度登录'"
              />
              <a-space>
                <a-tooltip title="后退">
                  <a-button size="small" :disabled="remoteSession.status !== 'waiting'" @click="sendRemoteAction('back')">
                    <template #icon><ArrowLeftOutlined /></template>
                  </a-button>
                </a-tooltip>
                <a-tooltip title="刷新登录页">
                  <a-button size="small" :disabled="remoteSession.status !== 'waiting'" @click="sendRemoteAction('reload')">
                    <template #icon><ReloadOutlined /></template>
                  </a-button>
                </a-tooltip>
                <a-button size="small" danger :disabled="remoteSession.status === 'saved'" @click="cancelRemoteBrowser">
                  关闭窗口
                </a-button>
              </a-space>
            </div>

            <div
              ref="remoteViewportEl"
              tabindex="0"
              class="relative w-full overflow-hidden rounded border border-slate-300 bg-slate-100 outline-none focus:border-blue-500"
              :style="{ aspectRatio: `${remoteWidth} / ${remoteHeight}` }"
              @mousedown="onRemoteMouse('mousePressed', $event)"
              @mouseup="onRemoteMouse('mouseReleased', $event)"
              @mousemove="onRemoteMouseMove($event)"
              @wheel="onRemoteWheel($event)"
              @keydown="onRemoteKey('keyDown', $event)"
              @keyup="onRemoteKey('keyUp', $event)"
              @compositionend="onRemoteCompositionEnd($event)"
              @paste="onRemotePaste($event)"
              @contextmenu.prevent
            >
              <img
                v-if="remoteFrameUrl"
                :src="remoteFrameUrl"
                alt="远程登录窗口"
                class="block h-full w-full select-none object-contain"
                draggable="false"
              />
              <div v-else class="flex h-full w-full items-center justify-center text-sm text-slate-500">
                正在加载百度登录页画面…
              </div>
            </div>

            <div class="mt-2 flex items-center gap-2">
              <a-input
                v-model:value="remoteTextInput"
                size="small"
                placeholder="也可先点中页面输入框，再在这里输入或粘贴手机号/验证码后点发送"
                :disabled="remoteSession.status !== 'waiting'"
                @pressEnter="sendRemoteText"
              />
              <a-button size="small" type="primary" :disabled="remoteSession.status !== 'waiting' || !remoteTextInput" @click="sendRemoteText">
                发送文本
              </a-button>
            </div>
          </div>
        </a-tab-pane>

        <a-tab-pane key="helper" tab="浏览器登录助手">
          <a-alert type="info" show-icon class="mb-3">
            <template #message>
              使用本机 Chrome / Edge 登录百度
            </template>
            <template #description>
              <div>
                下载并解压登录助手，在 Windows 本机运行。助手会打开独立浏览器窗口，
                登录完成后读取百度 Cookie，并通过一次性配对码提交给当前管理端。
              </div>
              <div class="mt-2">
                管理端地址
                <code class="ml-1">{{ adminOrigin }}</code>
                <a-tooltip title="复制管理端地址">
                  <a-button type="text" size="small" @click="copyText(adminOrigin, '管理端地址')">
                    <template #icon><CopyOutlined /></template>
                  </a-button>
                </a-tooltip>
              </div>
              <div class="mt-1">
                <a :href="helperDownloadUrl || '/api/admin/web-accounts/login/helper/download'">
                  <DownloadOutlined class="mr-1" />下载本机登录助手
                </a>
                <span class="ml-2 text-xs text-slate-500">
                  Windows 10/11，需已安装 Chrome 或 Edge
                </span>
              </div>
            </template>
          </a-alert>

          <a-form layout="vertical">
            <a-form-item label="备注名称（可选）">
              <a-input v-model:value="form.name" aria-label="备注名称" placeholder="留空则用账号昵称" />
            </a-form-item>
          </a-form>

          <div v-if="pairingCode" class="mb-3 rounded border border-slate-200 bg-slate-50 px-3 py-2">
            <div class="mb-1 text-xs text-slate-500">一次性配对码（15 分钟内有效）</div>
            <div class="flex items-center justify-between gap-3">
              <code class="select-all font-mono text-base font-semibold tracking-wide">{{ pairingCode }}</code>
              <a-tooltip title="复制配对码">
                <a-button size="small" @click="copyText(pairingCode, '配对码')">
                  <template #icon><CopyOutlined /></template>
                </a-button>
              </a-tooltip>
            </div>
          </div>

          <div v-if="loginSession && loginSession.status !== 'idle'" class="mb-3">
            <a-alert
              :type="loginAlertType"
              show-icon
              :message="loginAlertText"
            />
          </div>

          <a-space>
            <a-button
              type="primary"
              :loading="loginSession?.status === 'waiting'"
              :disabled="loginSession?.status === 'waiting'"
              @click="startBrowserLogin"
            >
              {{ loginSession?.status === 'waiting' ? '等待登录助手提交…' : '生成配对码并等待' }}
            </a-button>
            <a-button
              v-if="loginSession?.status === 'waiting'"
              :loading="canceling"
              :disabled="canceling"
              @click="cancelBrowserLogin"
            >
              取消
            </a-button>
          </a-space>
          <div v-if="loginInfoErr" class="text-xs text-red-600 mt-2">
            登录助手信息读取失败：{{ loginInfoErr }}
          </div>
        </a-tab-pane>

        <a-tab-pane key="manual" tab="手动粘贴">
          <a-alert v-if="loginInfoErr" type="warning" show-icon class="mb-3"
            :message="`登录页信息读取失败：${loginInfoErr}`"
            description="仍可手动在浏览器打开目标站点登录后复制 Cookie；自动登录步骤不可用。" />
          <a-alert v-else type="warning" show-icon class="mb-3">
            <template #message>
              <a :href="loginUrl" target="_blank" rel="noopener">① 点此打开登录页 →</a>
            </template>
            <template #description>
              <ol class="pl-4 mb-0 mt-1 text-xs">
                <li v-for="(s, i) in loginSteps" :key="i">{{ s }}</li>
              </ol>
            </template>
          </a-alert>

          <a-form layout="vertical">
            <a-form-item label="备注名称">
              <a-input v-model:value="form.name" aria-label="备注名称" placeholder="留空则用账号昵称" />
            </a-form-item>
            <a-form-item label="Cookie" required>
              <a-textarea
                v-model:value="form.cookie"
                aria-label="Cookie"
                :rows="5"
                placeholder="从 F12「网络」请求标头复制完整 Cookie 值（勿用 document.cookie）"
              />
            </a-form-item>
            <a-form-item v-if="verifyResult">
              <a-alert
                :type="verifyResult.ok ? 'success' : 'error'"
                :message="verifyResult.ok
                  ? `验证通过：${verifyResult.nickname || verifyResult.uid}`
                  : `验证失败：${verifyResult.error}`"
                show-icon
              />
            </a-form-item>
          </a-form>
          <a-button type="primary" :loading="saving" block @click="saveManual">
            验证并添加
          </a-button>
        </a-tab-pane>

        <a-tab-pane key="desktop" tab="认证文件上传">
          <a-alert type="info" show-icon class="mb-3">
            <template #message>导入 DuMate 桌面客户端的加密登录态</template>
            <template #description>
              文件位置（Windows，DuMate 客户端安装并登录后才有）：
              <div class="font-mono mt-1"><code>%APPDATA%\qianfan-desktop-app\auth.json</code></div>
              <div class="font-mono"><code>%APPDATA%\qianfan-desktop-app\.cookie-key</code></div>
              <div class="mt-1">
                <code>.cookie-key</code> 是隐藏文件；如果资源管理器里看不到，请开启“显示隐藏的项目”。
                可先按 <code>Win+R</code>，输入 <code>%APPDATA%\qianfan-desktop-app</code> 直接打开目录。
                解密在服务器完成，上传内容不会保存。默认只导入当前账号，重复账号按 UID 优先去重。
              </div>
            </template>
          </a-alert>

          <a-form layout="vertical">
            <a-form-item label="备注名称（可选）">
              <a-input v-model:value="form.name" aria-label="备注名称" placeholder="留空则用账号昵称" />
            </a-form-item>
            <a-form-item>
              <a-checkbox v-model:checked="desktopImportAll">
                导入客户端已登录的全部账号（多 profile）
              </a-checkbox>
            </a-form-item>
          </a-form>

          <a-space direction="vertical" style="width: 100%">
            <div class="upload-row">
              <a-upload
                :show-upload-list="false"
                accept=".json,application/json"
                :before-upload="pickDesktopAuth"
              >
                <a-button><UploadOutlined />选择 auth.json</a-button>
              </a-upload>
              <span class="text-xs text-slate-500">
                {{ desktopAuthFileName || '未选择' }}
              </span>
            </div>
            <div class="upload-row">
              <a-upload
                :show-upload-list="false"
                accept=".cookie-key"
                :before-upload="pickDesktopCookieKey"
              >
                <a-button><UploadOutlined />选择 .cookie-key</a-button>
              </a-upload>
              <span class="text-xs text-slate-500">
                {{ desktopCookieKeyName || '未选择' }}
              </span>
            </div>
            <a-button
              type="primary"
              block
              :loading="desktopUploading"
              :disabled="!desktopAuthContent || !desktopCookieKeyBase64"
              @click="importDesktopUpload"
            >
              上传并解析
            </a-button>
          </a-space>

          <div v-if="desktopImportResult" class="text-xs mt-2" :class="desktopImportResult.ok ? 'text-emerald-600' : 'text-red-600'">
            {{ desktopImportResult.text }}
          </div>
        </a-tab-pane>
      </a-tabs>
    </a-modal>

    <!-- 账号详情 -->
    <a-drawer
      v-model:open="detailOpen"
      :title="`账号详情 · ${detail?.name ?? ''}`"
      width="min(640px, calc(100vw - 32px))"
    >
      <a-spin :spinning="detailLoading">
        <a-alert v-if="detailError" type="error" show-icon class="mb-3" :message="detailError"
          description="详情读取失败；关闭抽屉重试，或先刷新账号状态。" />
        <template v-else-if="detail">
          <a-alert
            v-if="detail.expired"
            type="error"
            show-icon
            message="登录态已失效，请删除后重新添加"
            class="mb-3"
          />

          <!-- 三个上游查询各自可能失败且以 200 + {error} 返回。失败时不能继续
               渲染 has_issued/throttled/remaining_draws——那些字段缺省会被读成
               「未签到 / 正常 / 0 次」，把一次读取故障说成结论。 -->
          <a-alert v-if="detail.checkin?.error" type="warning" show-icon class="mb-4"
            :message="`签到数据读取失败：${detail.checkin.error}`" />
          <a-descriptions v-else title="签到" :column="2" size="small" bordered class="mb-4">
            <a-descriptions-item label="今日状态">
              <a-tag :color="detail.checkin.has_issued ? 'green' : 'orange'">
                {{ detail.checkin.has_issued ? '已签到' : '未签到' }}
              </a-tag>
            </a-descriptions-item>
            <a-descriptions-item label="累计签到">
              {{ detail.checkin.total_times ?? '—' }} 次
            </a-descriptions-item>
            <a-descriptions-item label="本月已签">
              {{ detail.checkin.sign_in_days?.length ?? 0 }} 天
            </a-descriptions-item>
            <a-descriptions-item label="本月获得">
              {{ detail.checkin.month_points ?? '—' }} 积分
            </a-descriptions-item>
          </a-descriptions>

          <div v-if="!detail.checkin?.error" class="mb-4">
            <div class="text-sm font-medium mb-2">本月签到日历</div>
            <div class="flex flex-wrap gap-1">
              <a-tag
                v-for="d in monthDays"
                :key="d.day"
                :color="d.signed ? 'green' : 'default'"
                :title="d.day"
              >
                {{ d.label }}
              </a-tag>
            </div>
          </div>

          <a-alert v-if="detail.points?.error" type="warning" show-icon class="mb-4"
            :message="`积分数据读取失败：${detail.points.error}`" />
          <a-descriptions v-else title="积分" :column="2" size="small" bordered class="mb-4">
            <a-descriptions-item label="可用余额">
              <span class="num">{{ detail.points.left ?? '—' }}</span>
            </a-descriptions-item>
            <a-descriptions-item label="累计总量">
              {{ detail.points.total ?? '—' }}
            </a-descriptions-item>
            <a-descriptions-item label="已用">
              {{ detail.points.used ?? '—' }}
            </a-descriptions-item>
            <a-descriptions-item label="限流">
              <a-tag :color="detail.points.throttled ? 'red' : 'green'">
                {{ detail.points.throttled ? '受限' : '正常' }}
              </a-tag>
            </a-descriptions-item>
          </a-descriptions>

          <a-alert v-if="detail.lottery?.error" type="warning" show-icon class="mb-4"
            :message="`抽奖数据读取失败：${detail.lottery.error}`" />
          <a-descriptions v-else title="抽奖" :column="2" size="small" bordered class="mb-4">
            <a-descriptions-item label="剩余次数">
              {{ detail.lottery.remaining_draws ?? 0 }}
            </a-descriptions-item>
            <a-descriptions-item label="我的奖品">
              {{ detail.lottery.my_prizes?.length ?? 0 }} 个
            </a-descriptions-item>
          </a-descriptions>

          <div v-if="!detail.lottery?.error && detail.lottery.prizes?.length" class="mb-4">
            <div class="text-sm font-medium mb-2">奖品池</div>
            <a-table
              :size="tableSize()"
              :pagination="false"
              :data-source="detail.lottery.prizes"
              :columns="prizeColumns"
              row-key="id"
            />
          </div>

          <div v-if="Array.isArray(detail.tasks) && detail.tasks.length" class="mb-4">
            <div class="text-sm font-medium mb-2">任务</div>
            <a-table
              :size="tableSize()"
              :pagination="false"
              :data-source="detail.tasks"
              :columns="taskColumns"
              row-key="task_id"
            >
              <template #bodyCell="{ column, record }">
                <template v-if="column.key === 'done'">
                  <a-tag :color="record.done ? 'green' : 'default'">{{ record.done ? '已完成' : '未完成' }}</a-tag>
                </template>
              </template>
            </a-table>
          </div>
        </template>
      </a-spin>
    </a-drawer>

    <!-- 出站代理编辑（per-account）：留空 = 走全局默认（无全局则直连）。
         后端 normalizeProxyField 归一化，非法 URL 会 400；显示的是脱敏形态
         （带 user:pass 的代理不出明文），重新输入完整地址即可覆盖。 -->
    <a-modal v-model:open="proxyOpen" :title="`出站代理：${proxyTarget?.name || ''}`" :confirm-loading="proxySaving" @ok="saveProxy">
      <a-form layout="vertical">
        <a-form-item
          label="代理地址"
          extra="支持 http/https/socks5，可带 user:pass；留空清除，走全局默认。当前显示为脱敏形态，覆盖请输入完整地址。"
        >
          <a-input
            v-model:value="proxyForm.proxy"
            aria-label="代理地址"
            placeholder="如 http://user:pass@127.0.0.1:7890 或 socks5://127.0.0.1:1080"
          />
        </a-form-item>
      </a-form>
      <div class="text-xs text-slate-400">
        该代理只影响这个账号的出站请求（签到/查余额/模型调用），用于多账号出口 IP 隔离；
        配置非法会在保存时报错，绝不静默回退直连。
      </div>
    </a-modal>

    <!-- 兑换好友邀请码（INVITED 任务） -->
    <a-modal
      v-model:open="redeemOpen"
      :title="`兑换好友邀请码 · ${redeemTarget?.name || ''}`"
      :confirm-loading="redeemSaving"
      ok-text="立即兑换"
      @ok="submitRedeemInvite"
    >
      <a-form layout="vertical">
        <a-form-item label="邀请码" required extra="默认填入 M6Q4UTD，也可手动替换为其他人的邀请码；每个账号仅可兑换一次。">
          <a-input
            v-model:value="redeemCode"
            placeholder="输入好友邀请码"
            @pressEnter="submitRedeemInvite"
          />
        </a-form-item>
        <a-alert v-if="redeemError" type="error" show-icon :message="redeemError" />
      </a-form>
    </a-modal>

    <!-- 会话浏览器：网页端只读查询（会话/项目/connector），与账号管理同源凭证 -->
    <SessionBrowser />

    </template>
  </div>
</template>

<script setup lang="ts">
import { errText } from '@/utils/errText'
import { tableSize } from '@/stores/table'
import TableDensitySwitch from '@/components/TableDensitySwitch.vue'
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import LabSelect from '@/components/LabSelect.vue'
import PageHeader from '@/components/PageHeader.vue'
import TrashButton from '@/components/TrashButton.vue'
import ExpiringTag from '@/components/ExpiringTag.vue'
import LongErrorCell from '@/components/LongErrorCell.vue'
import { useExpiring } from '@/utils/expiringBadge'
import { App } from '@/components/antd'
import {
  ArrowLeftOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  DownloadOutlined,
  ReloadOutlined,
  UploadOutlined,
} from '@ant-design/icons-vue'
import { quietError, clearQuietError } from '@/utils/quietToast'
import client from '@/api/client'
import { channelStore, isTraework, isQwenwork, isQoder, isWorkBuddy } from '@/stores/channel'
import TraeworkAccounts from '@/components/traework/TraeworkAccounts.vue'
import QwenworkAccounts from '@/components/qwenwork/QwenworkAccounts.vue'
import QoderAccounts from '@/components/qoder/QoderAccounts.vue'
import WorkBuddyAccounts from '@/components/workbuddy/WorkBuddyAccounts.vue'
import SessionBrowser from '@/components/SessionBrowser.vue'
import type {
  WebAccount,
  AccountStatus,
  PoolData,
  PoolAccount,
  BrowserLoginSession,
  RemoteBrowserSession,
  LoginUrlInfo,
} from '@/api/webaccounts'
import AccountTransferCard from '@/components/AccountTransferCard.vue'
import { isAdmin } from '@/stores/auth'
import { fmtNum, fmtTime } from '@/utils/format'
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS, pageCount, clampPage, pageSlice } from '@/utils/paging'

// message 走 App.useApp() 的实例（App.vue 已包 <a-app>），静态 import 拿不到上下文
const { message } = App.useApp()

// viewer 是只读角色：服务端对所有写操作一律 403。这里把写按钮藏掉——
// 满屏可点、点了才报错是误导（实测 viewer 视角整页全是可点写按钮）。
// 读操作（刷新/详情/回收站查看）保留。
const readonly = computed(() => !isAdmin.value)

// 三条通道三种账号形态：搭子是网页凭证池、千问与 TRAE 都是凭证自持可增删。
// 后两者的数据由各自的子组件自己拉（字段与搭子不同），这里只做分支。
const isTw = computed(() => isTraework())
const isQw = computed(() => isQwenwork())
const isQd = computed(() => isQoder())
const isWb = computed(() => isWorkBuddy())

const accounts = ref<WebAccount[]>([])
/** load() 原来主请求无 catch：失败只剩 console，页面呈「静默空列表」——
    账号管理是主操作台，横幅明示失败原因 */
const loadError = ref('')
const loading = ref(false)

// 临期角标（批次二十一）：快照通道之一，窗口 30 天（签到积分包天然落在
// 25~30 天区间，窗口必须 ≥30 天才不会恒空）；按紧迫度把临期账号排前面
const { entryOf, preferredOf, loadExpiring, reorder, expFresh, expWindow } = useExpiring('dumate')
const sortedAccounts = computed(() => reorder(accounts.value, (x) => x.id))

// 账号卡片网格分页：几十个账号时一页渲染几百个 a-card + 多个按钮/弹窗，
// 首次加载和切换到本页都会明显卡顿。沿用 utils/paging 的口径
// （全量 → 筛选 → 排序 → 切页），只对超过默认页大小的列表显示分页条。
const accountPageSize = ref<number>(DEFAULT_PAGE_SIZE)
const accountPage = ref(1)
const accountPageCount = computed(() => pageCount(sortedAccounts.value.length, accountPageSize.value))
const safeAccountPage = computed(() => clampPage(accountPage.value, sortedAccounts.value.length, accountPageSize.value))
const pageAccounts = computed(() => pageSlice(sortedAccounts.value, safeAccountPage.value, accountPageSize.value))
const PAGE_SIZE_TEXT = PAGE_SIZE_OPTIONS.map((n) => String(n))
function onAccountPageChange(p: number, size?: number) {
  if (size != null) { accountPageSize.value = size; accountPage.value = 1; return }
  accountPage.value = clampPage(p, sortedAccounts.value.length, accountPageSize.value)
}
// 删除/新增账号或切通道后列表条数变化，回第一页避免停在越界空页
watch(() => accounts.value.length, () => { accountPage.value = 1 })

const loginUrl = ref('')
const loginSteps = ref<string[]>([])
// 登录器状态读取失败原因（空 = 正常）：读不到时切手动粘贴并说明原因
const loginInfoErr = ref('')
const addOpen = ref(false)
const detailOpen = ref(false)
const saving = ref(false)
const checkingAll = ref(false)
const detailLoading = ref(false)
// 详情读取失败：失败时抽屉不能停在永久空白（原实现无 catch）
const detailError = ref('')
const detail = ref<AccountStatus | null>(null)
const busy = reactive<Record<number, boolean>>({})
// 启停开关的在途标记：与 busy 分开——busy 覆盖签到/抽奖/刷新，
// 混用会让开关操作时把签到按钮也转圈
const toggling = reactive<Record<number, boolean>>({})
const probing = reactive<Record<number, boolean>>({})
const pool = ref<PoolData | null>(null)
const taskAccounts = ref<any[]>([])
const autoTypes = ref<string[]>([])
const notAutoMap = ref<Record<string, string>>({})
const runningTasks = ref(false)
const loadingTasks = ref(false)
// 任务表/池状态读取失败：空表或「网关未启动」不能替一次失败的读取下结论
const tasksErr = ref('')
const poolErr = ref('')
const drawing = ref(false)
const lastRun = ref('')
// 最近一次跑任务的逐条明细（任务名 / 耗时 / 真实积分）
const taskRunDetail = ref<string[]>([])
// 最近一次批量签到的逐条明细：失败原因与「今日已签」不能只停在 toast 里
const checkinDetail = ref<string[]>([])

// 任务执行历史列表已移走（并入「积分明细 → 操作流水」），这里只保留
// 本次跑完的即时反馈。用户切到积分明细时会重新拉取，本页不再持有那份列表。

const sched = ref<any>(null)
const schedMinutes = ref(30)
const schedSaving = ref(false)
// 只给不低于下限的选项——低于 5 分钟对封号只有风险没有收益
const minuteOptions = [
  { label: '15 分钟', value: 15 },
  { label: '30 分钟', value: 30 },
  { label: '1 小时', value: 60 },
  { label: '2 小时', value: 120 },
  { label: '6 小时', value: 360 },
]
const verifyResult = ref<{ ok: boolean; nickname?: string; uid?: string; error?: string } | null>(null)

const form = reactive({ name: '', cookie: '' })
const addMode = ref<'remote' | 'helper' | 'manual' | 'desktop'>('remote')
const helperDownloadUrl = ref('')
const remoteBrowserAvailable = ref(true)
type LoginSessionView = Omit<BrowserLoginSession, 'status'> & {
  status: BrowserLoginSession['status'] | 'timed_out'
}
const loginSession = ref<LoginSessionView | null>(null)
const pairingCode = ref('')
const adminOrigin = window.location.origin
// 浏览器登录的本地总超时：后端在授权页过期后可能一直回 waiting，
// 没有客户端截止时间弹窗会永久转圈（Qoder / TRAE 都有 5 分钟超时，这里补上）
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000
const loginWaited = ref('')
let loginStartedAt = 0
// 取消浏览器登录的在途标记：取消是一次 POST，期间再点会重复发请求
const canceling = ref(false)
let pollTimer: any = null
// 卸载后仍在 await 的那一次轮询不能再弹 toast / 写状态；stopPoll 只清未来 tick
let alive = true
// 连续失败计数：后端重启期间恒定 1.5s 重打是风暴，指数退避封顶 15s
let pollFails = 0
// 「保存成功 → 1.2s 后关弹窗」的定时器句柄（卸载时清）
let addCloseTimer: ReturnType<typeof setTimeout> | null = null

const remoteStarting = ref(false)
const remoteSession = ref<RemoteBrowserSession | null>(null)
const remoteFrameUrl = ref('')
const remoteWidth = ref(1080)
const remoteHeight = ref(700)
const remoteTextInput = ref('')
const remoteViewportEl = ref<HTMLElement | null>(null)
let remoteEs: EventSource | null = null
let lastMoveSentAt = 0

const loginAlertType = computed(() => {
  const s = loginSession.value?.status
  if (s === 'waiting') return 'info'
  if (s === 'timed_out') return 'error'
  if (s === 'success' || s === 'saved') return 'success'
  if (s === 'failed') return 'error'
  return 'warning'
})
const loginAlertText = computed(() => {
  const s = loginSession.value
  if (!s) return ''
  if (s.status === 'waiting') {
    return `等待本机登录助手提交百度登录凭证…（${loginWaited.value}）`
  }
  if (s.status === 'timed_out') return `登录等待超时（5 分钟）：${s.message || '请重新生成配对码'}`
  if (s.status === 'saved') return `已添加账号：${s.account?.name ?? ''}`
  if (s.status === 'success') return '登录成功，正在保存…'
  if (s.status === 'cancelled') return '已取消'
  return s.message || '登录失败'
})

const prizeColumns = [
  { title: '奖品', key: 'name', dataIndex: 'name' },
  { title: '类型', key: 'type', dataIndex: 'type' },
]
// 详情里的任务来自 dumate-web.tasks() 的扁平行：字段是 task_id/title/done，
// 没有 id/status。原来 row-key="id"（全是 undefined）且状态列取一个不存在
// 的 status 字段，整列恒空。
const taskColumns = [
  { title: '任务', key: 'title', dataIndex: 'title' },
  { title: '状态', key: 'done' },
]
const accountTaskColumns = [
  { title: '账号', key: 'name', width: '22%' },
  { title: '任务', key: 'tasks' },
  { title: '抽奖', key: 'draw', width: '18%' },
]
const poolColumns = [
  { title: '账号', key: 'name' },
  { title: '轮询', key: 'enabled', width: '18%' },
  { title: '积分', key: 'points', width: '20%' },
  { title: '操作', key: 'action', width: '14%' },
]

const enabledCount = computed(() => accounts.value.filter((a) => a.enabled).length)
// 「一键抽奖」的实际影响范围：只有剩余次数 > 0 的账号会被扣次数
const drawableCount = computed(() => accounts.value.filter((a) => (a.lottery.remaining ?? 0) > 0).length)

// 本月日历：把 sign_in_days 里的日期映射到 1..今天
const monthDays = computed(() => {
  const signed = new Set(detail.value?.checkin.sign_in_days ?? [])
  const now = new Date()
  const today = now.getDate()
  const out = []
  for (let d = 1; d <= today; d++) {
    const key = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    out.push({ day: key, label: String(d), signed: signed.has(key) })
  }
  return out
})

const fmt = (n: number) => fmtNum(n)

function checkinText(r: string) {
  return r === 'claimed' ? '已签到' : r === 'already' ? '今日已签' : r === 'failed' ? '签到失败' : '未签到'
}
function checkinColor(r: string) {
  // 「未签到」与 Qoder/TRAE/WorkBuddy 账号卡同用橙色（待办提醒），
  // 不要落成灰色——灰色在本站表示「未知/不适用」。
  return r === 'claimed' || r === 'already' ? 'green' : r === 'failed' ? 'red' : 'orange'
}

// 自动刷新挂的 load() 走 quietError 去重；手动点刷新必须先清键，否则连续失败
// 时静默（去重吞掉全部提示），用户点了没反馈。与 UsageView 的 refresh 同构。
function refresh() {
  clearQuietError('web-accounts')
  clearQuietError('web-accounts-pool')
  return load()
}

let loadSeq = 0
// 任务状态单独一个序号：load / refreshTasks / runTasks / drawAll 都会调
// loadTasks，并发时旧响应不能覆盖新数据
let tasksSeq = 0
async function load() {
  const seq = ++loadSeq
  loadExpiring() // 独立数据源（临期快照），不阻塞账号列表
  loading.value = true
  try {
    const { data } = await client.get('/web-accounts')
    if (seq !== loadSeq) return
    accounts.value = data.accounts
    loginUrl.value = data.login_url
    clearQuietError('web-accounts')
    loadError.value = ''
  } catch (e: any) {
    if (seq !== loadSeq) return
    loadError.value = errText(e, '读取账号列表失败——点「刷新」重试')
    quietError(message.error, 'web-accounts', loadError.value)
  } finally {
    if (seq === loadSeq) loading.value = false
  }
  if (seq !== loadSeq) return
  // 池状态单独取：它依赖网关进程，网关没起时其余信息仍要能显示
  try {
    const { data: p } = await client.get('/web-accounts/pool')
    if (seq === loadSeq) {
      pool.value = p
      poolErr.value = ''
    }
  } catch (e: any) {
    // 不能把「读不到」渲染成「网关未启动」——那是凭空断言一个运行状态
    if (seq === loadSeq) poolErr.value = errText(e, '读取失败')
  }
  if (seq === loadSeq) await loadTasks()
}

async function loadTasks() {
  const seq = ++tasksSeq
  try {
    const { data } = await client.get('/web-accounts/tasks')
    // 序号守卫：load / refreshTasks / runTasks / drawAll 都可能并发调这里，
    // 后落地的旧响应会把新状态覆盖回去
    if (seq !== tasksSeq) return
    taskAccounts.value = data.accounts
    autoTypes.value = data.auto_types || []
    notAutoMap.value = data.not_automatable || {}
    tasksErr.value = ''
  } catch (e: any) {
    if (seq !== tasksSeq) return
    // 失败必须留痕：刷新按钮的成功提示不能盖过一次真实失败
    tasksErr.value = errText(e, '读取任务状态失败')
  }
  try {
    const { data: sc } = await client.get('/web-accounts/tasks/schedule')
    if (seq !== tasksSeq) return
    sched.value = sc
    if (sc.minutes) schedMinutes.value = sc.minutes
  } catch (e) { /* 忽略 */ }
}

async function toggleSchedule(v: boolean) {
  if (readonly.value) return
  if (schedSaving.value) return
  schedSaving.value = true
  try {
    const { data } = await client.post('/web-accounts/tasks/schedule', {
      enabled: v,
      minutes: schedMinutes.value,
    })
    sched.value = data
    message.success(v ? `已开启，间隔 ${data.minutes} 分钟` : '已关闭')
  } catch (e: any) {
    message.error(errText(e, '设置失败'))
  } finally {
    schedSaving.value = false
  }
}

// 任务类型是否可自动完成
function canAuto(t: any) {
  return autoTypes.value.includes(t.task_type)
}
// 不可自动的原因（后端给出，避免界面自己编）
function notAutoReason(t: any) {
  return notAutoMap.value[t.task_type] || '需手动'
}

// 只重新拉取任务状态，不执行任何动作。
// 与「跑任务」区分开：想看最新状态时不该被迫触发一次任务执行。
async function refreshTasks() {
  if (loadingTasks.value) return
  loadingTasks.value = true
  try {
    await loadTasks()
    if (tasksErr.value) message.error(`刷新失败：${tasksErr.value}`)
    else message.success('任务状态已刷新')
  } finally {
    loadingTasks.value = false
  }
}

async function runTasks() {
  if (readonly.value) return
  if (runningTasks.value) return
  runningTasks.value = true
  lastRun.value = ''
  try {
    const { data } = await client.post('/web-accounts/tasks/run', {})
    const parts = []
    if (data.done_count) parts.push(`完成 ${data.done_count} 个`)
    if (data.fail_count) parts.push(`失败 ${data.fail_count} 个`)
    // 没有可做任务时要说清原因，否则「什么都没发生」看起来像坏了
    const skipped = data.results.reduce((s: number, r: any) => s + (r.not_automatable?.length || 0), 0)
    if (!parts.length) {
      lastRun.value = skipped
        ? `没有可自动完成的任务（${skipped} 个任务需手动或前往客户端）`
        : '没有可自动完成的任务'
    } else {
      lastRun.value = parts.join('，') + (skipped ? `；${skipped} 个需手动` : '')
    }
    // 账号级异常透传：不显示的话代码炸了也只会看到「没有可自动完成的任务」
    if (data.errors?.length) {
      lastRun.value += `；异常：${data.errors.join('；')}`
    }
    // 每个任务的明细：跑了什么、耗时、真实积分
    const lines: string[] = []
    for (const r of data.results) {
      for (const t of r.results ?? []) {
        const ms = t.ms != null ? `，耗时 ${(t.ms / 1000).toFixed(1)}s` : ''
        const pd = typeof t.delta === 'number'
          ? (t.delta > 0 ? `，+${t.delta} 积分` : t.delta < 0 ? `，${t.delta} 积分（发消息消耗）` : '')
          : ''
        lines.push(`${r.name || r.account_id} · ${t.title}${ms}${pd}${t.error ? '，失败：' + t.error : ''}`)
      }
    }
    if (lines.length) taskRunDetail.value = lines
    // 跑完刷新任务状态表。历史记录不在这里——它已并入「积分明细 → 操作流水」，
    // 用户切过去时会重新拉取，不必在本页维护第二份。
    await loadTasks()
  } catch (e: any) {
    message.error(errText(e, '跑任务失败'))
  } finally {
    runningTasks.value = false
  }
}

async function drawAll() {
  if (readonly.value) return
  if (drawing.value) return
  drawing.value = true
  lastRun.value = ''
  try {
    const { data } = await client.post('/web-accounts/draw-all', {})
    if (!data.drawn_count) {
      lastRun.value = '没有可用的抽奖次数——先跑任务赚次数'
    } else {
      const won: string[] = []
      data.results.forEach((r: any) => (r.won || []).forEach((w: any) => won.push(w.name)))
      // 逐账号失败必须留在结果里：只报总次数会把失败账号藏进「抽了 N 次」
      const failed = (data.results || []).filter((r: any) => r.ok === false)
      lastRun.value = `抽了 ${data.drawn_count} 次` + (won.length ? `，抽到：${won.join('、')}` : '')
        + (failed.length
          ? `；${failed.length} 个账号失败：${failed.slice(0, 3).map((r: any) => `${r.name || '#' + r.id}（${r.error || '未说明'}）`).join('、')}${failed.length > 3 ? ' 等' : ''}`
          : '')
    }
    await loadTasks()
  } catch (e: any) {
    message.error(errText(e, '抽奖失败'))
  } finally {
    drawing.value = false
  }
}

// 探测账号能否真的跑模型（走一次真实的 1-token 调用）
// 只读限流诊断（P2-4）：调上游 rate_limit/check，结果用 toast + 消息提示。
// 语义边界：上游只答模型降级（modelThrottleInfo），用户级限流看本仓池软冷却。
const rateChecking = reactive<Record<number, boolean>>({})
async function checkRateLimit(a: PoolAccount) {
  if (rateChecking[a.id]) return
  rateChecking[a.id] = true
  try {
    const { data } = await client.get(`/web-accounts/${a.id}/rate-limit`)
    if (data?.throttled) {
      message.warning(`「${a.name ?? a.id}」上游模型降级中（modelThrottleInfo.throttled=true）；本仓池${data.cooling ? '也在软冷却' : '未冷却'}`)
    } else {
      message.success(`「${a.name ?? a.id}」上游未报告模型降级；本仓池${data.cooling ? '软冷却中' : '正常'}`)
    }
  } catch (e: any) {
    message.error(errText(e, '限流诊断失败'))
  } finally {
    rateChecking[a.id] = false
  }
}

async function probeModel(a: PoolAccount) {
  if (readonly.value) return
  if (probing[a.id]) return
  probing[a.id] = true
  try {
    const { data } = await client.post(`/web-accounts/${a.id}/probe-model`)
    if (data.ok) message.success(`${a.name} 可以跑模型（${data.model}）`)
    else message.error(`${a.name} 调用失败：${data.error}`)
  } catch (e: any) {
    message.error(errText(e, '探测失败'))
  } finally {
    probing[a.id] = false
  }
}

async function loadLoginInfo() {
  try {
    const { data } = await client.get('/web-accounts/login-url')
    const info = data as LoginUrlInfo
    loginUrl.value = info.url
    loginSteps.value = info.steps
    helperDownloadUrl.value = info.helper_download_url || ''
    if (typeof info.remote_browser_available === 'boolean') {
      remoteBrowserAvailable.value = info.remote_browser_available
    }
    loginInfoErr.value = ''
  } catch (e: any) {
    remoteBrowserAvailable.value = false
    helperDownloadUrl.value = ''
    loginUrl.value = ''
    loginSteps.value = []
    loginInfoErr.value = errText(e, '浏览器登录器状态读取失败')
    if (!addOpen.value) addMode.value = 'manual'
  }
}

function openAdd() {
  if (readonly.value) return
  form.name = ''
  form.cookie = ''
  verifyResult.value = null
  loginSession.value = null
  pairingCode.value = ''
  stopRemoteStream()
  remoteSession.value = null
  remoteFrameUrl.value = ''
  remoteTextInput.value = ''
  desktopImportAll.value = false
  desktopImportResult.value = null
  clearDesktopUpload()
  addOpen.value = true
  stopPoll()
}

// 轮询登录状态。后端在检测到 cookie 时会直接落库，前端只需展示结果。
function stopPoll() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
}

function setLoginTimedOut(message: string) {
  cancelServerLogin(loginSession.value?.session_id)
  pairingCode.value = ''
  loginSession.value = {
    ...(loginSession.value ?? { mode: 'helper' }),
    status: 'timed_out',
    message,
  }
}

async function copyText(text: string, label: string) {
  if (!text) return
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
    } else {
      const input = document.createElement('textarea')
      input.value = text
      input.style.position = 'fixed'
      input.style.opacity = '0'
      document.body.appendChild(input)
      input.select()
      document.execCommand('copy')
      input.remove()
    }
    message.success(`${label}已复制`)
  } catch {
    message.error(`复制${label}失败，请手动选择`)
  }
}

function cancelServerLogin(sessionId?: string) {
  if (sessionId) client.post('/web-accounts/login/cancel', { session_id: sessionId }).catch(() => {})
}

function cancelAddDialog() {
  if (addCloseTimer) { clearTimeout(addCloseTimer); addCloseTimer = null }
  const sessionId = loginSession.value?.session_id
  const waiting = loginSession.value?.status === 'waiting'
  stopPoll()
  loginSession.value = null
  pairingCode.value = ''
  if (waiting) cancelServerLogin(sessionId)
  cancelRemoteBrowser()
}

function stopRemoteStream() {
  if (remoteEs) {
    remoteEs.close()
    remoteEs = null
  }
}

async function startRemoteBrowser() {
  if (readonly.value || remoteStarting.value) return
  remoteStarting.value = true
  stopRemoteStream()
  remoteFrameUrl.value = ''
  try {
    const { data } = await client.post('/web-accounts/login/remote/start', {
      name: form.name,
    })
    const s = data as RemoteBrowserSession
    if (!alive || !addOpen.value) {
      if (s.session_id) await client.post('/web-accounts/login/remote/cancel', { session_id: s.session_id })
      return
    }
    remoteSession.value = s
    if (s.width) remoteWidth.value = s.width
    if (s.height) remoteHeight.value = s.height
    const sid = s.session_id
    if (!sid) throw new Error('未返回远程浏览器会话 ID')
    const es = new EventSource(`/api/admin/web-accounts/login/remote/stream?session_id=${encodeURIComponent(sid)}`)
    remoteEs = es
    es.addEventListener('frame', (ev: MessageEvent) => {
      try {
        const payload = JSON.parse(ev.data)
        if (payload.width) remoteWidth.value = payload.width
        if (payload.height) remoteHeight.value = payload.height
        if (payload.data) remoteFrameUrl.value = `data:image/jpeg;base64,${payload.data}`
      } catch {
        // ignore malformed frame
      }
    })
    es.addEventListener('state', async (ev: MessageEvent) => {
      try {
        const st = JSON.parse(ev.data) as RemoteBrowserSession
        remoteSession.value = st
        if (st.status === 'saved') {
          stopRemoteStream()
          message.success(`已添加账号：${st.account?.name ?? ''}`)
          await load()
          if (alive && remoteSession.value?.session_id === sid) scheduleAddClose()
        } else if (st.status === 'failed' || st.status === 'cancelled') {
          stopRemoteStream()
          if (st.status === 'failed') message.error(st.message || '远程登录失败')
        }
      } catch {
        // ignore
      }
    })
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED && remoteSession.value?.status === 'waiting') {
        stopRemoteStream()
        remoteSession.value = {
          ...remoteSession.value,
          status: 'failed',
          message: '与远程浏览器画面连接已断开，请重试',
        }
      }
    }
  } catch (e: any) {
    message.error(errText(e, '启动远程浏览器失败'))
  } finally {
    remoteStarting.value = false
  }
}

async function cancelRemoteBrowser() {
  const sid = remoteSession.value?.session_id
  const active = remoteSession.value?.status === 'waiting' || remoteSession.value?.status === 'saving'
  stopRemoteStream()
  remoteFrameUrl.value = ''
  remoteSession.value = null
  if (sid && active) {
    await client.post('/web-accounts/login/remote/cancel', { session_id: sid }).catch(() => {})
  }
}

function remoteCoords(e: MouseEvent) {
  const el = remoteViewportEl.value
  if (!el) return { x: 0, y: 0 }
  const rect = el.getBoundingClientRect()
  if (!rect.width || !rect.height) return { x: 0, y: 0 }
  const x = Math.max(0, Math.min(remoteWidth.value, ((e.clientX - rect.left) / rect.width) * remoteWidth.value))
  const y = Math.max(0, Math.min(remoteHeight.value, ((e.clientY - rect.top) / rect.height) * remoteHeight.value))
  return { x: Math.round(x), y: Math.round(y) }
}

function postRemoteEvent(event: Record<string, any>) {
  const sid = remoteSession.value?.session_id
  if (!sid || remoteSession.value?.status !== 'waiting') return
  client.post('/web-accounts/login/remote/input', { session_id: sid, event }).catch(() => {})
}

function onRemoteMouse(type: 'mousePressed' | 'mouseReleased', e: MouseEvent) {
  if (type === 'mousePressed') remoteViewportEl.value?.focus()
  const { x, y } = remoteCoords(e)
  const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left'
  postRemoteEvent({ type, x, y, button, clickCount: 1 })
  if (type === 'mousePressed' && button === 'left') {
    const onWinUp = (upEv: MouseEvent) => {
      window.removeEventListener('mouseup', onWinUp)
      if (upEv.target && remoteViewportEl.value?.contains(upEv.target as Node)) return
      const coords = remoteCoords(upEv)
      postRemoteEvent({ type: 'mouseReleased', x: coords.x, y: coords.y, button: 'left', clickCount: 1 })
    }
    window.addEventListener('mouseup', onWinUp, { once: true })
  }
}

function onRemoteMouseMove(e: MouseEvent) {
  const now = Date.now()
  const dragging = (e.buttons & 1) !== 0
  if (now - lastMoveSentAt < (dragging ? 25 : 80)) return
  lastMoveSentAt = now
  const { x, y } = remoteCoords(e)
  postRemoteEvent({ type: 'mouseMoved', x, y, button: dragging ? 'left' : 'none' })
}

function onRemoteWheel(e: WheelEvent) {
  e.preventDefault()
  const { x, y } = remoteCoords(e)
  postRemoteEvent({ type: 'mouseWheel', x, y, deltaX: e.deltaX, deltaY: e.deltaY })
}

const SPECIAL_VK: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
  Home: 36,
  End: 35,
}

function onRemoteKey(type: 'keyDown' | 'keyUp', e: KeyboardEvent) {
  if (e.isComposing) return
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
    e.preventDefault()
    postRemoteEvent({
      type,
      key: 'a',
      code: 'KeyA',
      windowsVirtualKeyCode: 65,
      modifiers: e.metaKey ? 4 : 2,
    })
    return
  }
  const vk = SPECIAL_VK[e.key]
  if (vk) {
    e.preventDefault()
    postRemoteEvent({
      type,
      key: e.key,
      code: e.code,
      windowsVirtualKeyCode: vk,
    })
    return
  }
  if (type === 'keyDown' && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault()
    postRemoteEvent({ type: 'text', text: e.key })
  }
}

function onRemoteCompositionEnd(e: CompositionEvent) {
  if (e.data) postRemoteEvent({ type: 'text', text: e.data })
}

function onRemotePaste(e: ClipboardEvent) {
  const text = e.clipboardData?.getData('text') || ''
  if (text) {
    e.preventDefault()
    postRemoteEvent({ type: 'text', text })
  }
}

function sendRemoteText() {
  if (!remoteTextInput.value) return
  postRemoteEvent({ type: 'text', text: remoteTextInput.value })
  remoteTextInput.value = ''
}

function sendRemoteAction(type: 'reload' | 'back') {
  postRemoteEvent({ type })
}

function scheduleAddClose() {
  if (!alive || !addOpen.value) return
  if (addCloseTimer) clearTimeout(addCloseTimer)
  addCloseTimer = setTimeout(() => {
    addOpen.value = false
    cancelAddDialog()
  }, 1200)
}

async function startBrowserLogin() {
  if (readonly.value) return
  if (loginSession.value?.status === 'waiting') return
  try {
    const { data } = await client.post('/web-accounts/login/start', {
      name: form.name,
      mode: 'helper',
    })
    if (!alive || !addOpen.value) {
      cancelServerLogin(data.session_id)
      return
    }
    loginSession.value = data as BrowserLoginSession
    pairingCode.value = data.pairing_code || ''
    loginStartedAt = Date.now()
    loginWaited.value = '已等待 0s / 上限 5 分钟'
    message.success('配对码已生成，请运行本机登录助手')
    stopPoll()
    pollFails = 0
    pollTimer = setInterval(pollLogin, 1200)
  } catch (e: any) {
    message.error(errText(e, '无法生成配对码'))
  }
}

async function pollLogin() {
  const sessionId = loginSession.value?.session_id
  // 本地截止时间：后端仍报 waiting 也不能让用户永久看着转圈
  const waited = Date.now() - loginStartedAt
  loginWaited.value = `已等待 ${Math.round(waited / 1000)}s / 上限 5 分钟`
  if (waited > LOGIN_TIMEOUT_MS) {
    stopPoll()
    setLoginTimedOut('登录等待超时（5 分钟），请重新生成配对码')
    return
  }
  try {
    const params = new URLSearchParams()
    if (form.name) params.set('name', form.name)
    if (loginSession.value?.session_id) params.set('session_id', loginSession.value.session_id)
    const suffix = params.toString() ? `?${params.toString()}` : ''
    const { data } = await client.get(`/web-accounts/login/poll${suffix}`)
    if (!alive || !pollTimer || sessionId !== loginSession.value?.session_id) return
    loginSession.value = data as BrowserLoginSession
    if (data.status === 'saved') {
      stopPoll()
      pollFails = 0
      pairingCode.value = ''
      message.success(`已添加账号：${data.account?.name ?? ''}`)
      await load()
      if (sessionId === loginSession.value?.session_id) scheduleAddClose()
    } else if (data.status === 'failed' || data.status === 'cancelled') {
      stopPoll()
      pollFails = 0
      pairingCode.value = ''
      if (data.status === 'failed') message.error(data.message || '登录失败')
    } else {
      pollFails = 0
    }
  } catch (e: any) {
    if (!alive || !pollTimer || sessionId !== loginSession.value?.session_id) return
    const status = e?.response?.status
    const data = e?.response?.data
    if (status === 404 || status === 409 || status === 410) {
      stopPoll()
      setLoginTimedOut(data?.message || '登录会话已结束，请重新生成配对码')
      message.error(data?.message || (status === 409 ? '登录结果保存失败' : '登录会话不存在或已过期，请重新打开'))
    } else {
      pollFails += 1
      if (pollFails >= 3) {
        stopPoll()
        setLoginTimedOut('轮询登录状态失败，请重新生成配对码')
        message.error(errText(e, '轮询登录状态失败，请重新生成配对码'))
      }
    }
  }
}

async function cancelBrowserLogin() {
  if (readonly.value) return
  if (canceling.value) return
  canceling.value = true
  try {
    stopPoll()
    await client.post('/web-accounts/login/cancel', {
      session_id: loginSession.value?.session_id,
    })
    loginSession.value = null
    pairingCode.value = ''
    message.success('已取消登录助手等待')
  } catch (e: any) {
    // 取消失败时把轮询接回来并保留会话：否则弹窗卡在「等待登录中」，
    // 唯一出路是关掉重开
    message.error(errText(e, '取消失败'))
    if (loginSession.value?.status === 'waiting') {
      stopPoll()
      pollTimer = setInterval(pollLogin, 1500)
    }
  } finally {
    canceling.value = false
  }
}

async function saveManual() {
  if (readonly.value) return
  if (saving.value) return
  if (!form.cookie.trim()) {
    message.error('请粘贴 Cookie')
    return
  }
  saving.value = true
  try {
    // 先验证再保存：避免存下一份不可用的 cookie 之后才在调用时发现
    const { data: v } = await client.post('/web-accounts/verify', { cookie: form.cookie })
    verifyResult.value = v
    if (!v.ok) {
      message.error('验证失败，未添加')
      return
    }
    await client.post('/web-accounts', {
      name: form.name || v.nickname || '',
      cookie: form.cookie,
    })
    message.success('已添加')
    addOpen.value = false
    await load()
  } catch (e: any) {
    const err = e?.response?.data
    const msg = err?.error || errText(e, '添加失败')
    verifyResult.value = { ok: false, error: msg }
    message.error(msg)
  } finally {
    saving.value = false
  }
}

// ── 出站代理编辑（per-account）──
// 展示的是脱敏形态（redactProxyUrl），覆盖时输入完整地址；空串 = 清除走全局默认。
const proxyOpen = ref(false)
const proxySaving = ref(false)
const proxyTarget = ref<WebAccount | null>(null)
const proxyForm = reactive({ proxy: '' })

// ── 兑换好友邀请码 ──
const DEFAULT_INVITE_CODE = 'M6Q4UTD'
const redeemOpen = ref(false)
const redeemSaving = ref(false)
const redeemTarget = ref<any>(null)
const redeemCode = ref(DEFAULT_INVITE_CODE)
const redeemError = ref('')

function openRedeemModal(record: any) {
  redeemTarget.value = record
  redeemCode.value = DEFAULT_INVITE_CODE
  redeemError.value = ''
  redeemOpen.value = true
}

async function submitRedeemInvite() {
  if (readonly.value || !redeemTarget.value || redeemSaving.value) return
  const code = redeemCode.value.trim()
  if (!code) {
    redeemError.value = '请输入邀请码'
    return
  }
  redeemSaving.value = true
  redeemError.value = ''
  try {
    const { data } = await client.post(`/web-accounts/${redeemTarget.value.account_id}/redeem-invite`, {
      invitation_code: code,
    })
    const deltaMsg = typeof data?.delta === 'number' && data.delta > 0 ? `（+${data.delta} 积分）` : ''
    message.success(`${data?.message || '兑换成功'}${deltaMsg}`)
    redeemOpen.value = false
    await load()
  } catch (e: any) {
    const msg = errText(e, '兑换失败')
    redeemError.value = msg
    message.error(msg)
  } finally {
    redeemSaving.value = false
  }
}

function openProxy(a: WebAccount) {
  proxyTarget.value = a
  proxyForm.proxy = a.proxy || ''
  proxyOpen.value = true
}

async function saveProxy() {
  if (readonly.value) return
  if (proxySaving.value) return
  if (!proxyTarget.value) return
  proxySaving.value = true
  try {
    const { data } = await client.patch(`/web-accounts/${proxyTarget.value.id}`, {
      proxy: proxyForm.proxy.trim(),
    })
    message.success(data?.proxy ? `代理已设置：${data.proxy}` : '代理已清除，走全局默认')
    proxyOpen.value = false
    await load()
  } catch (e: any) {
    message.error(errText(e, '保存失败'))
  } finally {
    proxySaving.value = false
  }
}

// ── 桌面端认证文件上传 ──
// 解密在后端 src/auth-import.js（排布实测）；前端只触发并展示结果。
const desktopUploading = ref(false)
const desktopImportAll = ref(false)
const desktopImportResult = ref<{ ok: boolean; text: string } | null>(null)
const desktopAuthFileName = ref('')
const desktopCookieKeyName = ref('')
const desktopAuthContent = ref('')
const desktopCookieKeyBase64 = ref('')

function clearDesktopUpload() {
  desktopAuthFileName.value = ''
  desktopCookieKeyName.value = ''
  desktopAuthContent.value = ''
  desktopCookieKeyBase64.value = ''
}

async function pickDesktopAuth(file: File) {
  try {
    if (file.size > 512 * 1024) throw new Error('auth.json 超过 512KB')
    desktopAuthContent.value = await file.text()
    desktopAuthFileName.value = file.name
    desktopImportResult.value = null
  } catch (e: any) {
    clearDesktopUpload()
    message.error(errText(e, '读取 auth.json 失败'))
  }
  return false
}

async function pickDesktopCookieKey(file: File) {
  try {
    if (file.size !== 32) throw new Error('.cookie-key 必须恰好 32 字节')
    const bytes = new Uint8Array(await file.arrayBuffer())
    let binary = ''
    for (const b of bytes) binary += String.fromCharCode(b)
    desktopCookieKeyBase64.value = btoa(binary)
    desktopCookieKeyName.value = file.name || '.cookie-key'
    desktopImportResult.value = null
  } catch (e: any) {
    desktopCookieKeyBase64.value = ''
    desktopCookieKeyName.value = ''
    message.error(errText(e, '读取 .cookie-key 失败'))
  }
  return false
}

async function importDesktopUpload() {
  if (readonly.value || desktopUploading.value) return
  if (!desktopAuthContent.value || !desktopCookieKeyBase64.value) {
    message.error('请先选择 auth.json 和 .cookie-key')
    return
  }
  desktopUploading.value = true
  desktopImportResult.value = null
  try {
    const { data: r } = await client.post('/web-accounts/import-desktop-upload', {
      authContent: desktopAuthContent.value,
      cookieKeyBase64: desktopCookieKeyBase64.value,
      name: form.name,
      ...(desktopImportAll.value ? { all: true } : {}),
    })
    if (r?.all) {
      const errs = (r.results || []).filter((x: any) => !x.ok && x.status !== 'exists')
      desktopImportResult.value = {
        ok: r.failed_count === 0,
        text: `共 ${r.total} 个账号：新增 ${r.created_count}，已存在跳过 ${r.exists_count}，失败 ${r.failed_count}`
          + (errs.length ? `（${errs.map((x: any) => `${x.name || x.profile_id}: ${x.error}`).join('；')}）` : ''),
      }
      if (r.created_count > 0) message.success(`已导入 ${r.created_count} 个账号`)
      else if (r.failed_count > 0) message.warning('没有新账号导入')
      else message.info('账号都已存在，无需重复导入')
    } else {
      desktopImportResult.value = {
        ok: true,
        text: `已导入 ${r.cookie_count} 条 cookie（跳过无关域 ${r.skipped_domains} 条）→ 账号「${r.account?.name}」`,
      }
      message.success('导入成功')
    }
    await load()
    if (!r.failed_count) scheduleAddClose()
  } catch (e: any) {
    const msg = errText(e, '上传解析失败')
    desktopImportResult.value = { ok: false, text: msg }
    message.error(msg)
  } finally {
    desktopUploading.value = false
    clearDesktopUpload()
  }
}

async function toggle(a: WebAccount, v: boolean) {
  if (readonly.value) return
  if (toggling[a.id]) return
  toggling[a.id] = true
  try {
    await client.patch(`/web-accounts/${a.id}`, { enabled: v })
    message.success(v ? '已启用' : '已停用')
    await load()
  } catch (e: any) {
    // 失败必须回滚开关：它停在用户点的位置就与服务端不一致了，
    // 而界面毫无提示会被读成「已经生效」
    message.error(errText(e, '切换失败'))
    await load()
  } finally {
    toggling[a.id] = false
  }
}

async function remove(a: WebAccount) {
  if (readonly.value) return
  if (busy[a.id]) return
  busy[a.id] = true
  try {
    await client.delete(`/web-accounts/${a.id}`)
    message.success('已移入回收站（30 天内可恢复）')
    await load()
  } catch (e: any) {
    message.error(errText(e, '删除失败'))
  } finally {
    busy[a.id] = false
  }
}

async function checkin(a: WebAccount) {
  if (readonly.value) return
  if (busy[a.id]) return
  busy[a.id] = true
  try {
    const { data } = await client.post(`/web-accounts/${a.id}/checkin`)
    if (data.ok) message.success(data.already ? `${a.name} 今日已签到` : `${a.name} 签到成功`)
    else message.error(`${a.name} 签到失败：${data.error}`)
    await load()
  } catch (e: any) {
    // 网络断/接口 500 也要有回执，不能只在按钮转圈结束后什么都没发生
    message.error(`${a.name} 签到失败：${errText(e, '请求失败')}`)
  } finally {
    busy[a.id] = false
  }
}

async function claimExperience(a: WebAccount) {
  if (readonly.value || busy[a.id]) return
  busy[a.id] = true
  try {
    const { data } = await client.post(`/web-accounts/${a.id}/claim-experience`)
    if (data.ok) {
      const deltaMsg = typeof data.delta === 'number' && data.delta > 0 ? `（+${data.delta} 积分）` : ''
      message.success(`${a.name} ${data.message || '体验会员已领取'}${deltaMsg}`)
      await load()
    } else {
      message.warning(`${a.name}：${data.error || '不符合领取条件'}`)
    }
  } catch (e: any) {
    message.error(errText(e, '领取失败'))
  } finally {
    busy[a.id] = false
  }
}

async function checkinAll() {
  if (readonly.value) return
  if (checkingAll.value) return
  checkingAll.value = true
  try {
    const { data } = await client.post('/web-accounts/checkin-all')
    const { ok_count, fail_count } = data
    // 0 个账号不是「全部签到成功（0 个账号）」——先说清没得签，再谈成败
    if (!(data.results || []).length) {
      checkinDetail.value = []
      message.info('没有可签到的账号（可能全部停用，或还没添加账号）')
      return
    }
    // 原来的 toast 只给 ok/fail 计数：失败账号名、错误原因、「今日已签」
    // 全部丢失。逐条结果写进批量卡的可展开明细，与 runTasks 同口径
    checkinDetail.value = (data.results || []).map((r: any) =>
      `${r.name || r.account || '账号'}：${r.already ? '今日已签' : r.ok ? '签到成功' : `失败——${r.error || '未说明原因'}`}`)
    if (fail_count) message.warning(`签到完成：成功 ${ok_count}，失败 ${fail_count}（失败明细见下方）`)
    else message.success(`全部签到成功（${ok_count} 个账号）`)
    await load()
  } catch (e: any) {
    // 原来只有 try/finally：批量签到 500/断网时静默失败，按钮不转了、
    // 页面也没有任何反馈（axios 拦截器不会替业务错误弹 toast）
    message.error(errText(e, '批量签到失败'))
  } finally {
    checkingAll.value = false
  }
}

async function draw(a: WebAccount) {
  if (readonly.value) return
  if (busy[a.id]) return
  busy[a.id] = true
  try {
    const { data } = await client.post(`/web-accounts/${a.id}/draw`, { times: 1 })
    const r = data.results?.[0]
    if (r?.ok) message.success('抽奖完成，详情里可看结果')
    else message.error(r?.error || '抽奖失败')
    await load()
  } catch (e: any) {
    message.error(`抽奖失败：${errText(e, '请求失败')}`)
  } finally {
    busy[a.id] = false
  }
}

async function refreshStatus(a: WebAccount) {
  if (busy[a.id]) return
  busy[a.id] = true
  try {
    await client.get(`/web-accounts/${a.id}/status`)
    message.success('已刷新')
    await load()
  } catch (e: any) {
    message.error(`刷新失败：${errText(e, '请求失败')}`)
  } finally {
    busy[a.id] = false
  }
}

// 抽屉详情也有竞态：先开 A 再开 B 时，A 的慢响应晚到会把 B 的抽屉
// 写成 A 的签到/抽奖数据。与列表 load() 同款领号判废。
let detailSeq = 0
async function openDetail(a: WebAccount) {
  const seq = ++detailSeq
  detailOpen.value = true
  detailLoading.value = true
  detail.value = null
  detailError.value = ''
  try {
    const { data } = await client.get(`/web-accounts/${a.id}/status`)
    if (seq !== detailSeq) return
    detail.value = data
    detailError.value = ''
  } catch (e: any) {
    if (seq !== detailSeq) return
    detailError.value = errText(e, '读取详情失败')
  } finally {
    if (seq === detailSeq) detailLoading.value = false
  }
}

// 非搭子通道（四条直连通道）的数据由各自子组件自己拉，走自己的接口；
// 这里只负责搭子的网页账号池。**四个都要列**——早先只判了 TRAE/千问，
// 在 Qoder / WorkBuddy 通道下打开本页会去打搭子的 /web-accounts 与
// /login-url（无账号时 502/空数据），纯属多余请求。
const isDirectView = () => isTw.value || isQw.value || isQd.value || isWb.value

onBeforeUnmount(() => {
  alive = false
  cancelAddDialog()
})
onMounted(async () => {
  if (isDirectView()) return
  await Promise.all([load(), loadLoginInfo()])
})

// 切通道重拉
watch(() => channelStore.current, async () => {
  if (isDirectView()) return
  await Promise.all([load(), loadLoginInfo()])
})
</script>

<style scoped>
/* 千问账号卡里的积分池小卡 .qw-pool 已收敛到全局 style.css */
.poll-bar {
  background: var(--lab-surface-2);
  border: 1px solid var(--lab-border);
  border-radius: var(--lab-radius-sm);
}
.upload-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
@media (max-width: 575px) {
  .upload-row :deep(.ant-btn) {
    width: 100%;
  }
}
</style>
