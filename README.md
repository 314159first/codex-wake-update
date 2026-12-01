# Codex Wake 定时任务控制台

一个运行在 Linux 服务器上的 Codex 定时内容生成器，以及用于管理它的 HTTPS Web 控制台。

## 功能

- 在多个每日时间段内随机执行内容生成任务
- 配置正常间隔、失败退避、启动抖动和单次超时
- 在网页中按 API 账户独立启动、停止、重启调度并设置开机自启
- 在网页中编辑运行时间段、任务类型和生成参数
- 在概览中汇总账户总数、运行/异常账户、活动 TUI、最近成功和最早下一动作
- 按账户或全局查看生成历史和日志，并支持编辑、回收站、下载和清理
- 账号密码登录、CSRF 防护、登录限流和安全 Cookie
- 遇到 Codex 认证失败时停止盲目重试
- 通过真实 PTY 运行 `codex` 交互式 TUI，并在失败后恢复固定会话槽位
- 通过 SSE 实时展示完整槽位、会话 UUID、PID、重启次数和运行时长
- 在面板中添加多个 OpenAI Responses API 兼容账户，并分别启停、测试、换钥和查看状态
- 每个 API 账户使用独立 `CODEX_HOME`、认证文件、会话、恢复状态、历史和输出目录
- 调度器使用固定版本 Codex CLI，人工交互使用的 `/root/.codex` 与 `/usr/local/bin/codex` 不会被修改
- 所有 API 账户共同遵守可配置的全局活动 TUI 与每分钟启动硬上限

## 环境要求

- 支持 systemd 的 Linux 服务器
- Node.js 18 或更高版本
- 已安装并完成登录的 Codex CLI
- tmux（为后台 Codex TUI 提供真实终端）
- OpenSSL（生成 HTTPS 证书）
- root 权限（控制 systemd 服务和监听 443 端口）

项目不依赖第三方 npm 包。

## 项目结构

```text
bin/codex_poem_daemon.sh       定时任务守护脚本
bin/codex_recovery_pool.mjs    并发恢复进程池
bin/codex_tui_runner.mjs       真实 Codex TUI/PTY 会话适配器
bin/codex_global_limiter.mjs   跨账户全局并发与启动速率限制器
bin/codex_wake_account.sh      隔离账户运行包装器
bin/codex_history_store.mjs    结构化历史写入适配器
bin/install_runtime.sh         运行时脚本和 systemd 模板安装器
bin/install_pinned_codex.sh    固定版本 Codex CLI 安装器
config/*.example              调度配置和任务类型示例
deploy/*.service              systemd 服务模板
docs/                         多账户、运维、安全与回滚文档
lib/                          Web 后端模块
public/                       Web 页面资源
test/                         Node.js 测试
server.mjs                    HTTPS 服务入口
```

## 部署

以下命令以安装到 `/root/codex_wake` 为例：

```bash
git clone https://github.com/314159first/codex-wake-update.git /root/codex_wake
cd /root/codex_wake

bin/install_runtime.sh
mkdir -p data certs
```

安装器会安装守护脚本、恢复辅助程序、历史存储模块、`storage.mjs` 依赖的 `validation.mjs`、systemd 模板和 logrotate 配置，但不会启动或重启任何服务。根据服务器环境调整 `/root/codex-poem.env`；其中 `CODEX_BIN` 仅供尚未迁移的旧单账户服务使用，隔离账户使用模板中的 `CODEX_WAKE_CODEX_BIN`。

如果现有 `codex-poem-web.service` 使用了不同源码路径，执行 `CODEX_WAKE_INSTALL_WEB_SERVICE=0 bin/install_runtime.sh` 可保留本机 Web 单元，只更新账户运行时和账户模板。

多账户服务不跟随系统中的 Codex 自动升级。先找到当前安装的原生 Codex 二进制，并固定到独立目录：

```bash
CODEX_VERSION=0.172.0
CODEX_NATIVE="$(find -L "$(npm root -g)" /opt/codex-cli/current/node_modules -type f -path '*/vendor/*/bin/codex' -perm /111 2>/dev/null | head -n 1)"
bin/install_pinned_codex.sh "$CODEX_NATIVE" "$CODEX_VERSION"
```

安装器会核对版本，并把 native 二进制所在的平台 runtime bundle（包括 `codex-code-mode-host`、内置 `rg` 和沙箱资源）按原相对布局复制到 `/opt/codex-wake/cli/0.172.0/`，再为全部运行时文件生成 SHA-256 清单。它不会覆盖已存在的同版本目录。Web 服务启动时会把现有账户的版本标记校准为当前固定 CLI；账户“真实测试”成功时也会再次校准。人工会话继续使用 `/usr/local/bin/codex`；不要把它改成固定版本路径。Codex CLI 的官方安装与更新方式见 [OpenAI Codex CLI 文档](https://developers.openai.com/codex/cli)。

生成自签名证书。把示例 IP 换成服务器公网 IP：

```bash
SERVER_IP=203.0.113.10
openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 365 \
  -keyout certs/server.key -out certs/server.crt \
  -subj "/CN=${SERVER_IP}" -addext "subjectAltName=IP:${SERVER_IP}"
chmod 0600 certs/server.key
```

创建初始管理员账号，密码至少 12 位：

```bash
PANEL_AUTH_FILE=/root/codex_wake/data/auth.json \
PANEL_USERNAME=admin \
PANEL_INITIAL_PASSWORD='替换为强密码' \
npm run create-auth
```

安装并启动 Web 控制台：

```bash
systemctl daemon-reload
systemctl enable --now codex-poem-web.service
```

浏览器访问 `https://<SERVER_IP>/`。登录后打开“API 账户”，填写账户名称、Responses API 地址、模型和 API Key。创建过程会执行目标固定版本 CLI 的真实 `codex login --with-api-key`，密钥经 stdin 传入；新账户默认停用，建议先点“真实测试”，成功后再启用。

### 导入服务器原账号

如果服务器在安装本项目之前已经使用 `/root/.codex/config.toml` 和 `/root/.codex/auth.json` 运行旧的 `codex-poem.service`，面板会显示“导入服务器原账号”：

1. 后端只复制原配置和认证到新的 UUID 账户，不移动、不覆盖 `/root/.codex`。
2. 在隔离 `CODEX_HOME` 中执行一次真实 Codex TUI 测试。
3. 测试成功后才停止并取消旧服务自启，同时启用新账户服务。
4. 复制、测试或启用任一步失败时，删除未完成账户并恢复旧服务原状态。

导入后，原账号会和面板添加的其他账号并列显示，可单独启停、自启、重启、测试、换钥以及查看历史和日志。当前交互式 Codex 会话继续使用 `/root/.codex`，不会被调度账户接管。

旧服务只用于账户池为空时的迁移兼容。完成导入后，不要再手动启用 `codex-poem.service`。

## 多 API 账户

多账户功能的默认模式是“独立唤醒”：每个启用的账户都运行自己的定时服务，并且必须各自成功一次。时间段、任务类型和恢复参数由现有计划页面统一管理；认证、Codex 会话、固定恢复槽位、历史、输出和错误熔断完全隔离。

```text
/root/.local/share/codex-wake/
|-- accounts/
|   |-- settings.json
|   |-- global-limiter.json
|   `-- <UUID>/
|       |-- account.json
|       |-- codex-home/
|       |   |-- config.toml
|       |   |-- auth.json
|       |   `-- sessions/
|       |-- recovery.json
|       |-- status.json
|       |-- history/
|       |-- history.tsv
|       |-- logs/
|       |-- output/
|       `-- tui/
`-- archive/
```

- `account.json` 只保存端点、模型、状态和不可逆密钥指纹，不保存明文 API Key。
- 明文密钥只存在于该账户 Codex CLI 管理的 `auth.json`，目录权限为 `0700`，文件权限为 `0600`。
- 编辑端点、模型或更换密钥时，仅停止该账户并清理它自己的恢复会话，完成后恢复原运行状态。
- 归档账户会先停止并取消自启，再把完整目录移动到 `archive/`，不会直接删除。
- 401/403 和中转站拒绝 `codex-tui` 时，仅该账户停止并取消自启；其他账户继续运行。
- OpenAI 兼容端点必须支持 Responses API。只支持 Chat Completions 的端点需要先部署 Responses API 适配层。

“计划参数”和“任务类型”是账户池共享配置。保存计划时，后端会记录当前运行的账户，先校验配置，再逐个重启这些账户；停用或手动停止的账户不会被启动。如果任一重启失败，系统会恢复旧配置，并尝试把保存前正在运行的全部账户重新拉起。账户的 API 地址、模型、密钥、自启、服务状态、会话、历史、日志和错误熔断仍保持隔离。

全局资源上限覆盖所有隔离账户，包括面板发起的真实测试：

| 设置 | 含义 |
| --- | --- |
| 最多活动 TUI | 同一时刻实际运行的 `codex-tui` 总数 |
| 每分钟最大启动总数 | 最近 60 秒内所有账户实际启动的 TUI 总数，成功、失败和测试均计数 |

达到上限的槽位会保留原任务和会话并等待，不会通过创建额外进程绕过限制。

完整设计、目录权限、接口行为和故障隔离见 [多账户说明](docs/MULTI_ACCOUNT.md)。安装、升级与回滚步骤见 [运维手册](docs/OPERATIONS.md)。更多背景可查阅 [配置参考](docs/CONFIGURATION.md)、[部署指南](docs/DEPLOYMENT.md)、[故障排查](docs/TROUBLESHOOTING.md) 和 [安全说明](SECURITY.md)；后三份保留了旧调度兼容内容，均已在开头标明适用范围。

## 配置

`ALLOWED_WINDOWS` 使用逗号分隔的 `HH:MM-HH:MM` 时间段。时间段必须按顺序排列且不能重叠。例如：

```text
ALLOWED_WINDOWS=08:30-12:00,14:00-18:00,19:00-23:00
```

任务文件每行格式为：

```text
任务编号|任务名称|生成提示
```

可以先检查配置而不启动任务：

```bash
CONFIG_FILE=/root/codex-poem.env /root/codex_poem_daemon.sh --check-config
```

主要调度参数：

| 参数 | 说明 |
| --- | --- |
| `ALLOWED_WINDOWS` | 每日允许生成内容的时间段 |
| `MIN_WAIT_SECONDS` | 两次成功任务之间的最短随机间隔 |
| `MAX_WAIT_SECONDS` | 两次成功任务之间的最长随机间隔 |
| `START_JITTER_MAX_SECONDS` | 每个时间段开始后的随机延迟上限 |
| `MAX_GENERATION_ATTEMPTS` | 单轮任务的最大生成次数 |
| `CODEX_TIMEOUT_SECONDS` | 单次 Codex 调用超时 |
| `RECENT_DEDUP_COUNT` | 去重时检查的最近历史条数 |
| `MAX_OUTPUT_CHARS` | 单条内容的最大字符数 |

并发恢复默认关闭。启用后，新一轮生成先在隔离的 tmux PTY 中运行一个交互式 `codex` TUI；不会调用 `codex exec`，也不会伪造客户端标识。每个权限为 0700 的槽位工作目录通过一次性 Codex profile 标记为 trusted，TUI 结束后立即删除该 profile，项目不会改写用户的全局 Codex 信任配置。发生错误后，调度器锁存恢复模式并补齐固定槽位。每个槽位绑定一个任务和一个 Codex 会话 UUID，通常通过 `codex resume` 重启同一会话，不会重新抽取任务；同一会话连续无有效结果达到 `SESSION_ROTATION_SECONDS` 后，会先删除已验证属于本槽位的旧会话，再用同一任务新建会话。服务重启或时间窗切换后仍直接恢复这批并发槽位，只有成功提交内容后，下一轮才重新从单进程开始。

第一个通过格式与去重检查的结果胜出，其余 TUI 进程会被终止。结果写入历史后，调度器只按本轮记录的 UUID 删除自己创建的会话。单批达到启动数或时长限制后立即重置批次计数，继续同一批槽位、任务和会话，不会因为批次限制增加随机暂停。

| 参数 | 说明 |
| --- | --- |
| `RECOVERY_ENABLED` | 是否启用单进程探测与并发恢复（`0`/`1`） |
| `RECOVERY_CONCURRENCY` | 恢复期间最多同时运行的 Codex 进程数 |
| `RECOVERY_MAX_LAUNCHES` | 单批最多启动的 TUI 进程总数，成功、失败和超时都计数 |
| `RECOVERY_MAX_SECONDS` | 单批恢复的最长秒数 |
| `WORKER_STAGGER_MIN_SECONDS` / `WORKER_STAGGER_MAX_SECONDS` | 相邻进程启动的随机错峰范围 |
| `MAX_WORKER_STARTS_PER_MINUTE` | 每分钟允许启动的最大进程数 |
| `SESSION_ROTATION_SECONDS` | 同一槽位会话连续无有效结果达到此秒数后轮换会话；默认 `60`，填 `0` 关闭。新会话仍计入每分钟启动上限 |
| `RECOVERY_TASK_MODE` | `distinct` 为并发任务互不相同，`same` 为使用同一任务 |
| `*_ERROR_PAUSE_ENABLED` / `*_ERROR_PAUSE_SECONDS` | 每类错误独立控制是否固定暂停以及暂停秒数；关闭时立即继续 |
| `RECOVERY_STATE_FILE` | 固定槽位、任务、会话 UUID 和锁存状态的持久化文件 |
| `TUI_RUNNER` | 串行与并发模式共用的真实 Codex TUI 适配器 |
| `CODEX_TUI_WORK_DIR` | 调度器创建的隔离 TUI 工作目录 |
| `CODEX_SESSIONS_DIR` | Codex CLI 会话日志目录 |
| `ERROR_WAIT_SECONDS`、`RECOVERY_PAUSE_*`、`RATE_LIMIT_PAUSE_*` | 历史兼容字段，当前不会触发退避或随机错误暂停 |

网络、超时、5xx、无效内容、重复内容、未知错误、429 限流、认证失败、中转站客户端拒绝和本机错误都可在面板中分别设置“暂停开关”和“暂停秒数”。默认全部关闭，错误会立即结束失败进程并继续补位或重试；打开某类开关后才会按该类固定秒数暂停。任何上游错误都不会自动停止账户守护进程，只有人工停止服务或本机无法启动守护进程时才会停止。

Web 服务参数位于 `deploy/codex-poem-web.service`。默认监听 `0.0.0.0:443`，证书、私钥和登录文件分别位于项目的 `certs/` 与 `data/` 目录。修改端口或路径后执行：

```bash
systemctl daemon-reload
systemctl restart codex-poem-web.service
```

## 常用命令

```bash
# 查看状态
systemctl status codex-poem-web.service
systemctl list-units 'codex-wake-account@*.service'
systemctl list-unit-files 'codex-wake-account@*.service'

# 单个账户的启停与自启（UUID 可从面板复制）
systemctl start codex-wake-account@<UUID>.service
systemctl stop codex-wake-account@<UUID>.service
systemctl restart codex-wake-account@<UUID>.service
systemctl enable --now codex-wake-account@<UUID>.service
systemctl disable --now codex-wake-account@<UUID>.service

# 查看日志
journalctl -u codex-poem-web.service -n 100 --no-pager
journalctl -u 'codex-wake-account@<UUID>.service' -n 100 --no-pager
```

更新代码后，重新复制守护脚本和服务文件，再重启对应服务：

```bash
cd /root/codex_wake
git pull --ff-only
bin/install_runtime.sh
systemctl restart codex-poem-web.service
```

`install_runtime.sh` 不会重启账户实例。确认面板和测试正常后，再在低风险时间逐个重启正在运行的账户。

## 测试

```bash
npm test
```

## 安全说明

仓库不会跟踪 `certs/`、`data/`、`artifacts/`、运行日志、历史记录和本机 `.env` 文件。多账户目录位于仓库外部。不要强制提交 TLS 私钥、面板登录凭据、任何账户的 `auth.json` 或 API Key。公网部署时建议同时通过云安全组限制 443 和 SSH 的访问来源。
