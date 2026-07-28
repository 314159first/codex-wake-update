# Codex Wake 定时任务控制台

Codex Wake 是一个面向 Linux 服务器的定时内容生成器。它按照每日时间段随机选择任务，通过真实的 Codex CLI 交互式 TUI 生成一条内容，并提供 HTTPS 管理面板来维护计划、恢复策略、任务列表、服务状态和历史记录。

本项目不调用 `codex exec`，也不通过修改请求头模拟客户端。后台使用 `tmux` 创建真实终端，启动 `codex` TUI，并从 Codex 自己的会话记录中取得结果。并发恢复时，每个槽位会保留自己的任务和会话 UUID，失败后使用 `codex resume` 继续该会话。

## 主要功能

- 配置 1 至 8 个每日运行时间段，支持每个时间段的随机启动延迟。
- 成功后在最短和最长间隔之间随机等待。
- 提供串行重试模式，以及先单进程探测、失败后扩展固定槽位的并发恢复模式。
- 并发槽位保留任务、会话 UUID、启动次数和重启次数；达到批次限制后继续同一批槽位。
- 限制单次调用时长、单批启动总数、单批持续时间、进程错峰和每分钟启动总数。
- 按网络、超时、5xx、无效内容、重复内容和未知错误分别选择补位、暂停或停止。
- 对 401/403 认证失败、本机执行错误和中转站拒绝 `codex-tui` 实施强制停止。
- 第一个通过格式与去重检查的结果获胜，其余进程随即终止。
- 成功写入后，仅清理本轮调度器创建并完成校验的 Codex 会话。
- HTTPS 管理面板支持启动、停止、重启、开机自启、配置编辑、任务维护、历史与日志查看。
- 通过 SSE 实时刷新状态，完整展示槽位、任务、UUID、PID、运行时间和最近错误。
- 自带 500 个任务类型示例。
- 登录限流、scrypt 密码哈希、CSRF 防护、安全 Cookie 和基础浏览器安全响应头。

## 调度流程

```mermaid
flowchart TD
    A[进入允许时间段] --> B[启动 1 个真实 Codex TUI]
    B -->|有效结果| C[写入内容与历史]
    C --> D[按成功间隔随机等待]
    D --> A
    B -->|可恢复错误| E[锁存恢复模式]
    E --> F[补齐固定并发槽位]
    F --> G[每个槽位绑定任务与会话]
    G -->|失败或超时| H[同一槽位使用 codex resume]
    H --> G
    G -->|任一有效结果| C
    G -->|达到批次限制| I[随机暂停]
    I --> G
    B -->|认证或本机错误| J[停止服务并等待人工处理]
```

恢复状态会持久化。时间窗结束、服务重启或单批暂停后，已经锁存的恢复批次不会重新进行单进程探测，也不会重新抽取任务。只有成功提交一条内容后，下一次正常任务才重新从一个进程开始。

## 环境要求

- Linux，当前部署模板面向 Ubuntu 22.04/24.04 和 systemd。
- root 权限。Web 面板需要管理 `codex-poem.service`，默认监听 443 端口。
- Bash、GNU coreutils、`flock`、`sed`、`awk` 和 `systemd`。
- Node.js 20 或更高版本。
- Codex CLI，且必须使用运行 systemd 服务的同一用户完成登录。
- `/usr/bin/tmux`，用于提供真实 PTY。
- OpenSSL，用于生成测试证书或处理正式证书。

项目运行时没有第三方 npm 依赖。

建议服务器使用 `Asia/Shanghai` 时区，因为当前任务日期、今日统计与示例调度均按中国时区设计：

```bash
timedatectl set-timezone Asia/Shanghai
timedatectl status
```

## 快速部署

部署模板使用以下固定位置：

- 项目目录：`/root/codex-poem-web`
- 守护配置：`/root/codex-poem.env`
- 任务列表：`/root/codex_task_types.txt`
- systemd 单元：`codex-poem.service` 和 `codex-poem-web.service`

需要改变这些位置时，请同步修改 `deploy/` 中的两个 service 文件和配置中的高级路径。第一次部署建议先使用默认位置跑通。

### 1. 安装系统依赖

```bash
apt-get update
apt-get install -y tmux openssl util-linux coreutils

node --version
npm --version
tmux -V
```

请通过系统包源或 Node.js 官方支持的安装方式安装 Node.js 20+。不要只看 `npm` 是否存在，必须确认 `node --version`。

安装 Codex CLI：

```bash
npm install --global @openai/codex
command -v codex
codex --version
```

### 2. 登录 Codex CLI

使用运行服务的用户登录。本部署默认是 root：

```bash
codex login
codex login status
```

也可以按 Codex 官方方式从标准输入登录 API Key：

```bash
read -rsp 'OpenAI API key: ' OPENAI_API_KEY
printf '%s' "$OPENAI_API_KEY" | codex login --with-api-key
unset OPENAI_API_KEY
codex login status
```

如果使用兼容中转服务，应先按照该服务支持的 Codex CLI 配置方式完成配置，再在终端中确认交互式 `codex` 可以成功运行。项目会继承该用户的 Codex 配置，但不会复制凭据、伪造客户端或把 TUI 改成 `codex exec`。中转服务必须允许真实的 `codex-tui` 客户端。

Codex 官方认证说明：<https://learn.chatgpt.com/docs/auth>

### 3. 拉取并检查项目

克隆本仓库：

```bash
git clone https://github.com/314159first/codex-wake-update.git /root/codex-poem-web
cd /root/codex-poem-web
npm test
```

### 4. 安装运行文件

```bash
cd /root/codex-poem-web

install -m 0755 bin/codex_poem_daemon.sh /root/codex_poem_daemon.sh
install -m 0755 bin/codex_recovery_pool.mjs /root/codex_recovery_pool.mjs
install -m 0755 bin/codex_tui_runner.mjs /root/codex_tui_runner.mjs

if [ ! -e /root/codex-poem.env ]; then
  install -m 0600 config/codex-poem.env.example /root/codex-poem.env
fi
if [ ! -e /root/codex_task_types.txt ]; then
  install -m 0644 config/codex_task_types.example.txt /root/codex_task_types.txt
fi

install -d -m 0700 /root/.local/state/codex-poem/tui
install -d -m 0700 /root/codex-poem-web/data /root/codex-poem-web/certs
install -m 0644 deploy/codex-poem.service /etc/systemd/system/codex-poem.service
install -m 0644 deploy/codex-poem-web.service /etc/systemd/system/codex-poem-web.service
```

确认 `CODEX_BIN` 与 `NODE_BIN` 是绝对路径：

```bash
command -v codex
command -v node
editor /root/codex-poem.env
```

如果 Node 不在 `/usr/bin/node`，还要修改 `deploy/codex-poem-web.service` 中的 `ExecStart`；`NODE_BIN` 只控制调度服务。

首次部署建议先保持 `RECOVERY_ENABLED=0` 做串行验证，确认 Codex TUI 能成功生成后再从面板启用并发恢复。

检查配置，但不启动任务：

```bash
CONFIG_FILE=/root/codex-poem.env /root/codex_poem_daemon.sh --check-config
```

### 5. 配置 HTTPS 证书

以下自签名证书仅适合首次验证。把示例 IP 改成服务器地址：

```bash
PANEL_IP=203.0.113.10
openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 365 \
  -keyout /root/codex-poem-web/certs/server.key \
  -out /root/codex-poem-web/certs/server.crt \
  -subj "/CN=${PANEL_IP}" \
  -addext "subjectAltName=IP:${PANEL_IP}"
chmod 0600 /root/codex-poem-web/certs/server.key
```

公网使用时应换成受信任的正式证书，并在 `deploy/codex-poem-web.service` 中调整 `PANEL_TLS_CERT` 与 `PANEL_TLS_KEY`。

### 6. 创建面板管理员

密码长度必须为 12 至 256 个字符。下面的输入不会直接出现在 shell 历史中：

```bash
cd /root/codex-poem-web
read -rsp 'Panel password: ' PANEL_PASSWORD
printf '\n'
PANEL_AUTH_FILE=/root/codex-poem-web/data/auth.json \
PANEL_USERNAME=admin \
PANEL_INITIAL_PASSWORD="$PANEL_PASSWORD" \
npm run create-auth
unset PANEL_PASSWORD
chmod 0600 /root/codex-poem-web/data/auth.json
```

### 7. 启动服务

```bash
systemctl daemon-reload
systemctl enable --now codex-poem-web.service
systemctl status codex-poem-web.service --no-pager
```

浏览器访问 `https://服务器地址/`。登录后可在面板中启动定时服务，也可以直接执行：

```bash
systemctl enable --now codex-poem.service
systemctl status codex-poem.service --no-pager
```

### 8. 首次验收

```bash
systemctl is-active codex-poem-web.service
systemctl is-active codex-poem.service
journalctl -u codex-poem-web.service -n 50 --no-pager
journalctl -u codex-poem.service -n 100 --no-pager
```

验收时确认：

1. 面板能通过 HTTPS 登录。
2. “运行计划”能读取并保存 `/root/codex-poem.env`。
3. “任务类型”显示 500 个示例任务。
4. 定时服务状态为 `active`，或明确显示正在等待下一个时间窗。
5. 到达时间窗后能看到真实 TUI 会话和输出文件。

更完整的部署、升级和卸载步骤见 [部署指南](docs/DEPLOYMENT.md)。

## 配置概览

守护配置保存在 `/root/codex-poem.env`。面板会维护常用调度参数。当前面板保存时会把高级路径和 429 暂停范围写回项目默认值，因此推荐使用本文的固定部署布局；自定义布局前请阅读配置参考中的限制。

| 配置组 | 关键参数 | 作用 |
| --- | --- | --- |
| 时间窗 | `ALLOWED_WINDOWS`、`START_JITTER_MAX_SECONDS` | 决定每天允许执行的时间和起始随机延迟 |
| 成功节奏 | `MIN_WAIT_SECONDS`、`MAX_WAIT_SECONDS` | 成功后到下一条任务的随机间隔 |
| 串行容错 | `MAX_GENERATION_ATTEMPTS`、`ERROR_WAIT_SECONDS` | 关闭并发恢复时的内部尝试次数和整轮指数等待 |
| 调用限制 | `CODEX_TIMEOUT_SECONDS`、`MAX_OUTPUT_CHARS` | 单次 TUI 超时与输出长度 |
| 内容检查 | `RECENT_DEDUP_COUNT` | 检查最近多少条历史，拒绝完全相同内容 |
| 恢复规模 | `RECOVERY_CONCURRENCY`、`RECOVERY_MAX_LAUNCHES`、`RECOVERY_MAX_SECONDS` | 并发槽位和单批资源上限 |
| 启动节奏 | `WORKER_STAGGER_*`、`MAX_WORKER_STARTS_PER_MINUTE` | 限制并发启动速度 |
| 批次暂停 | `RECOVERY_PAUSE_*`、`RATE_LIMIT_PAUSE_*` | 普通批次或 429 限流后的随机等待 |
| 任务分配 | `RECOVERY_TASK_MODE`、`AVOID_TODAY_SUCCESSFUL_TASKS` | 控制槽位是否使用不同任务，以及是否避开今日已成功类型 |
| 错误策略 | `*_ERROR_ACTION` | 对各类可恢复错误执行补位、暂停或停止 |

完整默认值、范围、联动规则和示例见 [配置参考](docs/CONFIGURATION.md)。

## 两种运行模式

### 串行模式

`RECOVERY_ENABLED=0` 时，每轮随机选择一个任务，最多调用 `MAX_GENERATION_ATTEMPTS` 次。同一轮的尝试之间固定等待 5 秒。

一整轮仍失败后，等待时间按 `ERROR_WAIT_SECONDS`、2 倍、4 倍、8 倍、16 倍、32 倍增长，最多 3600 秒。任意一次成功后立即清零。该指数等待仅属于串行模式。

### 并发恢复模式

`RECOVERY_ENABLED=1` 时，每个新任务先启动一个进程。可恢复失败发生后，恢复状态被锁存，并补齐至 `RECOVERY_CONCURRENCY` 个固定槽位。

- `RECOVERY_MAX_LAUNCHES` 是当前单批所有启动次数之和，包含最初探测、成功、失败、超时和补位。
- `MAX_WORKER_STARTS_PER_MINUTE` 统计最近 60 秒内的所有进程启动，不区分成功或失败。
- 一个槽位失败后会重新启动该槽位，任务不变；存在会话 UUID 时通过 `codex resume` 继续。
- 达到单批启动数或持续时间后，在 `RECOVERY_PAUSE_MIN_SECONDS` 至 `RECOVERY_PAUSE_MAX_SECONDS` 之间随机暂停，再继续原槽位。
- 时间窗结束或服务重启后，锁存状态仍会恢复，不会再次做单进程探测。
- 第一个有效结果提交成功后，才清理本轮状态，并让下一条任务重新从单进程开始。

## 任务与输出

任务文件每行格式如下：

```text
任务编号|任务名称|生成说明
```

空行和以 `#` 开头的行会忽略。编号必须是唯一正整数；名称和说明不能包含换行、Tab 或 `|`。`distinct` 恢复模式要求有效任务数不少于并发槽位数。

默认按天写入：

```text
/root/codex-daily-YYYY-MM-DD.txt
```

输出示例：

```text
[2026-07-28 08:35:12] [宋词意境] 小楼一夜听疏雨，明朝深巷卖杏花。
```

历史文件 `/root/codex_task_history.tsv` 用于面板查询、今日任务选择和去重。不要手工改变字段顺序。

## 面板功能

- 总览：systemd 状态、当前阶段、下一动作、最近成功、恢复进度和完整槽位表。
- 运行计划：时间窗、请求节奏、超时、恢复参数、任务分配和错误策略。
- 任务类型：搜索、添加、编辑和删除任务，保存后下一轮生效。
- 生成历史：按日期、任务编号、名称或内容查询。
- 运行日志：查看 `codex-poem.service` 的 journal 日志。
- 账号设置：修改面板密码，修改后所有内存会话失效。

保存运行计划时，面板先用临时文件执行守护配置检查。检查通过后才替换正式配置；若服务原本在运行，会自动重启。应用失败时会尝试恢复上一份配置。

## 常用命令

```bash
systemctl status codex-poem-web.service --no-pager
systemctl status codex-poem.service --no-pager

systemctl start codex-poem.service
systemctl stop codex-poem.service
systemctl restart codex-poem.service

journalctl -u codex-poem-web.service -f
journalctl -u codex-poem.service -f

CONFIG_FILE=/root/codex-poem.env /root/codex_poem_daemon.sh --check-config
CONFIG_FILE=/root/codex-poem.env /root/codex_poem_daemon.sh --self-test-backoff
```

## 测试

```bash
npm test
bash -n bin/codex_poem_daemon.sh
node --check server.mjs
node --check bin/codex_recovery_pool.mjs
node --check bin/codex_tui_runner.mjs
```

自动化测试不会向 Codex 或中转服务发送真实请求。真实调用应在完成登录后，通过受控时间窗进行一次人工验收。

## 安全提示

- 不要提交 `data/`、`certs/`、`.env`、`*.tsv`、Codex 会话或 `~/.codex`。
- 面板以 root 运行并能控制 systemd，不应直接暴露给不可信网络。
- 自签名证书只适合测试；公网环境使用受信任证书、防火墙和访问来源限制。
- Codex 调用可能产生订阅额度或 API 费用，应设置合理的并发、启动速率和超时。
- 使用中转服务前自行评估其凭据、日志、稳定性和数据处理政策。

详见 [安全说明](SECURITY.md) 和 [故障排查](docs/TROUBLESHOOTING.md)。

## 项目结构

```text
.
|-- bin/
|   |-- codex_poem_daemon.sh       # 时间窗与主调度循环
|   |-- codex_recovery_pool.mjs    # 固定槽位并发恢复
|   `-- codex_tui_runner.mjs       # tmux、真实 TUI 和会话管理
|-- config/
|   |-- codex-poem.env.example     # 完整配置示例
|   `-- codex_task_types.example.txt
|-- deploy/                         # systemd 单元模板
|-- docs/                           # 部署、配置和排障文档
|-- lib/                            # Web 后端模块
|-- public/                         # 无构建步骤的前端资源
|-- test/                           # Node.js 测试
|-- server.mjs                      # HTTPS 面板入口
`-- package.json
```
