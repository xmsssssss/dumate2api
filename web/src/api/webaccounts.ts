export interface CookieSummary {
  has_bduss: boolean
  has_console?: boolean
  has_stoken: boolean
  has_ptoken: boolean
  bduss_tail: string
  console_tail?: string
  baiduid: string
}

export interface WebAccount {
  id: number
  name: string
  created_at: number
  updated_at: number
  enabled: boolean
  uid: string
  nickname: string
  last_login_ok_at: number | null
  last_error: string
  /** 出站代理（脱敏形态：带 user:pass 的不出明文；'' = 未配置） */
  proxy: string
  checkin: {
    last_at: number | null
    last_result: string
    total_times: number | null
    sign_in_days: string[]
    month_points: number | null
  }
  lottery: {
    remaining: number | null
    last_at: number | null
    last_result: string
    my_prizes: any[]
  }
  points: { left: number; total: number; used: number } | null
  points_at: number | null
  cookie_len: number
  cookie_summary: CookieSummary
}

export interface LoginUrlInfo {
  url: string
  steps: string[]
  note: string
  recommended_mode: 'helper'
  helper_available?: boolean
  helper_download_url?: string
  remote_browser_available?: boolean
}

export interface BrowserLoginSession {
  active?: boolean
  status: 'idle' | 'waiting' | 'success' | 'saved' | 'failed' | 'cancelled'
  mode: 'helper'
  message?: string
  session_id?: string
  login_url?: string
  has_cookie?: boolean
  pairing_code?: string
  helper_download_url?: string
  account?: WebAccount
}

export interface RemoteBrowserSession {
  active?: boolean
  mode: 'remote'
  session_id?: string
  status: 'idle' | 'waiting' | 'saving' | 'saved' | 'failed' | 'cancelled'
  message?: string
  width?: number
  height?: number
  expires_at?: number
  account?: WebAccount
}

export interface DesktopAuthImportPayload {
  authContent: string
  cookieKeyBase64: string
  name?: string
}

export interface DesktopAuthImportResult {
  ok: boolean
  cookie_count: number
  skipped_domains: number
  account: WebAccount
}

export interface AccountStatus {
  id: number
  name: string
  expired: boolean
  checkin: {
    has_issued?: boolean
    total_times?: number | null
    sign_in_days?: string[]
    month_points?: number | null
    error?: string
  }
  lottery: {
    remaining_draws?: number
    prizes?: any[]
    my_prizes?: any[]
    winning_records?: any[]
    error?: string
  }
  points: {
    left?: number
    total?: number
    used?: number
    subscribed?: boolean
    throttled?: boolean
    packages?: any[]
    error?: string
  }
  tasks: any[] | { error: string }
}

export interface CheckinResult {
  id: number
  name: string
  ok: boolean
  already?: boolean
  error?: string
  expired?: boolean
}

export interface PoolAccount {
  id: number
  name: string
  nickname: string
  enabled: boolean
  last_error: string
  points: number | null
  checkin_result: string
}

// 注：任务执行历史（TaskRunRow，来自 data/task-runs.jsonl）的类型已随
// 「任务记录」页并入「积分明细」而移除。那个接口（/web-accounts/tasks/runs）
// 后端仍在，但前端不再调用——积分明细读的是统一记录流（api/records.ts 的
// ActivityRecord），task-runs.jsonl 的内容是它的真子集。

export interface PoolData {
  gateway_port: number
  gateway_online: boolean
  health: {
    accounts_total: number
    accounts_ready: number
    accounts: Array<{
      name: string
      enabled: boolean
      cooling: boolean
      token_expires_in_s: number | null
    }>
  } | null
  accounts: PoolAccount[]
}
