# Grok Build Team Usage

本地 / 内网运行的 **Grok Build 多账号用量看板**：汇总多个账号的额度、花费与请求明细。不是官方 Team Admin。

> 仓库：https://github.com/Poiig/cursor-team-usage

## 截图

**账号列表** — 紧凑卡片、额度进度、今日 / 昨日 / 近 30 天花费

![列表页](docs/screenshots/list.png)

**账号详情** — 图表 + 与官方同源的逐次请求表

![详情页](docs/screenshots/detail.png)

## 功能

| 能力 | 说明 |
| --- | --- |
| 多账号 | 所有登录用户可用本机 Grok Build 导入 / OAuth 浏览器登录入池；或用 Reporter 扩展自动上报。每次 OAuth 只开一路；控制台票入池后，按套餐人数上限在「票据」里逐路添加可使用票据。回收会向 Grok Build 注销该会话并从号池删掉 |
| 一键使用 | 网页点「使用」唤起本机 Grok Build，首次记下本机账号再写入目标并重启；可「恢复本机账号」；记入切换日志。没有空闲可使用票据时不能使用 |
| 多用户 | 管理员可创建普通用户；普通用户可看用量、刷新、使用、添加账号和切换日志；编辑/删除名册、导出、用户管理、报表、上报/登录日志仅管理员 |
| 用量总览 | Total / Grok Build Models / Other Models；剩余额度、额度重置、Token 有效至 |
| 详情页 | Grok Bot、日花费 / tokens 图、Top models、请求明细（可 Export CSV） |
| 隐私模式 | 列表邮箱脱敏 |
| 控制台 | 默认 `admin` / `admin`，首次登录强制改密；登录后点右上角头像可改密或退出；忘记密码可在登录页直接重置 |
| 配置 | 仓库根目录 `.env`（模板 `.env.example`）；管理员也可在顶栏「设置」在线编辑并热重载，存储驱动 / 监听地址等仍需重启 |
| 存储 | 默认本地 SQLite（`data/app.sqlite`，含名册、控制台账号、使用人席位）；可选 PostgreSQL；`file` 为遗留 JSON |
| 刷新 | 每个账号按 `AUTO_REFRESH_SEC` 周期同步用量与 events（默认 5 分钟）；到期账号按队列拉取，最多同时 2 路；「刷新用量」立刻刷并重置该周期；额度重置后会补偿刷一次 |

## 快速开始

需要 **Node.js 22+**。依赖安装使用淘宝镜像（见根目录 / `extension/.npmrc`）。

```bash
cp .env.example .env   # Windows: copy .env.example .env
npm install
npm start              # 或 ./up.sh；热重载：npm run dev / ./up.sh --dev
```

浏览器打开 http://127.0.0.1:3780 ，用 `admin` / `admin` 登录并立刻改密。之后可在「用户」页添加普通用户。

### 一键使用本机 Grok Build

1. 管理员在看板「用户」页「一键安装插件」（注入当前 `ACCESS_KEY`）；或已装扩展后用命令面板检查更新。本地桥默认端口 `3781`。
2. 在看板账号卡片点「使用」→ **优先走本机 HTTP 桥**（Agent 模式也可用）→ Grok Build 弹窗确认后，若尚无本机备份则**记下当前账号**，再写入目标账号并重启。没有空闲可使用票据时会提示，管理员也不能发出控制台票。
3. 列表「恢复本机账号」或命令面板「Grok Build Team Usage: 恢复本机账号」可还原首次切换前记下的本机账号。
4. 若桥未启动，会尝试 `cursor://`（常需切到 IDE 模式）；仍失败可在命令面板执行「粘贴切换票据」。
5. 「切换日志」页可查看谁用到了哪个账号（所有登录用户可见）。

```bash
npm run dev    # 热重载
```

### 服务配置

编辑根目录 `.env` 后**重启进程**。进程环境变量优先于 `.env` 文件。管理员也可点顶栏「设置」在线编辑并热重载；存储驱动、监听地址、会话密钥等仍需重启。

| 变量 | 说明 |
| --- | --- |
| `STORE_DRIVER` | `sqlite`（默认）、`postgres`，或遗留 `file` |
| `SQLITE_PATH` | SQLite 库路径，默认 `data/app.sqlite` |
| `DATABASE_URL` | PG 连接串；也可用 `PGHOST` 等拆分变量 |
| `ACCESS_KEY` | Reporter 扩展上报密钥；默认 `ctu-change-me`（**生产请改**）；显式设空则关闭上报 |
| `AUTO_REFRESH_SEC` | 每个账号同步用量 / events 的周期（秒），默认 `300`（5 分钟），`0`=关；到期账号排队拉取，并发 2 |
| `PRO_MAX_USERS` / `PRO_PLUS_MAX_USERS` | Pro / Pro+ 同时活跃使用人数上限，格式 `正常,临期`，默认 `3,3` / `5,5`。使用时还须有空闲可使用票据 |
| `X_MAX_USERS` | The X 通用人数上限，某档未单独配置时沿用，默认 `3,3` |
| `X_PLUS_MAX_USERS` / `X_PREMIUM_MAX_USERS` / `X_SUPER_MAX_USERS` / `X_ULTRA_MAX_USERS` | Plus / Premium / Super / Ultra 各自人数上限，格式同为 `正常,临期` |
| `BLOCK_SPEEDING_SWITCH` | 禁止使用非临期的超速账号；默认 `false`。临期号仍可使用 |
| `SWITCH_APPROVAL` | 使用别人录入的账号须先向录入人发起审批，默认 `true`；`false` 关闭。批准后 24 小时内成功使用一次即作废。录入人本人、管理员、账号的指定使用人免审批；录入人缺失或已禁用时由管理员审批。没有空闲可使用票据时直接失败，不发起审批。账号设置了指定使用人后，名单外的人（管理员除外）不能使用。配置了企微推送时，发起会 @ 审批人，批准或拒绝会 @ 申请人（看板用户名即企微英文名） |
| `MAX_COMPUTERS_24H` | 同一账号近 24 小时设备数告警线（Cursor 超 7 台会拒绝登录），默认 `6`；`0`=不限制。hook 上报和 IDE 定时上报过的电脑都算（刚切入尚未上报的先占位 30 分钟，超时、已切走或已离开则不算）；有 Grok Bot 用量时 Grok Bot 也算一台。仅用于账号卡片展示，以及达上限时在审批行给录入人告警；不再拦截使用 |
| `PUBLIC_BASE_URL` | 看板对外地址，用于一键安装脚本与插件配置 |
| `SESSION_SECRET` | 登录 Cookie 签名；空则首次启动自动生成并写入 `.env` |
| `HOST` / `PORT` | 监听地址端口（默认 `127.0.0.1:3780`） |

启动时自动建表（`members` + `console_admin`）。

PostgreSQL 示例（写入 `.env`）：

```env
STORE_DRIVER=postgres
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/cursor_team_usage
```

## Docker / 本机 WSLc

### 部署机（Docker，GHCR / Docker Hub）

直接拉取镜像，**不在本机构建**。推送 master 时 CI 发布 `latest` 与 commit sha。看板标题旁显示当前运行镜像对应的 git commit 和容器构建时间，便于对照 Actions。镜像同时到 GHCR（`ghcr.io/poiig/cursor-team-usage`）和 Docker Hub（`poiigzhao/cursor-team-usage`）。`docker-compose.yml` 默认拉取 GHCR 的 `latest`，想用 Docker Hub 时把 `image:` 改为 `poiigzhao/cursor-team-usage:latest`：

```bash
cp .env.example .env   # 按需填写 ACCESS_KEY 等
docker compose pull
docker compose up -d
```

打开 http://localhost:3780 。数据在 `./data`（已 gitignore）。包页：https://github.com/Poiig/cursor-team-usage/pkgs/container/cursor-team-usage

若 `pull` 失败，先 `docker login ghcr.io`（Token 需 `read:packages`）。仅本机访问时可改 ports 为 `"127.0.0.1:3780:3780"`。

### 本机联调（WSLc，不发版）

**默认部署根**：`D:\AppData\wslc\cursor-team-usage\`（`compose.yml`、`.env`、`data/`、`up.ps1` 都在这里）。

```powershell
pipx install git+https://github.com/bacarndiaye/wslc-compose   # 首次
cd D:\AppData\wslc\cursor-team-usage
.\up.ps1            # 需要重建镜像时: .\up.ps1 --build
.\down.ps1          # 停容器，保留 data
```

浏览器打开 http://127.0.0.1:3780 。源码仍在本仓库；compose 的 build context 指向仓库根。

## 如何录入账号

| 方式 | 适用 | 做法 |
| --- | --- | --- |
| **OAuth 登录** | 任意机器、任意 Grok Build 账号 | 「添加账号」→「打开浏览器登录」→ 浏览器完成 Grok Build 登录后自动入池。每次只开一路；控制台票入池后，再按套餐人数上限在「票据」里逐路添加可使用票据 |

OAuth 走 Grok Build 官方 `loginDeepControl` + PKCE 轮询（与 OpenUsage 同口径），入池后只存会话 Token。仅用于自有 / 已授权账号。可使用票据建议数与 `PRO_MAX_USERS` 等人数上限一致（例如 Pro `2,3` 建议日常 2 路、临期 3 路）。

Token 只从 OAuth 入池。Reporter 扩展上报只带 `userId` 认人、续席位，不再带 Token；旧版插件即使带了 Token，服务端也直接丢弃，未入池账号的上报返回 `MEMBER_NOT_IN_POOL`。原因是新版 Grok Build IDE 登录发的 `session_rt_` 票据绑定本机 DPoP 私钥，看板拿到既续不了期，还会覆盖可外借的 OAuth 票据。

### Token 能用多久？

落盘的是 Grok Build access JWT，有过期时间（列表显示「Token 有效至」）。刷新用量时若临期（约 7 天内）或鉴权失败，看板会用 refresh token 向 `oauth/token` 换新票并写回名册；每次续票成功 / 失败都记在「日志 → 添加账号 / 续票」。

票据剩余不足 3 天（或已过期）时，列表 Token 标签变黄 / 红，顶部「票据」卡片计数，每日企微推送也会带一句提醒；这时在账号上点「更新账号」重新 OAuth 登录即可。

### Reporter 扩展

插件在 **Docker 镜像构建时**打进 `assets/reporter-base.vsix`（版本号即 `extension/package.json` 的 `version`，不用 git sha），运行时按当前 `ACCESS_KEY` 与看板地址注入后再分发。

1. 服务端 `.env` 设好 `ACCESS_KEY`；局域网访问时建议设 `PUBLIC_BASE_URL`（如 `http://192.168.1.10:3780`）。
2. **管理员**登录看板 →「用户」→「一键安装插件」：
   - 若本机 Grok Build 已开且桥 `:3781` 可用：直接下载并安装，提示重载窗口；
   - 否则按系统复制 PowerShell 或 macOS 终端命令，下载 VSIX、`cursor --install-extension` 并启动 Grok Build。
3. 已安装扩展会在启动时对照 `/api/extension/meta` 的版本号提示更新；也可命令面板「从看板安装/更新插件」。

| 键 | 说明 |
| --- | --- |
| `cursorTeamUsage.apiBaseUrl` | 一键安装已写入默认值；也可手改 |
| `cursorTeamUsage.accessKey` | 与 `.env` 的 `ACCESS_KEY` 相同（安装包已注入） |
| `cursorTeamUsage.displayName` | 可选；**仅新建时**用作显示名（留空则机器名） |
本地开发可 `npm run ext:asset` 生成 `assets/`，再 `npm start`。详情见 [extension/README.md](./extension/README.md)。

## 安全

- 会话 Token **等同登录态**，仅本机或可信内网
- 默认监听 `127.0.0.1`；对外请自行加反向代理与访问控制
- `.env` 与 `data/`（含 `app.sqlite`）已忽略，勿提交
- 「导出」含完整 Token，自行保管

## 数据来源

调用 cursor.com 非官方接口（可能随官方变更）：

| 用途 | 接口 |
| --- | --- |
| 身份 | `GET /api/auth/me` |
| 套餐 | `GET /api/auth/stripe` |
| 用量百分比 | `GET /api/usage-summary` |
| 周期用量 | Connect `GetCurrentPeriodUsage` |
| 计划 / 是否统一账号 | Connect `GetPlanInfo`（含 `isMerged`） |
| 普通 Credits | Connect `GetCreditGrantsBalance` |
| 统一账号 Credits | Connect `GetComplatCreditBalance` |
| 周池 / Additional usage | `GET /api/dashboard/v2/usage-status` |
| 请求事件 | `POST /api/dashboard/get-filtered-usage-events` |
| 花费上限 | `POST /api/dashboard/get-hard-limit` |
| Grok Bot | Connect `GetSandUsageStatus` |

## 目录

```
src/                 服务端与 Grok Build API
public/              列表 / 详情 / 登录页
extension/           Reporter 扩展（打 VSIX）
.env.example         配置模板 → 复制为 .env
up.sh                本机 Node 启动（./up.sh / --dev）
docker-compose.yml   拉取 ghcr.io/poiig/cursor-team-usage:latest（部署机）
scripts/             扩展安装脚本、本机读写 state.vscdb
docs/screenshots/    README 截图
data/                运行时数据（app.sqlite、log/ 操作日志，勿提交）
```

操作日志写入 `data/log/YYYY-MM-DD.log`，记录启动、注册、上报、刷新、自动刷新等；保留天数见 `.env` 的 `LOG_RETENTION_DAYS`（默认 30）。

## 参考

- [iair0007/cursor-usage](https://github.com/iair0007/cursor-usage)
- [robinebers/openusage](https://github.com/robinebers/openusage)

## License

[MIT](./LICENSE)
