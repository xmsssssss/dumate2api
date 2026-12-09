# Changelog

本项目的显著改动都记在这里。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

> 2026-11 之前各落地批次的完整实测记录（依据、验证命令、踩坑细节）在
> [docs/LANDING-ARCHIVE-2026-11.md](docs/LANDING-ARCHIVE-2026-11.md)，
> 按日期命名的 `CHANGES-*.md` 为当时的单次会话存档，不再逐条搬进本文件。

## Unreleased

### Fixed

- DuMate 桌面优先模式使用发现的后端端口转发请求；30 秒后按需重新发现，显式端口优先，网页凭证模式不探测桌面。
- 网页账号页与仪表盘使用同一口径显示账号池数量，探活使用公开入口已配置的内部网关地址。

### Added

- **WSL 下搭子账号可自动登录**（`src/login-browser.js`）：WSL 里通常没有 Linux 浏览器，
  原先只能手动粘 cookie。现在改用 **CDP 桥接**——用 PowerShell 在 Windows 宿主拉起 Edge
  （独立 profile + 远程调试端口），Node 侧 `chromium.connectOverCDP` 连上读 cookie。
  - playwright 的 stdio 管道跨不了 WSL/Windows 边界，CDP 走 TCP 可以（WSL2 localhost 转发实测可达）
  - 零安装、零 sudo：只用宿主已有的 Edge/Chrome
  - 取消/成功后自动关闭 Windows 侧浏览器进程，不碰用户的日常 Edge
  - 端口默认 9333，`DUMATE_WSL_CDP_PORT` 可改
  - 新增 `test/unit/login-browser-wsl.test.js`（7 项，锁路径换算与探测语义）

### Changed

- 手动粘贴的引导文案改准：原先写「全选复制所有 cookie」——DevTools 的 Cookie 表格
  不支持多选，且 `BDUSS` 是 HttpOnly 拿不到。改为「Network 面板找 Request Headers 的 Cookie 行」。

## [2.2.0] - 2026-12-06

> 吸收上游 v2.2.0 的前端、协议兼容、保活与仓库整理更新；本 fork 继续保留唯一公开端口
> `9080`、内部网关 `18081`、登录助手、桌面认证文件上传和原 `data/` 数据目录。

### Added

- **前端自驱改进 13 轮**：三档断点响应式修复、共享空态与状态组件、耗时操作在途锁与竞态守卫、
  `--lab-*` token 体系统一、AntD 按需注册、ECharts 移出首屏、触屏命中区和长文本截断。
- **前端续轮 14-18**：浅色主题选中态与焦点环、移动端导航浮层与软键盘弹窗、
  首次引导与危险操作确认、图标一致性、表格密度和日期/CSV 共享设施。
- **开发态假数据**：`pnpm --dir web run dev:mock` 使用 `web/src/mock`，未覆盖的接口代理到
  死端口，避免误读真实生产数据。
- **发行包校验**：Release 附带 `dumate2api-v<版本>.zip.sha256`，并保留 POSIX 可执行位。

### Fixed

- **搭子 growth-plan 裸 403 自动换域重试**：生产域返回 `403 {"error":"forbidden"}` 时自动换
  `dumate.baidu.com` 重试一次；业务 403/401/5xx 和网络错误不换。
- **手动添加搭子账号校验失败不再跳登录页**：只有管理端会话失效才返回 401。
- **viewer 深链空白与 WorkBuddy 账本 `200 + ok:false` 渲染崩溃**。
- **仪表盘超长来源标签横向溢出**，以及手机宽度主题按钮命中宽度不足。
- **Node 22 定时器**：被 `await` 的签到、余额刷新与超时定时器不再 `unref`。
- **国际版选中态浅色主题对比度**。

### Changed

- **协议兼容与保活修复**：合入上游 OpenAI `max_completion_tokens` 归一化、
  WorkBuddy 保活模块路径和额度失败不写零等修复。
- **内部调研/过程文档不再入库**；发布、验证与环境变量说明拆到 `docs/`。
- **`stable/` 冻结快照退役**：删除快照目录、同步脚本和发布流程。
- **发行包布局**：保留 `compose.yaml`、`.env.example`、`login-helper/` 与单端口入口，
  排除 `data/`、`web/src`、测试和开发探针。

## [2.1.0] - 2026-12-03

> 吸收上游 v2.1.0 的发行与 Node 22 稳定性修复；继续保留本 fork 的单端口、登录助手和本地数据目录。

### Added

- **发行包**：`pnpm release:package` 生成可解压运行的 ZIP 与 SHA-256 校验文件；包内含已构建前端、
  `playwright-core`、`login-helper/`、`compose.yaml` 和启动脚本，不包含 `data/`。
- **自动发布**：推送 `v*` tag 后，GitHub Actions 构建、运行离线回归、校验产物并创建 Release。
- **干净检出验证**：`test/verify-channel.js` 在没有历史请求时自动播种临时数据，CI 不再依赖本机 `data/`。

### Fixed

- **Node 22 定时器**：被 `await` 的签到、余额刷新和超时定时器不再 `unref`，避免事件循环清空后任务静默中断。
- **Node 22 回归测试**：`.ts` 单测在 Node 22 使用内置类型擦除回退，不再因 `ERR_UNKNOWN_FILE_EXTENSION` 失败。
- **WorkBuddy 时区测试**：6004 额度窗口墙钟按北京时间生成，UTC CI 下结果稳定。
- **ZIP 权限**：发行包可写入 POSIX 可执行位；Windows 本机打包时 `.sh` 回退为 `0755`，`start.sh` 解压后可直接执行。
- **Windows 发行包入口**：`start.bat` 改为调用 `start-dev.bat`，保持公开 `9080` 与内部 `18081` 的单端口部署拓扑。

## [2.0.0] - 2026-11-23

> 合入上游 2.0.0。`stable/` 快照退役，fork 的单端口与数据挂载保持不变。

### Added

- **README**：补充 npm 安装与前端构建说明。

### Changed

- **Windows 启动**：托盘和 `start-dev.bat` 都从 `src/` 启动，管理页面和模型 API 共用 `9080`，内部网关监听 `127.0.0.1:18081`。
- **保留 fork 部署**：`compose.yaml` 仍只发布 `9080`，挂载原 `DUMATE_DATA_DIR`（默认 `./data`）；Windows 登录助手和桌面认证文件上传保持不变。

### Removed

- **`stable/` 冻结快照退役（破坏性）**：删除 `stable/`（106 文件）——它已落后主目录 133 个文件、
  且不含管理端，无法独立成一套服务。同步删除 `scripts/snapshot-closure.js` 与
  `docs/STABLE-SNAPSHOT.md`，发布流程随之取消。
  - `src/service-identity.js` 的 `-stable` 后缀判定保留（正常检出不带该后缀），
    注释标注为历史遗留；`DUMATE_ROLE` 仍可显式指定任意 role。
  - 历史归档文档（`LANDING-ARCHIVE`、`GITHUB-*`、`FUSION-*` 等）保留原文，仅两份活指导文档
    （`LANDING-2026-11-16.md`、`DEV-CHECKLIST-2026-11-04.md`）加了退役横幅。

### Fixed

- **OpenAI Chat**：将 `max_completion_tokens` 归一为 `max_tokens`；同时传入时取较大值，再按通道预算约束处理，避免兼容客户端请求失败或预算丢失。
- **WorkBuddy 保活**：修正 `channel-pool` 模块路径，恢复账号池额度写回，并验证查询失败的账号不会写成零额度。

## [1.1.0] - 2026-11（历史）

五通道（搭子 / 千问办公 / TRAE Work / Qoder / WorkBuddy）+ 三协议网关，逐批落地记录见
[docs/LANDING-ARCHIVE-2026-11.md](docs/LANDING-ARCHIVE-2026-11.md)。

[Unreleased]: https://github.com/xmsssssss/dumate2api/compare/v2.2.0...HEAD
[2.2.0]: https://github.com/xmsssssss/dumate2api/releases/tag/v2.2.0
[2.1.0]: https://github.com/xmsssssss/dumate2api/releases/tag/v2.1.0
[2.0.0]: https://github.com/xmsssssss/dumate2api/releases/tag/v2.0.0
