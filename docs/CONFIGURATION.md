# 配置参考

> 当前版本以多账户池为主。本文的调度、恢复和内容参数仍然有效，并由所有账户共享；API 地址、模型、密钥、Codex 会话、状态、历史和日志按账户隔离。文中直接操作 `codex-poem.service` 或 `/root/.codex` 的命令仅适用于尚未导入任何账户的旧调度兼容模式。多账户关系见 [MULTI_ACCOUNT.md](MULTI_ACCOUNT.md)，安装与升级见 [OPERATIONS.md](OPERATIONS.md)。

Codex Wake 有三类配置：

1. 调度器配置：`/root/codex-poem.env`。
2. 任务列表：`/root/codex_task_types.txt`。
3. API 账户与全局资源上限：面板“API 账户”和 `/root/.local/share/codex-wake/accounts/settings.json`。
4. Web 面板环境：`deploy/codex-poem-web.service`。

默认部署路径与 systemd 单元是配套的。修改路径前，先理解本文最后的“路径一致性”部分。

## 1. 配置文件语法

`codex_poem_daemon.sh` 自己解析配置文件，不会把它作为 shell 脚本执行。格式必须是：

```text
KEY=value
```

规则：

- 空行和以 `#` 开头的整行注释会忽略。
- 不要写 `export KEY=value`。
- 不要在行末添加注释，行末内容会成为值的一部分。
- 不需要 shell 引号。写 `KEY="value"` 会把双引号也当作实际值。
- 未知键、重复键和不符合格式的行会让配置检查失败。
- 显式传给进程的环境变量优先于文件中的同名值。

检查配置：

```bash
CONFIG_FILE=/root/codex-poem.env /root/codex_poem_daemon.sh --check-config
```

该命令还会检查任务文件、Codex、Node.js、`flock`、`tmux` 和帮助程序是否可用，但不会发起 Codex 请求。

## 2. 时间窗与请求节奏

| 环境变量 | 默认值 | 面板范围 | 说明 |
| --- | ---: | ---: | --- |
| `ALLOWED_WINDOWS` | `08:30-12:00,14:00-18:00,19:00-23:00` | 1 至 8 段 | 每日允许启动和提交结果的本地时间段 |
| `MIN_WAIT_SECONDS` | `120` | 1 至 86400 | 成功后随机等待下限 |
| `MAX_WAIT_SECONDS` | `180` | 1 至 86400 | 成功后随机等待上限 |
| `START_JITTER_MAX_SECONDS` | `300` | 0 至 86400 | 每个时间段每天生成一次 0 至该值的随机起始延迟 |
| `ERROR_WAIT_SECONDS` | `60` | 兼容字段 | 历史配置字段，当前不参与错误等待；错误是否暂停由各类别开关控制 |

### 2.1 `ALLOWED_WINDOWS`

格式：

```text
ALLOWED_WINDOWS=08:30-12:00,14:00-18:00,19:00-23:00
```

约束：

- 使用 24 小时制 `HH:MM-HH:MM`，逗号之间不要加空格。
- 必须按开始时间升序排列，不能重叠。
- 不支持跨午夜写法，例如 `23:00-01:00` 无效。请拆分成 `00:00-01:00,23:00-24:00` 并按顺序排列。
- `24:00` 只允许作为结束时间。
- 守护脚本最多支持 12 段，Web 面板最多编辑 8 段。
- `START_JITTER_MAX_SECONDS` 必须短于最短时间段。

### 2.2 时间段随机延迟

每个自然日、每个时间段会独立生成一个 0 至 `START_JITTER_MAX_SECONDS` 的随机值。例如时间段从 08:30 开始、上限为 300 秒，当天实际开始可能是 08:30:00 至 08:35:00。

填 0 会关闭延迟。该延迟只改变时间段开始，不延长结束时间。

### 2.3 成功后等待

每成功提交一条内容，调度器从 `MIN_WAIT_SECONDS` 到 `MAX_WAIT_SECONDS` 中随机选择一个整数秒。等待结束时如果已离开时间窗，服务转为等待下一个时间窗。

## 3. 生成与内容检查

| 环境变量 | 默认值 | 面板范围 | 说明 |
| --- | ---: | ---: | --- |
| `MAX_GENERATION_ATTEMPTS` | `3` | 1 至 20 | 仅串行模式使用的单轮最大尝试次数 |
| `CODEX_TIMEOUT_SECONDS` | `120` | 1 至 3600 | 每个 Codex TUI 启动或续跑的总超时 |
| `RECENT_DEDUP_COUNT` | `100` | 1 至 10000 | 对比最近多少条历史内容 |
| `MAX_OUTPUT_CHARS` | `80` | 1 至 10000 | 清洗后单行内容的最大 Unicode 字符数 |

### 3.1 串行模式的尝试

当 `RECOVERY_ENABLED=0`：

- 一次生成选择一个任务，最多调用 `MAX_GENERATION_ATTEMPTS` 次。
- 每次错误都会按错误类别查找 `*_ERROR_PAUSE_ENABLED` 与 `*_ERROR_PAUSE_SECONDS`。
- 开关关闭或秒数为 0 时立即进入下一次尝试；开关开启时固定等待指定秒数。
- 不存在“第几轮”的指数退避，也不会自动把等待时间乘以 2。
- 达到最大尝试次数后回到调度主循环，账户守护进程继续运行。

`ERROR_WAIT_SECONDS` 仅为旧配置保留，不再决定任何等待时间。

### 3.2 输出清洗与拒绝

运行器只取第一个非空行，并去除常见编号、项目符号、首尾引号和多余空格。以下内容会被拒绝：

- 空内容。
- 超过 `MAX_OUTPUT_CHARS`。
- 以代码围栏、抱歉、对不起、无法、我不能或不能提供等拒绝语开头。
- 与最近 `RECENT_DEDUP_COUNT` 条历史完全相同。

去重是清洗后的精确匹配，不是语义相似度检查。

## 4. 并发恢复

| 环境变量 | 默认值 | 有效范围 | 说明 |
| --- | ---: | ---: | --- |
| `RECOVERY_ENABLED` | `0` | `0` 或 `1` | 是否启用真实 TUI 固定槽位恢复 |
| `RECOVERY_CONCURRENCY` | `3` | 1 至 10 | 锁存恢复后希望同时保持的槽位数 |
| `RECOVERY_MAX_LAUNCHES` | `30` | 1 至 100 | 单批所有进程启动总数 |
| `RECOVERY_MAX_SECONDS` | `300` | 30 至 3600 | 单批从开始到暂停的最长时间 |
| `WORKER_STAGGER_MIN_SECONDS` | `1` | 0 至 60 | 恢复进程相邻启动的随机错峰下限 |
| `WORKER_STAGGER_MAX_SECONDS` | `3` | 0 至 60 | 恢复进程相邻启动的随机错峰上限 |
| `MAX_WORKER_STARTS_PER_MINUTE` | `10` | 1 至 600 | 任意滚动 60 秒内允许的全部启动数 |
| `RECOVERY_TASK_MODE` | `distinct` | `distinct` 或 `same` | 槽位使用不同任务或相同任务 |
| `AVOID_TODAY_SUCCESSFUL_TASKS` | `1` | `0` 或 `1` | 候选足够时优先避开今天已成功类型 |

启用恢复时还必须满足：

```text
RECOVERY_MAX_LAUNCHES >= RECOVERY_CONCURRENCY
RECOVERY_MAX_SECONDS >= CODEX_TIMEOUT_SECONDS
MAX_WORKER_STARTS_PER_MINUTE >= RECOVERY_CONCURRENCY
最小错峰 <= 最大错峰
```

### 4.1 首次探测是否计数

计数。`RECOVERY_MAX_LAUNCHES` 和 `MAX_WORKER_STARTS_PER_MINUTE` 都包含最初的单进程探测，以及后续每一次成功、失败、超时和补位启动。

例如：

```text
RECOVERY_CONCURRENCY=10
MAX_WORKER_STARTS_PER_MINUTE=10
```

最初探测已占用 1 次。若它在 60 秒内失败，剩余启动额度只有 9 次，因此短时间内最多看到另外 9 个运行进程，失败的第一个槽位要等最早一次启动移出滚动 60 秒窗口后才能再次启动。

若目标是探测失败后尽快看到 10 个同时运行的进程，启动上限至少需要 11，并且错峰范围要足够小：

```text
RECOVERY_CONCURRENCY=10
MAX_WORKER_STARTS_PER_MINUTE=11
WORKER_STAGGER_MIN_SECONDS=0
WORKER_STAGGER_MAX_SECONDS=1
```

提高启动速度会增加账号、限流和中转服务压力，不应只为让数字更快达到上限而盲目调高。

### 4.2 单批最大启动数

“单批”是资源计数区间，不是重新抽取任务的一轮。

- 批次从最初探测或上次批次计数重置时开始。
- 达到 `RECOVERY_MAX_LAUNCHES` 或 `RECOVERY_MAX_SECONDS` 后，批次启动数和计时立即归零；活动进程不因该限制被强制停止。
- 槽位、任务、已有会话 UUID、各槽位累计启动次数都保留。
- 恢复后继续使用 `codex resume`，不会重新选择另一组任务。

### 4.3 启动错峰

锁存并发后，每个恢复进程启动前按 `WORKER_STAGGER_MIN_SECONDS` 至 `WORKER_STAGGER_MAX_SECONDS` 随机等待。错峰是顺序施加的，因此 9 个待启动槽位在 1 至 3 秒配置下，全部拉起可能需要约 9 至 27 秒，再加上进程自身启动时间。

错峰设为 `0` 至 `0` 会关闭这层延迟，但仍受每分钟启动上限约束。

### 4.4 固定槽位和会话

每个槽位保存：

- 槽位编号。
- 固定任务编号、名称和提示。
- Codex 会话 UUID 与会话文件。
- PID、运行状态、开始/结束时间。
- 启动次数、重启次数和最近错误。

首次启动槽位时运行真实交互式 `codex`。如果该槽位已取得会话 UUID，下一次运行使用 `codex resume <UUID> <PROMPT>`。时间窗结束、批次计数重置或 systemd 重启都不会取消这种绑定。

成功结果先写入内容和历史，然后清理本 generation 创建且通过路径、UUID、工作目录和 `originator=codex-tui` 校验的会话。项目不会批量删除用户的其他 Codex 会话。

## 5. 错误暂停策略

每类错误有两个字段，面板中显示为一个开关和一个固定秒数输入：

| 错误类别 | 开关 | 秒数 |
| --- | --- | --- |
| 网络连接、DNS、TLS、连接重置 | `NETWORK_ERROR_PAUSE_ENABLED` | `NETWORK_ERROR_PAUSE_SECONDS` |
| 单个调用超时 | `TIMEOUT_ERROR_PAUSE_ENABLED` | `TIMEOUT_ERROR_PAUSE_SECONDS` |
| HTTP 5xx、模型负载、`high demand` | `SERVER_ERROR_PAUSE_ENABLED` | `SERVER_ERROR_PAUSE_SECONDS` |
| 清洗后内容无效 | `INVALID_CONTENT_PAUSE_ENABLED` | `INVALID_CONTENT_PAUSE_SECONDS` |
| 最近历史完全重复 | `DUPLICATE_CONTENT_PAUSE_ENABLED` | `DUPLICATE_CONTENT_PAUSE_SECONDS` |
| 无法归类的错误 | `UNKNOWN_ERROR_PAUSE_ENABLED` | `UNKNOWN_ERROR_PAUSE_SECONDS` |
| HTTP 429 / rate limit | `RATE_LIMIT_ERROR_PAUSE_ENABLED` | `RATE_LIMIT_ERROR_PAUSE_SECONDS` |
| 中转拒绝 `codex-tui` | `CLIENT_FORBIDDEN_ERROR_PAUSE_ENABLED` | `CLIENT_FORBIDDEN_ERROR_PAUSE_SECONDS` |
| 401、403、无效 API Key、未登录 | `AUTH_ERROR_PAUSE_ENABLED` | `AUTH_ERROR_PAUSE_SECONDS` |
| tmux、权限、路径、写入或本机进程错误 | `LOCAL_ERROR_PAUSE_ENABLED` | `LOCAL_ERROR_PAUSE_SECONDS` |

默认所有 `*_PAUSE_ENABLED=0`、`*_PAUSE_SECONDS=0`。关闭时失败槽位立即补位，串行模式立即进入下一次尝试；开启时仅当前错误类别固定暂停填写的秒数，然后继续相同任务和槽位。暂停不会停止账户守护进程，也没有指数退避、随机扩大或全局“错误等待”参数。

旧的 `*_ERROR_ACTION`、`ERROR_WAIT_SECONDS`、`RECOVERY_PAUSE_*` 和 `RATE_LIMIT_PAUSE_*` 字段继续接受以便读取旧配置，但恢复逻辑不再依据它们停止、指数退避或随机暂停。

以下安全校验仍不允许被策略绕过：

| 错误类别 | 行为 | 原因 |
| --- | --- | --- |
| 会话文件丢失 | 清空该槽位 UUID 后补位 | 允许同任务创建一个新会话 |
| 会话 originator 不是 `codex-tui` | 清空该槽位 UUID 后补位 | 防止错误接管或删除其他类型会话 |

服务只有收到人工停止信号或本机启动/配置失败时才会停止。上游认证、客户端拒绝、429 和 5xx 等错误会按对应开关继续调度。修复本机问题后执行：

```bash
systemctl start codex-poem.service
```

## 6. 任务选择

任务文件格式：

```text
# 注释
1|宋词意境|生成一句具有宋词意境、画面清晰且不直接照抄名句的短句
2|英语短语|给出一个实用英语短语和极短中文释义
```

约束：

- 面板支持 1 至 1000 条任务。
- ID 是唯一正整数，面板允许 1 至 1000000。
- 名称不能为空，最多 200 个字符。
- 提示不能为空，最多 2000 个字符。
- 三个字段都不能包含 `|`、换行或 Tab。
- 示例文件包含 500 条任务和 1 行注释。

### 6.1 `distinct`

每个并发槽位使用不同任务。有效任务总数必须不少于 `RECOVERY_CONCURRENCY`。若“避开今日已成功任务”后的候选不够，会退回完整任务池，但仍保持槽位互不相同。

### 6.2 `same`

所有恢复槽位使用同一个任务，但各槽位仍是独立 Codex 会话。适合只关心一个固定提示的场景，会增加相似输出和重复内容概率。

### 6.3 串行选择

串行模式优先选择今天未成功过的任务。如果同一任务已经连续成功两次，下次选择会尽量避开该任务。候选不足时自动回退，不会永久停止。

## 7. 输出与状态路径

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `POEM_FILE` | 空 | 非空时所有结果写入这个固定文件 |
| `POEM_DIR` | `/root` | `POEM_FILE` 为空时的按日输出目录 |
| `POEM_FILE_PREFIX` | `codex-daily` | 按日输出文件名前缀 |
| `HISTORY_FILE` | `/root/codex_task_history.tsv` | 历史、统计和精确去重数据 |
| `STATUS_FILE` | `/run/codex-poem/status.json` | daemon 与面板共享的实时状态 |
| `LOCK_FILE` | `/tmp/codex_poem_daemon.lock` | 防止两个 daemon 同时运行 |
| `TASK_FILE` | `/root/codex_task_types.txt` | 实际任务文件 |

`POEM_FILE` 非空时优先级高于 `POEM_DIR` 和 `POEM_FILE_PREFIX`。

内容文件格式：

```text
[YYYY-MM-DD HH:MM:SS] [任务名称] 生成内容
```

历史文件是 Tab 分隔的五列：

```text
Unix秒时间戳    YYYY-MM-DD    任务ID    任务名称    内容
```

## 8. Codex 与恢复路径

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CODEX_BIN` | `/usr/local/bin/codex` | Codex CLI 绝对路径 |
| `NODE_BIN` | `/usr/bin/node` | Node.js 绝对路径 |
| `RECOVERY_HELPER` | `/root/codex_recovery_pool.mjs` | 并发恢复入口 |
| `TUI_RUNNER` | `/root/codex_tui_runner.mjs` | 串行与并发共用的真实 TUI 入口 |
| `RECOVERY_STATE_FILE` | `/root/.local/state/codex-poem/recovery.json` | 锁存状态、槽位、任务和 UUID |
| `CODEX_TUI_WORK_DIR` | `/root/.local/state/codex-poem/tui` | 每个 generation/slot 的 0700 空工作目录 |
| `CODEX_SESSIONS_DIR` | `/root/.codex/sessions` | Codex CLI 会话 JSONL 根目录 |

不要让两个独立调度器共享 `LOCK_FILE` 之外的部分路径。尤其不能共享恢复状态文件和 TUI 工作目录。

### 8.1 临时 Codex profile

每次 TUI 启动会在 `CODEX_HOME` 中创建权限 0600 的一次性 profile，只把当前隔离工作目录标记为 trusted。进程结束后立即移除该 profile。项目不会改写用户默认 `config.toml` 的信任列表。

TUI 参数固定为不请求审批、只读沙箱和无 alternate screen。隔离目录本身为空，用于限制定时提示可接触的本地工作区。

## 9. Web 面板环境变量

`deploy/codex-poem-web.service` 中可配置：

| 环境变量 | 默认部署值 | 说明 |
| --- | --- | --- |
| `PANEL_HOST` | `0.0.0.0` | HTTPS 监听地址 |
| `PANEL_PORT` | `443` | HTTPS 监听端口 |
| `PANEL_USERNAME` | `admin` | 认证文件期望的用户名 |
| `PANEL_TLS_CERT` | 项目 `certs/server.crt` | TLS 证书 |
| `PANEL_TLS_KEY` | 项目 `certs/server.key` | TLS 私钥 |
| `PANEL_AUTH_FILE` | 项目 `data/auth.json` | scrypt 认证文件 |
| `CODEX_WEB_STATIC_DIR` | 项目 `public/` | 静态前端目录 |
| `CODEX_POEM_ENV_FILE` | `/root/codex-poem.env` | 面板读写的守护配置 |
| `CODEX_TASK_FILE` | `/root/codex_task_types.txt` | 面板读写的任务文件 |
| `CODEX_HISTORY_FILE` | `/root/codex_task_history.tsv` | 面板读取的历史 |
| `CODEX_STATUS_FILE` | `/run/codex-poem/status.json` | 面板读取和监听的状态 |

后五项未写入默认 service 时使用程序默认值。`CODEX_WEB_HOST`、`CODEX_WEB_PORT`、`CODEX_WEB_TLS_CERT`、`CODEX_WEB_TLS_KEY`、`CODEX_WEB_AUTH_FILE` 和 `CODEX_WEB_USERNAME` 是兼容别名，优先使用 `PANEL_*` 命名。

修改 service 后执行：

```bash
systemctl daemon-reload
systemctl restart codex-poem-web.service
```

## 10. 面板保存配置的行为

面板只暴露常用调度项。保存时会生成一份完整配置，并把以下高级值写回项目默认路径：

```text
CODEX_BIN=/usr/local/bin/codex
NODE_BIN=/usr/bin/node
RECOVERY_HELPER=/root/codex_recovery_pool.mjs
TUI_RUNNER=/root/codex_tui_runner.mjs
RECOVERY_STATE_FILE=/root/.local/state/codex-poem/recovery.json
CODEX_TUI_WORK_DIR=/root/.local/state/codex-poem/tui
CODEX_SESSIONS_DIR=/root/.codex/sessions
POEM_DIR=/root
POEM_FILE_PREFIX=codex-daily
TASK_FILE=/root/codex_task_types.txt
HISTORY_FILE=/root/codex_task_history.tsv
STATUS_FILE=/run/codex-poem/status.json
NETWORK_ERROR_PAUSE_ENABLED=0
NETWORK_ERROR_PAUSE_SECONDS=0
SERVER_ERROR_PAUSE_ENABLED=0
SERVER_ERROR_PAUSE_SECONDS=0
RATE_LIMIT_ERROR_PAUSE_ENABLED=0
RATE_LIMIT_ERROR_PAUSE_SECONDS=0
AUTH_ERROR_PAUSE_ENABLED=0
AUTH_ERROR_PAUSE_SECONDS=0
```

因此默认版本应按推荐路径部署。错误暂停开关和秒数由面板保存；旧的随机暂停范围不会再被写入或使用。

面板保存流程：

1. 验证请求字段和范围。
2. 写入临时配置。
3. 调用 daemon `--check-config`。
4. 原子替换正式配置。
5. 执行 `systemctl daemon-reload`。
6. 如果调度器原本在运行，则重启调度器。
7. 应用失败时尝试恢复旧配置。

## 11. 推荐示例

### 11.1 保守串行验证

```text
RECOVERY_ENABLED=0
MAX_GENERATION_ATTEMPTS=3
CODEX_TIMEOUT_SECONDS=120
MIN_WAIT_SECONDS=120
MAX_WAIT_SECONDS=180
AUTH_ERROR_PAUSE_ENABLED=0
AUTH_ERROR_PAUSE_SECONDS=0
```

### 11.2 三槽位温和恢复

```text
RECOVERY_ENABLED=1
RECOVERY_CONCURRENCY=3
RECOVERY_MAX_LAUNCHES=15
RECOVERY_MAX_SECONDS=300
WORKER_STAGGER_MIN_SECONDS=1
WORKER_STAGGER_MAX_SECONDS=3
MAX_WORKER_STARTS_PER_MINUTE=6
RECOVERY_TASK_MODE=distinct
```

### 11.3 十槽位恢复

```text
RECOVERY_ENABLED=1
RECOVERY_CONCURRENCY=10
RECOVERY_MAX_LAUNCHES=30
RECOVERY_MAX_SECONDS=300
WORKER_STAGGER_MIN_SECONDS=1
WORKER_STAGGER_MAX_SECONDS=3
MAX_WORKER_STARTS_PER_MINUTE=11
RECOVERY_TASK_MODE=distinct
```

这个示例允许最初探测加 10 个恢复启动进入同一个滚动 60 秒窗口。实际并发增长仍受 1 至 3 秒顺序错峰影响。账号或中转容量不明确时，先从 3 个槽位开始。
