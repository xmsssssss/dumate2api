# dumate2api

> 架构与代码详解见 [ARCHITECTURE.md](ARCHITECTURE.md)，开发约定与踩坑清单见 [CLAUDE.md](CLAUDE.md)，面向使用者的完整说明见 **[用户使用手册](docs/USER_MANUAL.md)**。

![license](https://img.shields.io/badge/license-MIT-green)
![node](https://img.shields.io/badge/node-%3E%3D18-brightgreen)
![platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Docker-blue)
![deps](https://img.shields.io/badge/gateway%20deps-0-brightgreen)

**五条上游 → 三协议网关（含 Responses）。** 把百度搭子（DuMate）、千问办公、TRAE Work、Qoder、WorkBuddy 统一转成 **OpenAI / Anthropic / Google 兼容 API**，供 Codex CLI、Claude Code、cc-switch 等客户端使用；附带深色控制台管理账号、签到、积分与请求埋点，另有 **MCP stdio / CLI** 两种免 HTTP 的使用形态。

Docker 部署只发布一个端口：管理页面和模型 API 共用 `9080`。所有模型端点强制校验 API Key；项目同时提供账号与凭证管理、签到、积分、额度和请求日志。

<p align="center">
  <img src="assets/screenshots/dashboard.png" alt="管理端仪表盘" width="860" />
</p>

## 主要能力

- **OpenAI / Anthropic / Google 兼容**：覆盖 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 与 Google Generative Language。
- **五通道路由**：通过模型名前缀显式选择上游，未知前缀返回 `400`，不做静默回落。
- **凭证自持**：网关进程内直连上游，不依赖官方桌面程序常驻；Qwen 与 Qoder 的签名逻辑在本地完成。
- **强制鉴权**：管理端签发的 `dmk_...` 密钥或 `DUMATE2API_KEY` 环境密钥才能访问模型端点。
- **管理能力**：账号登录、模型与额度、签到详情、积分流水、用量统计、请求日志、聊天测试台、区域视图。
- **Docker 部署**：单个容器同时运行网关与管理端，前端在镜像构建阶段生成，数据统一持久化到 `./data`。

## 架构

```mermaid
flowchart LR
  OA[OpenAI / Responses] --> GW[dumate2api]
  AN[Anthropic] --> GW
  GG[Google Generative Language] --> GW
  GW --> DM[DuMate]
  GW --> QW[QwenWork]
  GW --> TW[TRAE Work]
  GW --> QD[Qoder]
  GW --> WB[WorkBuddy]
```
Codex CLI ──── OpenAI / Responses ─┐
Claude Code ──── Anthropic ────────┼──→ DuMate2API :9080 ──┬──→ 百度搭子（网页凭证 / 本地 :8980）
任意客户端 ──── Google ────────────┘                       ├──→ 千问办公（进程内直连）
                                                          ├──→ TRAE Work（进程内直连，cn / intl）
                                                          ├──→ Qoder（进程内直连，cn / global）
                                                          └──→ WorkBuddy（进程内直连，cn / global）
```

## 特性

- **三协议 + Responses** —— OpenAI / Anthropic / Google 全覆盖，含 Codex CLI 0.155+ 只认的 `responses` 线格式；流式输出、原生工具调用、图像输入、缓存命中用量全链路保真
- **五通道前缀分流** —— 靠模型名前缀显式路由，未知前缀直接 400，不静默回落；另有 `qianfan/` 千帆原生透传（唯一支持 JSON mode 的端点）、`qwen-acp/` 千问 ACP 会话、`traebao/` TRAE 宝链路、`dm-auto-model/` 搭子自动三档
- **零客户端依赖** —— 五条通道凭证均自持；千问与 Qoder 的签名是纯本地算法，WorkBuddy 的浏览器只是授权面，都不需要官方客户端常驻
- **网关零第三方依赖** —— 只用 Node 内置模块（`playwright-core` 仅管理端浏览器登录器使用）
- **深色控制台** —— 仪表盘、用量统计（含请求日志）、积分明细（含余额趋势）、模型管理、媒体与搜索、聊天测试台、运维（日志 + 告警）、数据管理（备份 + 存储）、账户管理（admin / viewer 双角色）
- **签到与积分** —— 签到幂等、可定时、支持补签；抽奖消耗不可逆，只留手动
- **账号迁移工具** —— 备份与还原、账号导入导出、五通道软删除回收站（30 天可恢复）

## 快速开始

**方式一：下载发行包**——[Releases](https://github.com/xmsssssss/dumate2api/releases) 中的
`dumate2api-v<版本>.zip` 已包含构建后的管理端、`playwright-core`、`login-helper/` 与启动脚本。
解压后只需要 Node.js 18+，不需要安装 pnpm 或重新构建前端：

```bash
sha256sum -c dumate2api-v2.4.0.zip.sha256
unzip dumate2api-v2.4.0.zip && cd dumate2api-v2.4.0
./start.sh              # macOS / Linux（Windows 双击 start.bat）
```

Windows 可运行 `start.bat`。发行包不包含 `data/`，首次启动仍会在当前目录创建运行时数据。

**方式二：从源码启动**：

```powershell
git clone <repo-url> && cd dumate2api
pnpm install
pnpm --dir web install
pnpm --dir web run build
start-dev.bat
```

macOS / Linux 使用 `./start.sh` / `./stop.sh` / `./restart.sh`，默认语义相同：内部网关 `18081`，唯一公开入口 `9080`。

```bash
./start.sh              # 后台启动内部网关 + 公开管理端
./start.sh --foreground # 前台运行内部网关，日志直接打终端
./stop.sh               # 停止内部网关 + 管理端
./restart.sh            # 先停后起
```

首次启动管理端会打印随机管理员口令，**只显示一次**。打开 `http://127.0.0.1:9080` 即可访问管理页面和模型 API。

> **npm 也能用**：`npm install` / `npm --prefix web install` / `npm --prefix web run build`。仓库入库的是 `pnpm-lock.yaml`，同一份检出请选定一种包管理器，不要混用锁文件。

**平台边界**：网关本体与四条直连通道（千问 / TRAE / Qoder / WorkBuddy）是纯 Node，macOS / Linux **全功能可用**，默认走**网页凭证链路**（不依赖任何桌面客户端）。唯一跑不了的是**桌面后端链路**（`DUMATE_DUMATE_SOURCE=auto/desktop`）——它要拉起 `dumate-main-server.exe`（DuMate 桌面客户端的 Windows 后端），macOS / Linux 没有这个安装包；管理端「登录态」页在该平台会明确标注「桌面客户端仅支持 Windows」，不会给出 `D:\` 假路径让你排查。

自检：

```bash
curl http://127.0.0.1:9080/health     # 看 channels 里各通道的 ready 状态
```

**默认凭证来源是网页池**：网关启动时不探测、也不拉起桌面后端。要跑搭子通道，先在管理端「账号管理」登录一个网页账号（或粘贴 cookie）；想用桌面登录态则设 `DUMATE_DUMATE_SOURCE=auto`。千问 / TRAE / Qoder 走 OAuth；WorkBuddy 在「账号管理」页用「浏览器登录」（浏览器只是授权面，token 由上游签发），多账号每个账号各走一遍。全部无需官方客户端。

`web/dist` 不进仓库；未构建时管理端仍能启动，只是页面 404 并提示 `web/dist/index.html missing`。

**MCP / CLI（不经 HTTP，stdio 即信任边界）**：

```bash
pnpm mcp                   # MCP stdio 模式，挂进 Claude Desktop 等宿主
pnpm cli "问题"            # CLI 单次问答；不带参数进交互式 REPL
```

两者进程内走网页凭证池（多账号轮询 + 故障转移全套复用），**不经 API Key 鉴权**——stdin/stdout 边界就是信任边界，只在本机使用。

## Docker 部署

### Linux 拉取预构建镜像（推荐）

GitHub Actions 在 `main` 推送后运行两组 CI，全部通过后发布 Linux AMD64 和 ARM64 镜像。也可在 Actions 的 `ci` 页面选择 `main` 手动运行。管理端、模型网关、前端、Chromium 和登录助手都在镜像中。

在原项目目录操作，保留原有 `.env` 和 `data/`。首次使用新版 Compose 时，若旧 `.env` 指向 `dumate2api:local`，只需改这一行：

```dotenv
DUMATE_IMAGE=ghcr.io/xmsssssss/dumate2api:latest
```

全新部署可直接使用仓库的 `compose.yaml`，需要自定义配置时再复制 `.env.example`。首次启动与后续更新使用同一组命令：

```bash
docker compose pull && docker compose up -d --no-build --pull never
docker compose ps
```

拉取失败时，以上命令会保留运行中的容器。回退时将 `DUMATE_IMAGE` 末尾的 `latest` 改为 `sha-<完整的 40 位提交号>` 并重新执行更新命令。只有成功发布过镜像的提交才可用。

### 本地构建（可选）

需要部署本地源码时，在 `.env` 中设置 `DUMATE_IMAGE=dumate2api:local`，执行 `docker compose up -d --build`。下面的镜像源和依赖源设置仅用于本地构建。

默认构建配置已经针对国内网络做了加速：Node 基础镜像走 DaoCloud 镜像，npm/pnpm 使用 npmmirror，Debian apt 使用华为云 HTTP 镜像，并启用下载重试。HTTP 只用于软件索引和下载，安装包仍由 Debian 的 GPG 签名校验；这样在运行时镜像尚未安装 CA 证书时也能完成首次更新。依赖安装层和 apt 包缓存会被复用，后续只改业务代码不会重新下载 Chromium 和前端依赖。

如果服务器使用其他镜像服务，或需要完全走官方源，可在 `.env` 中覆盖：

```dotenv
DUMATE_NODE_IMAGE=node:24-bookworm-slim
DUMATE_NPM_REGISTRY=https://registry.npmjs.org
DUMATE_DEBIAN_MIRROR=http://deb.debian.org/debian
DUMATE_DEBIAN_SECURITY_MIRROR=http://deb.debian.org/debian-security
```

修改这些构建参数后需要重新构建镜像：

```powershell
docker compose up -d --build
```

唯一公开入口：

```text
http://127.0.0.1:9080
```

- `/` 和 `/api/admin/*`：管理页面与管理 API
- `/v1/*`、`/v1beta/*`、`/responses`、`/messages` 等：模型 API
- `/health`、`/ping`、`/metrics`：健康检查与指标

容器内的模型网关监听 `127.0.0.1:18081`，仅供同容器管理端转发，不会发布到宿主机。宿主机端口映射始终只有一个。

首次启动时，管理端会在容器日志中打印一次 `admin` 初始密码：

```powershell
docker compose logs -f dumate2api
```

容器默认共享 `/app/data`，宿主机对应目录为 `./data`。停止服务不会删除账号、Cookie、API Key、日志或管理员状态：

```powershell
docker compose down
```

### 自定义端口与数据目录

默认配置可直接运行。需要修改端口、监听地址或数据目录时，编辑现有 `.env`。仅首次创建时执行：

```powershell
Copy-Item .env.example .env
```

编辑 `.env` 后重新启动：

```powershell
docker compose up -d --no-build --pull never
```

常用 Compose 变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `DUMATE_BIND_ADDR` | `127.0.0.1` | 唯一公开端口的宿主机监听地址 |
| `DUMATE_GATEWAY_PORT` | `9080` | 唯一公开端口的宿主机端口 |
| `DUMATE_DATA_DIR` | `./data` | 账号、密钥、日志和管理状态的持久化目录 |
| `DUMATE_IMAGE` | `ghcr.io/xmsssssss/dumate2api:latest` | Compose 使用的镜像名，本地构建可设为 `dumate2api:local` |
| `DUMATE_NODE_IMAGE` | `docker.m.daocloud.io/library/node:24-bookworm-slim` | 构建使用的基础镜像；无法访问国内镜像时可改回 `node:24-bookworm-slim` |
| `DUMATE_NPM_REGISTRY` | `https://registry.npmmirror.com` | pnpm 依赖源 |
| `DUMATE_PNPM_VERSION` | `10` | 构建阶段使用的 pnpm 版本 |
| `DUMATE_DEBIAN_MIRROR` | `http://repo.huaweicloud.com/debian` | Debian 主软件源 |
| `DUMATE_DEBIAN_SECURITY_MIRROR` | `http://repo.huaweicloud.com/debian-security` | Debian 安全软件源 |

远程服务器部署时，在 `.env` 中设置：

```dotenv
DUMATE_BIND_ADDR=0.0.0.0
DUMATE_GATEWAY_PORT=9080
```

然后访问 `http://<服务器IP>:9080`。公网环境必须在防火墙或反向代理层再加 TLS、来源限制和访问控制；管理端登录 Cookie 不应长期通过明文 HTTP 传输。

### 容器中的账号登录

容器支持四种添加账号方式，优先推荐**远程浏览器（免下载）**：

1. **远程浏览器（免下载，推荐）**：在管理端「账号管理 → 添加账号 → 远程浏览器（免下载）」直接点击「启动远程浏览器登录」。容器内置无头 Chromium，会把真实百度登录页画面通过当前 `9080` 端口实时流式传回弹窗，直接在页面里扫码、短信或密码登录即可，无需下载任何脚本或插件。
2. **浏览器登录助手（Windows 本机 Chrome/Edge）**：

1. 打开管理端，进入“账号管理 → 添加账号 → 浏览器登录助手”。
2. 下载登录助手 ZIP 并解压。压缩包包含 `start-login-helper.cmd`、`dumate-login-helper.ps1` 和说明文件。
3. 在管理页生成一次性配对码。配对码 15 分钟内有效，只能使用一次。
4. 双击 `start-login-helper.cmd`，输入当前管理端地址和配对码。
5. 助手会用独立的临时 Chrome/Edge 配置打开真实百度登录页。完成登录后，助手读取 Cookie 并提交给管理端。

以上两种方式都不依赖浏览器插件，也不对百度页面做 HTML/JS 改写。服务端会调用上游账号信息接口验证，验证成功后才会写入账号池；配对码和 Cookie 不会出现在轮询接口中。

3. **认证文件上传**与 **4. 手动粘贴**（从 F12「网络 → 请求标头」复制完整 `Cookie:`，注意 `BDUSS` 为 `HttpOnly` Cookie，不能通过 `document.cookie` 获取）作为备用方式。认证文件上传需先在 DuMate 桌面端完成登录，再在管理页选择下面两个文件：

```text
%APPDATA%\qianfan-desktop-app\auth.json
%APPDATA%\qianfan-desktop-app\.cookie-key
```

`.cookie-key` 是隐藏文件，可在资源管理器开启“显示隐藏的项目”，或按 `Win+R` 输入 `%APPDATA%\qianfan-desktop-app` 直接打开目录。服务端解密后只保存可用的登录 Cookie，原始上传文件不会落盘。

默认导入当前激活的个人账号。勾选“导入客户端已登录的全部账号”后，同一份文件中的多个账号会分别导入，已存在的账号会跳过。

账号上游仍共用 `DUMATE_PROXY`。如果容器访问百度接口需要代理，请在 `.env` 中配置容器内可达的代理地址：

```dotenv
DUMATE_PROXY=http://172.17.0.1:7897
```

容器里的 `127.0.0.1` 指容器自身，不能直接访问宿主机代理。Linux 可用 Docker 网桥地址（常见为 `172.17.0.1`）或宿主机内网地址；macOS / Windows 可使用 `host.docker.internal`。修改代理后，使用现有镜像重新创建容器：

```powershell
docker compose up -d --no-build --pull never
docker compose logs -f dumate2api
```

登录助手不经过服务器登录代理页，但最终账号验证仍由容器访问百度接口。若返回网络错误，先检查容器到百度接口或代理的连通性：

- `ENOTFOUND` / `EAI_AGAIN`：容器 DNS 或代理域名解析失败。
- `ECONNREFUSED`：代理地址不可达，或代理端口写错。
- `ETIMEDOUT` / `ECONNRESET`：容器到代理的网络超时，或被代理主动断开。

只重启旧容器不会更新镜像或登录助手下载包。请按上面的预构建镜像更新步骤操作。

## 首次登录与 API Key

1. 打开 `http://127.0.0.1:9080`，用户名使用 `admin`。
2. 从 `docker compose logs` 取得首次启动时打印的随机密码并登录。
3. 在“账号管理”中切换到目标通道，添加账号、完成 OAuth，或导入 Cookie / Token。
4. 在“API Key”页面创建密钥并妥善保存。签发的密钥形如 `dmk_...`。
5. 也可以在 `.env` 中设置固定密钥 `DUMATE2API_KEY=...`，然后执行 `docker compose up -d` 使其生效。

> **鉴权已强制开启。** 除 `/health`、`/ping` 等探针外，所有模型端点都必须带密钥。`DUMATE_REQUIRE_KEY` 已废弃；即使设为 `0`，也只会打印警告，不能关闭鉴权。

同一端口上的健康检查：

```powershell
curl http://127.0.0.1:9080/health
```

最小请求示例：

```powershell
$env:DUMATE_API_KEY = 'dmk_...'
curl.exe http://127.0.0.1:9080/v1/chat/completions `
  -H "Authorization: Bearer $env:DUMATE_API_KEY" `
  -H "Content-Type: application/json" `
  -d '{"model":"model-text","messages":[{"role":"user","content":"hello"}]}'
```

## 通道与模型路由

| 通道 | 模型前缀 | 上游 | 凭证方式 | 官方客户端 |
|---|---|---|---|---|
| **百度搭子**（DuMate） | 无前缀，默认 | 网页接口 / 本地 `:8980` | 网页 Cookie；可选桌面登录态 | **否**（`DUMATE_DUMATE_SOURCE=auto` 才用桌面链路） |
| **千问办公**（QwenWork） | `qwen/` | 云端网关，进程内直连 | 自持 OAuth Device Flow | **否**（签名纯本地） |
| **TRAE Work** | `traework/` | 云端网关，进程内直连 | 自持 OAuth，国内 / 国际双区域 | 否 |
| **Qoder** | `qoder/` | 云端网关，进程内直连 | 自持 OAuth Device Flow，国内 / 国际 | **否**（签名纯本地） |
| **WorkBuddy** | `workbuddy/` | 腾讯 Copilot 系，国内 / 国际双区域 | 浏览器授权 / 导入客户端认证文件 / 粘贴 token | **否**（浏览器只是授权面） |

| 调用方传的模型名 | 路由到 |
|---|---|
| `model-text`、`glm-5` 等无前缀模型 | 百度搭子 |
| `qwen/pro`、`qwen/flash` | 千问办公 |
| `traework/glm-5.2` | TRAE Work |
| `qoder/gfmodel` | Qoder |
| `workbuddy/<模型 ID>` | WorkBuddy，区域由账号决定 |
| `qianfan/qwen3.5-35b-a3b` | 千帆原生透传（唯一支持 `response_format` JSON mode；模型名必须是千帆原生名） |
| `dm-auto-model/text.L0` 等 | 搭子自动三档（档位编码在模型名里，全名透传） |
| `qwen-acp/<模型>` / `traebao/<模型>` | 千问 ACP 会话 / TRAE 宝链路（进阶用法见 [CLAUDE.md](CLAUDE.md)） |
| 未知前缀，如 `qwn/pro` | **返回 400，不静默回落** |

WorkBuddy 支持国内与国际区域，实际可用模型以管理端和 `GET /v1/models` 为准。Qoder 零额度时聊天可能挂起，使用前先确认签到与余额；其模型倍率差异较大，调试时优先选择低倍率档。

通道配置与自动签到（默认关闭）见 [Qoder 指南](docs/CHANNEL-QODER.md) 和 [WorkBuddy 指南](docs/CHANNEL-WORKBUDDY.md)。

> **WorkBuddy** 是腾讯 Copilot 系 AI 编程助手（与 CodeBuddy 同源），**双区域独立账号池**：国内 WorkBuddy（`copilot.tencent.com`）与国际 WorkBuddy AI（`workbuddy.ai`），端点、模型表、凭证域都不通用。模型名前缀 `workbuddy/`（如 `workbuddy/glm-5.3`），上游是标准 OpenAI SSE，流式原样透传；图像输入透传天然支持。要点：
>
> - **登录走浏览器授权**（账号管理页「浏览器登录」）：浏览器只是授权面，token 由上游按 CLI 形态签发——多账号即每个账号各走一遍（换账号或无痕窗口），不依赖官方客户端的单一登录态
> - **签到仅国内版**（幂等、可定时）；国际版如实显示「不支持」，不是错误
> - **风控连坐保护**：账号级受限（11140）默认**不换号**、整区域暂停一段时间——出口指纹被上游扫到时，换号等于把同一指纹挨个报给风控；宁可少服务一会儿，也别把账号送走
> - **国内 CLI 对话当前不实时扣套餐**（公测/活动口径）：计费探针 `delta=null` 是如实测量，不是故障；FEFO 临期优先仍有意义（套餐包会到期作废）
> - 另有模型目录外的**成长任务补领**与 6004 额度窗口探针（管理端手动入口，自动清扫默认关）
>
> 细节与实测数据见 [docs/CHANNEL-WORKBUDDY.md](docs/CHANNEL-WORKBUDDY.md)。

## 客户端配置

| 客户端 | API 格式 | Base URL | Key | 模型 |
|---|---|---|---|---|
| Claude Code | Anthropic | `http://127.0.0.1:9080`，不要追加 `/v1` | `dmk_...` | `model-text` |
| Codex CLI | OpenAI Responses | `http://127.0.0.1:9080/v1` | `dmk_...` | `model-text` |
| 通用 OpenAI 客户端 | Chat Completions | `http://127.0.0.1:9080/v1` | `dmk_...` | `model-text` |
| Google 客户端 | Generative Language | `http://127.0.0.1:9080` | `dmk_...` | 通过 `/v1beta/models` 获取 |

Codex CLI `config.toml` 示例：

```toml
model_provider = "dumate"
model = "model-text"

[model_providers.dumate]
name = "DuMate local proxy"
base_url = "http://127.0.0.1:9080/v1"
wire_api = "responses"
requires_openai_auth = true
env_key = "DUMATE_API_KEY"
```

启动 Codex 前设置环境变量：

```powershell
$env:DUMATE_API_KEY = "dmk_..."
```

Claude Code 常用环境变量：

```bash
export ANTHROPIC_BASE_URL='http://127.0.0.1:9080'
export ANTHROPIC_AUTH_TOKEN='dmk_...'
export ANTHROPIC_MODEL='model-text'
```

> 管理端「API Key」页的「接入配置」tab 可一键写入 Claude Code / Codex CLI / cc-switch 的本机配置（写入前有 diff 预览，密钥展示打码）。

## API 端点

| 端点 | 协议 / 用途 |
|---|---|
| `POST /v1/chat/completions` | OpenAI Chat Completions |
| `POST /v1/responses`、`POST /responses` | OpenAI Responses，Codex CLI 使用 |
| `POST /v1/messages`、`POST /messages`、`POST /api/v1/messages` | Anthropic Messages |
| `POST .../count_tokens` | Anthropic token 估算（字符数 / 4，仅够客户端算预算） |
| `GET /v1beta/models`、`POST .../generateContent` | Google Generative Language |
| `GET /v1/models`、`GET /health`、`GET /v1/usage` | 模型列表 / 健康检查 / Key 用量 |
| `POST /v1/images/generations`、`/v1/audio/speech`、`/v1/videos/generations` | 搭子生图 / TTS / 视频 |
| `POST /v1/search/web`、`/v1/search/images`、`/v1/voice/polish`、`/v1/files/upload` | 千问搜索 / 图搜 / 语音润色 / 附件上传 |
| `POST /v1/search/agenttool`、`/v1/webfetch`、`/v1/embeddings` | WorkBuddy 工具面 |
| `POST /v1/audio/transcriptions` | 语音转写，`model=dumate-asr` 使用搭子，默认使用 WorkBuddy |

管理端「媒体与搜索」页提供免 Key 试调入口（与聊天测试台同定位，消耗真实额度）。

## 本地运行

要求 Node.js 18 或更高版本。管理端前端源码在 `web/`，`web/dist` 未提交，因此首次本地运行必须先构建：

```powershell
corepack enable
pnpm install
pnpm --dir web install
pnpm --dir web run build
```

也可以用 npm：在项目根目录执行 `npm install`，再执行 `npm --prefix web install` 和 `npm --prefix web run build`。同一份检出请选定一种包管理器，不要混用锁文件。

只调前端布局时可使用假数据模式，不需要启动后端：

```powershell
pnpm --dir web run dev:mock
```

终端一启动内部模型网关：

```powershell
$env:DUMATE2API_HOST = '127.0.0.1'
$env:DUMATE2API_PORT = '18081'
pnpm start
```

终端二启动唯一公开入口：

```powershell
$env:DUMATE_ADMIN_HOST = '127.0.0.1'
$env:DUMATE_ADMIN_PORT = '9080'
$env:DUMATE_ADMIN_GATEWAY_PORT = '18081'
pnpm run admin
```

本地开发同样只访问 `http://127.0.0.1:9080`。管理端会把模型请求转发到内部网关 `18081`。若管理端提示 `web/dist/index.html missing`，说明前端尚未构建。

Windows 日常开发可以使用：

```bat
start-dev.bat
```

`start-dev.bat` 和 Windows 托盘入口 `launcher/dumate2api-tray.vbs` 都运行同一份 `src/`，对外只访问 `9080`，内部网关监听 `127.0.0.1:18081`。旧的 `stable/` 快照和独立启动入口已退役；账号与密钥仍使用原数据目录。

## 管理端

<p align="center">
  <img src="assets/screenshots/usage.png" alt="用量统计" width="420" />
  <img src="assets/screenshots/points.png" alt="积分明细" width="420" />
</p>

<p align="center">
  <img src="assets/screenshots/balance-trend.png" alt="余额趋势（全通道）" width="860" />
</p>

<p align="center"><sub>余额趋势：30 分钟网格抽样 + 逐条余额流水，实测段实线、估计段虚线；窗口消耗是下界、估计值是上界，两者不混算。</sub></p>

<p align="center">
  <img src="assets/screenshots/checkin.png" alt="签到详情（按月/按年）" width="860" />
</p>

<p align="center"><sub>签到详情：每个账号的当月日历 + 全年各月汇总，切换月份即可回看。搭子 / TRAE / Qoder / WorkBuddy 共用同一视图，本地账本覆盖起点如实标出。</sub></p>

<p align="center">
  <img src="assets/screenshots/tasks-lottery.png" alt="签到、任务与抽奖" width="860" />
</p>

<p align="center"><sub>账号管理页：一键签到 / 单账号签到与抽奖 / 跑任务 / 一键抽奖，后台自动轮询的间隔策略如实展示；任务记录并入积分明细的操作流水。</sub></p>

<p align="center">
  <img src="assets/screenshots/models.png" alt="模型管理（通道元信息 / 模型信息表 / 额度卡）" width="860" />
</p>

顶栏切换通道与区域，各页面据此显示对应数据；页面按「用户要回答什么问题」组织，相关的合并为 tab：

| 页面 | 回答什么问题 |
|---|---|
| 仪表盘 | 各通道健康、用量、账号状态、即将过期积分 |
| 模型管理 | 有哪些模型、上下文/输出上限、倍率、额度还剩多少 |
| 积分明细 | 积分从哪来、怎么没的；签到详情按月/按年查看，余额趋势（含临期筛选） |
| 用量统计 / 请求日志 | 同一页两个 tab：趋势（含 TTFB 分布、缓存命中率）与逐条明细（含每条请求花的积分、上游真实模型） |
| 媒体与搜索 | 生图 / TTS / 视频 / 联网搜索 / 图搜的免 key 试调台 |
| 聊天测试台 | 验证某个模型名能不能跑通（真实计费） |
| API Key | 签发密钥、子 Key 配额、接入配置一键写入（含 diff 预览） |
| 登录态 / 账号管理 | 各通道账号池增删、签到任务、导入导出、回收站 |
| 通道风控 | 并发 / 最小间隔 / 重试 / 限流上限，面板值热生效（网关无需重启） |
| 运维 | 运行日志（SSE 实时 + 按天归档导出）与告警 / `/metrics` |
| 数据管理 | 备份与还原（分区导出、脱敏可选项）、存储管理（预览后清理） |
| 账户管理 | 管理员 / 只读（viewer）双角色，操作审计 |

> **五条通道的账各自独立，不能相加**：搭子靠上游账单 + 余额游标，千问是「月度 + 长期」两池，TRAE 是每账号独立 credits，Qoder 是订阅 + 赠送两块（含到期批次账本），WorkBuddy 是套餐剩余额（精确到小数；国内 CLI 对话当前不实时扣套餐）。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `DUMATE2API_HOST` / `DUMATE2API_PORT` | `127.0.0.1` / `9080` | 内部模型网关监听地址与端口；Docker 中为 `127.0.0.1:18081`，不发布到宿主机 |
| `DUMATE2API_KEY` | 空 | env 兜底 API Key；正式签发与管理在管理端「API Key」页。鉴权强制开启，`DUMATE_REQUIRE_KEY` 已废弃 |
| `DUMATE_ADMIN_HOST` / `DUMATE_ADMIN_PORT` | `127.0.0.1` / `9080` | 唯一公开入口的监听地址与端口 |
| `DUMATE_ADMIN_GATEWAY_PORT` | `18081` | 管理端转发到的内部模型网关端口 |
| `DUMATE_ADMIN_DATA` | `<repo>/data` | 管理端数据目录，管理端与网关必须一致 |
| `DUMATE_DUMATE_SOURCE` | `web` | DuMate 凭证来源；`web` 只用网页凭证，`auto` 为桌面优先并回落网页 |
| `DUMATE_UPSTREAM_PORT` | 自动发现 | `auto` 模式下可固定 DuMate 桌面后端端口；未设置时，发现结果缓存 30 秒 |
| `DUMATE_MIN_MAX_TOKENS` | `65536` | 搭子输出预算下限（思维链与正文共用预算） |
| `DUMATE_QWENWORK_AUTOSTART` / `DUMATE_TRAEWORK_AUTOSTART` / `DUMATE_QODER_AUTOSTART` | `auto` | 设为 `off` 可关闭对应通道自动启动 |
| `DUMATE_THROTTLE_MAX_MS` | `600000` | 排队限流冷却上限；管理端「通道风控」页可热改 |
| `DUMATE_AUTO_CHECKIN_HOUR` / `DUMATE_AUTO_CHECKIN_MINUTE` | `9` / `17` | 每日自动签到时间，两个变量需同时设置 |
| `DUMATE_QODER_CHECKIN_HOUR` / `_MINUTE` | `10` / `15` | Qoder 自动签到，面板开关默认关闭 |
| `DUMATE_WORKBUDDY_CHECKIN_HOUR` / `_MINUTE` | `0` / `0` | WorkBuddy 国内版自动签到，默认关闭 |
| `DUMATE_TRAEWORK_LOGIN_PORT` | `18080` | TRAE OAuth 回环回调端口 |
| `DUMATE_METRICS_TOKEN` | 未设 | 设置后要求管理端指标接口带 Bearer token |
| `DUMATE_DESENSITIZE` / `DUMATE_TOOL_OUTPUT_CAP` | 未设 | 出站提示词脱敏 / 超大工具输出截断 |
| `DUMATE_LANGFUSE` / `_URL` / `_KEY` | 未设 | 请求埋点导出到 Langfuse |
| `DUMATE_CORS_ORIGINS` | 空 | 管理端 CORS 白名单；默认为 fail-closed |
| `DUMATE_PROXY` | 空 | 容器出站代理，仅用于访问上游接口；不代理百度登录页 |

完整变量表与通道协议说明见 [CLAUDE.md](CLAUDE.md) 和 `docs/CHANNEL-*.md`。`DUMATE_REQUIRE_KEY` 是已废除的死变量，鉴权恒开。

## 测试与验证

完整离线测试建议使用 Node.js 22.14+ 或 24；前端工具测试通过 `test/ts-module.js`
兼容 Node 24 原生类型擦除与 Node 22 内置类型擦除回退。

全部离线用例（单测 + verify 脚本）**不需要任何运行中的服务**：

```bash
pnpm test                                 # 单测：test/*.test.js + test/unit/*.test.js
pnpm verify                               # 全量回归聚合器：unit + 顶层 test/*.test.js + 全部离线 verify 脚本，全绿才算过
node test/run-all.js --only qoder         # 只跑名字含 qoder 的 verify 脚本
node test/run-all.js --live               # 追加需要运行中服务的用例
pnpm test:smoke                           # 旧 smoke 断言（需网关在线，默认打 9080）
```

单点探针与专项（都离线，改对应模块先跑它们）：

```bash
node test/verify-ccswitch.js              # Codex / Claude / 裸路径 / 模型映射四条链路（需网关在线）
node test/verify-checkin-detail.js        # 签到账本与按月/按年查询
node test/verify-qoder-cosy.js            # 签名算法逐字节比对（Go 参考实现向量）
node test/verify-qoder-throttle.js        # Qoder 限流处置（改 403 口径前必跑）
node test/verify-workbuddy-repair.js      # WorkBuddy「播报即收尾」修复门
node test/verify-stream-error-termination.js  # 直连通道失败不能让网关崩溃
node test/probe-oai.js / probe-anth.js    # 原始 SSE 探针（需网关在线），区分「网关翻译错」和「上游返回错」
```

> `npm test` / `npm run test:smoke` 同样可用。PR 与 `main`/`develop` 推送由 `.github/workflows/ci.yml` 自动跑同一套离线回归（UTC + Asia/Shanghai 双时区）。全量跑偶有因并发负载/环境串扰失败的，**单跑复核——单跑绿就不是回归**。

## 发行

维护者执行 `pnpm release:package` 会生成 `release/dumate2api-v<版本>.zip` 与 `.sha256`。
发行包保留当前 fork 的 `compose.yaml`、单端口 `9080` 部署和 `login-helper/`，排除 `data/`、
`web/src`、测试与开发探针。推送 `v*` tag 时，GitHub Actions 会构建前端、运行离线回归、
校验 ZIP 并创建 Release。打包脚本还会检查 `web/dist` 是否比 `web/src` 新；过期时给出警告，
避免把旧前端带进发行包。

## 数据与凭证

| 文件 | 内容 | 敏感度 |
|---|---|---|
| `keys.json` | API Key（SHA-256 + 明文，明文供管理端查看复制） | 高 |
| `web-accounts.json` | 网页账号，**cookie 明文存** | **高** |
| `*-accounts.json`（qwenwork / traework / qoder / workbuddy） | 直连凭证（含 refresh token） | **高（等同密码）** |
| `admin-users.json` / `admin.secret` | 管理员口令（scrypt）与会话密钥 | **高** |
| `*-trash.json` | 五通道回收站（凭据原样保留，30 天可恢复） | **高** |
| `requests.jsonl` / `activity.jsonl` / `*-credits.jsonl` | 埋点、操作记录、积分归因 | 低（含调用来源 IP/UA，可在通道风控页关闭记录） |

> `data/` 已在 `.gitignore`。**不要提交，不要放进任何备份镜像**——凭证被复制走是直接可用的。凭证文件创建时自动收紧权限（POSIX 0600 / Windows ACL），但这不替代「不要外传」的纪律。管理端「数据管理」页导出备份默认脱敏，含凭据需显式确认。

## 安全建议

- 默认只监听 `127.0.0.1`。需要远程访问时，在反向代理后启用 TLS、身份认证和来源限制。
- API Key 按客户端分配，避免所有调用方共用一个长期密钥。
- 停止服务后再备份 `data/`，并限制备份文件权限。
- 定期检查账号状态、额度、请求日志和异常来源 IP。

## 许可证

[MIT](LICENSE)

---

**免责声明**：本项目是独立的第三方开源项目，与百度、阿里（千问办公、Qoder）、字节（TRAE）、腾讯（WorkBuddy）及 Anthropic、OpenAI、Google 等主体无隶属、合作或背书关系。项目通过协议适配与本机凭证互操作，不破解、不绕过任何付费墙或授权机制，不分发上游二进制资产，也不上传用户数据。凭证与日志只保存在本机。上游协议可能变化，积分自动化也可能违反服务条款并导致账号受限，使用风险由使用者自行承担。本项目按“现状”提供，不附带任何明示或暗示担保。
