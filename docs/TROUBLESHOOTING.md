# 故障排查

> 当前版本默认使用账户池。先在面板确定账户 UUID，再检查 `codex-wake-account@<UUID>.service` 和该账户目录；`codex-poem.service`、`/run/codex-poem/status.json`、`/root/.codex` 仅用于尚未迁移的旧调度。不要为了排障重新启用旧服务，否则可能让同一身份被两套调度同时使用。

排查顺序建议固定为：systemd 状态、配置检查、服务日志、实时状态文件、Codex 登录、tmux 与文件权限。不要一开始就删除恢复状态或 Codex 会话。

## 1. 快速采集状态

```bash
systemctl status codex-poem-web.service --no-pager
systemctl list-units 'codex-wake-account@*.service' --all --no-pager
systemctl show 'codex-wake-account@<UUID>.service' -p ActiveState -p SubState -p Result -p MainPID -p UnitFileState

journalctl -u codex-poem-web.service -n 100 --no-pager
journalctl -u 'codex-wake-account@<UUID>.service' -n 200 --no-pager

CONFIG_FILE=/root/codex-poem.env /root/codex_poem_daemon.sh --check-config
sed -n '1,200p' /root/.local/share/codex-wake/accounts/<UUID>/status.json
tail -n 200 /root/.local/share/codex-wake/accounts/<UUID>/logs/runtime.log
```

分享日志前应删除 API Key、访问令牌、中转地址、完整提示、生成内容和会话 UUID 等敏感信息。

## 2. Web 面板无法启动

### 2.1 证书或私钥不存在

症状：

```text
ENOENT ... certs/server.crt
ENOENT ... certs/server.key
```

检查：

```bash
systemctl cat codex-poem-web.service
ls -l /root/codex-poem-web/certs/server.crt
ls -l /root/codex-poem-web/certs/server.key
openssl x509 -in /root/codex-poem-web/certs/server.crt -noout -subject -dates
```

私钥应只有 root 可读：

```bash
chmod 0600 /root/codex-poem-web/certs/server.key
```

### 2.2 认证文件不存在

症状：服务日志提示 `authentication file missing`。

创建认证文件：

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
systemctl restart codex-poem-web.service
```

如果认证文件中的用户名和 `PANEL_USERNAME` 不一致，服务同样拒绝启动。重新创建认证文件会替换密码哈希，应先确认这是管理员的明确意图。

### 2.3 443 端口已占用

```bash
ss -ltnp | grep -E ':443\b'
```

停止冲突服务或修改 `PANEL_PORT`。修改后还要开放正确的防火墙端口，并使用 `https://主机:端口/` 访问。

### 2.4 Node 路径错误

```bash
command -v node
systemctl cat codex-poem-web.service
```

若 Node 不在 `/usr/bin/node`，修改 service 的 `ExecStart`，然后：

```bash
systemctl daemon-reload
systemctl restart codex-poem-web.service
```

## 3. 页面可以打开但不能登录

- 确认使用 `PANEL_USERNAME` 对应用户名，默认 `admin`。
- 密码区分大小写，长度要求只在创建或修改时检查。
- 同一 IP 在 15 分钟内累计 5 个失败或并发待验证请求后会返回 429。
- 服务重启会清除内存登录会话，需要重新登录。
- Cookie 带 `Secure` 和 `__Host-` 属性，必须通过 HTTPS 访问。

查看审计事件：

```bash
journalctl -u codex-poem-web.service -n 100 --no-pager
```

## 4. 调度服务启动失败

`codex-poem.service` 在启动前执行 `--check-config`。任何配置、任务、程序路径或依赖错误都会阻止启动。

```bash
CONFIG_FILE=/root/codex-poem.env /root/codex_poem_daemon.sh --check-config
journalctl -u codex-poem.service -n 100 --no-pager
```

常见错误：

| 日志 | 原因 | 处理 |
| --- | --- | --- |
| `config file not found` | 配置没有安装到预期位置 | 从 example 创建并设为 0600 |
| `unsupported config key` | 拼写错误或版本不支持 | 对照配置参考修正 |
| `duplicate config key` | 同一变量出现两次 | 保留一个值 |
| `Codex command not found` | `CODEX_BIN` 路径错误 | 使用 `command -v codex` 的绝对路径 |
| `Node.js command not found` | `NODE_BIN` 路径错误 | 使用 `command -v node` 的绝对路径 |
| `tmux is required` | `/usr/bin/tmux` 不存在 | 安装 tmux 或适配代码路径 |
| `task file not found` | `TASK_FILE` 错误 | 安装任务示例或修正路径 |
| `not enough distinct task types` | 不同任务少于并发槽位 | 增加任务、降低并发或用 `same` |

## 5. 服务运行但没有生成内容

### 5.1 正在等待时间窗

`status.json` 中 `phase=waiting_window` 是正常状态。检查：

```bash
date '+%F %T %Z'
timedatectl status
grep -E '^ALLOWED_WINDOWS|^START_JITTER' /root/codex-poem.env
```

时间段开始还会加当天随机延迟。面板“有效开始时间”显示应用延迟后的时间。

### 5.2 正在等待成功间隔

`phase=waiting_interval` 表示上一条已经成功，正在等待 `MIN_WAIT_SECONDS` 与 `MAX_WAIT_SECONDS` 之间的随机时间。

### 5.3 时间窗在请求过程中结束

结果只能在允许时间窗内提交。如果 Codex 返回时已经越过结束时间，内容会丢弃。应增加时间窗余量，或降低单次超时。

## 6. Codex 认证失败

面板阶段可能是 `circuit_open`，日志可能包含 401、403、`INVALID_API_KEY` 或 `not logged in`。调度器会正常退出，systemd 不会自动反复启动。

以服务用户检查：

```bash
HOME=/root CODEX_HOME=/root/.codex codex login status
HOME=/root CODEX_HOME=/root/.codex codex --version
```

重新登录或修复供应商配置后：

```bash
systemctl start codex-poem.service
```

不要通过降低错误分类或无限重试掩盖认证问题。

## 7. 中转站拒绝客户端

症状：

```text
This channel does not allow the current client
```

状态阶段是 `client_blocked`。项目会停止，因为中转服务拒绝的是实际 `codex-tui` 客户端。

处理方式：

1. 向中转服务确认是否允许 Codex CLI 的交互式 TUI。
2. 在同一用户和同一配置下手工运行 `codex` 复现。
3. 确认没有把只支持 `codex_exec` 的通道用于本项目。
4. 中转策略调整后手工启动 `codex-poem.service`。

本项目不会通过自定义 User-Agent 模拟 `codex-tui`，也不会在这个错误后自动切到 `codex exec`。

## 8. 为什么探测失败后没有立刻达到并发上限

按以下顺序检查：

### 8.1 错误是否允许扩容

只有可恢复错误会锁存并发。以下错误固定停止，不会扩容：

- 认证失败。
- 中转拒绝客户端。
- tmux、权限、路径、profile 或本机进程错误。
- 会话 originator 不是 `codex-tui`。

### 8.2 最初探测占用了一次启动额度

若配置：

```text
RECOVERY_CONCURRENCY=10
MAX_WORKER_STARTS_PER_MINUTE=10
```

探测已占 1 次，失败后 60 秒内只能再启动 9 次。要在同一滚动窗口允许探测加 10 个恢复启动，设置至少 11。

### 8.3 错峰是逐个等待

`WORKER_STAGGER_MIN_SECONDS=1` 和 `WORKER_STAGGER_MAX_SECONDS=3` 意味着每个恢复启动之间随机错开 1 至 3 秒。9 个新槽位全部启动可能需要约 9 至 27 秒。

### 8.4 单批限制

`RECOVERY_MAX_LAUNCHES` 过小或 `RECOVERY_MAX_SECONDS` 太短时，批次会先进入随机暂停。面板会显示当前批次启动数、截止时间和暂停时间。

### 8.5 429 限流

429 会终止当前活动进程，并在 `RATE_LIMIT_PAUSE_MIN_SECONDS` 至 `RATE_LIMIT_PAUSE_MAX_SECONDS` 之间暂停。固定槽位和会话保留。

## 9. 为什么下一时间窗没有重新单进程探测

这是预期行为。只要上一批已经因可恢复错误锁存并发，而且还没有成功提交，恢复状态就会跨时间窗和服务重启保留。下一次进入时间窗会直接恢复原槽位、原任务和原会话。

只有成功提交后才清空恢复 generation，下一条正常任务再从一个进程开始。

## 10. 槽位表不实时或显示不全

当前页面通过 `/api/status/stream` 使用 Server-Sent Events 更新，不需要手动刷新。

浏览器检查：

1. 开发者工具 Network 中 `/api/status/stream` 应长期保持 pending。
2. 响应类型应为 `text/event-stream`。
3. 登录会话失效后应重新登录。

若前面有 Nginx、CDN 或其他代理，必须关闭该路径的响应缓冲，并保持长连接。程序已经返回：

```text
Cache-Control: no-cache, no-transform
X-Accel-Buffering: no
```

直接访问内置 HTTPS 服务仍不实时，可检查状态文件的 revision 是否变化：

```bash
watch -n 1 "sed -n '1,200p' /run/codex-poem/status.json"
```

锁存后槽位表应保留所有目标槽位。`activeWorkers` 小于槽位上限不等于表格缺失，可能是错峰、启动限额、暂停或某槽位等待补位。

## 11. 会话丢失或恢复状态损坏

日志出现 `session_missing` 时，程序会清空该槽位的旧 UUID，并为同一任务建立新会话，通常不需要人工处理。

若 `recovery.json` 无法解析或引用已删除任务，先停止服务并保留现场：

```bash
systemctl stop codex-poem.service
install -d -m 0700 /root/codex-wake-recovery-backup
cp -a /root/.local/state/codex-poem/recovery.json /root/codex-wake-recovery-backup/
cp -a /root/.local/state/codex-poem/tui /root/codex-wake-recovery-backup/
```

确认日志和备份后，可以把损坏状态移动到带时间戳的文件，让调度器创建新 generation：

```bash
mv /root/.local/state/codex-poem/recovery.json /root/.local/state/codex-poem/recovery.json.disabled
systemctl start codex-poem.service
```

这会放弃旧固定槽位的自动连续性。旧 Codex 会话可能仍存在，不要批量删除 `~/.codex/sessions`。需要清理时逐个核对会话 UUID、cwd 和 originator，再使用 Codex CLI 自己的删除命令。

## 12. 配置在面板保存后恢复默认路径

这是当前面板的既定行为。保存运行计划时，未暴露在 UI 的高级路径和 429 暂停范围会使用 `lib/storage.mjs` 中的固定默认值。

推荐按默认路径部署。自定义布局需要修改 `ADVANCED_ENV`、运行测试并重新部署 Web 服务。只手工改 `/root/codex-poem.env`，随后又在面板保存，会丢失这些高级改动。

## 13. 面板保存配置失败并回滚

面板会先执行 daemon 检查。常见原因：

- 时间窗重叠或未排序。
- 起始随机延迟不短于某个时间窗。
- 最短成功等待大于最长等待。
- 单批最长时间短于单次调用超时。
- 单批启动数低于并发数。
- 每分钟启动数低于并发数。
- Codex、Node、tmux、任务或帮助程序路径无效。

查看明确错误：

```bash
journalctl -u codex-poem-web.service -n 100 --no-pager
journalctl -u codex-poem.service -n 100 --no-pager
```

出现“应用失败且无法自动回滚”时，不要继续反复保存。停止调度器，手工检查 `/root/codex-poem.env` 和 systemd 状态。

## 14. tmux 残留

运行器使用独立 tmux socket，正常结束会杀掉对应 session。异常断电后可能残留 socket 或会话。

先确认调度服务已停止：

```bash
systemctl stop codex-poem.service
pgrep -a tmux
pgrep -a codex
```

不要执行不带目标的全局 `killall tmux`，服务器上可能有其他管理员会话。根据日志和进程参数只处理 `codex-wake-*` 对应 socket/session，然后再启动服务。

## 15. 429 频繁出现

- 降低 `RECOVERY_CONCURRENCY`。
- 降低 `MAX_WORKER_STARTS_PER_MINUTE`。
- 增大启动错峰。
- 增大 `RATE_LIMIT_PAUSE_MIN_SECONDS` 与 `RATE_LIMIT_PAUSE_MAX_SECONDS`。
- 检查同一账号是否还有其他客户端消耗额度。
- 向上游确认账号和通道限额。

429 暂停范围不在当前 UI 中，且面板保存会恢复为 60 至 180 秒。长期自定义请同步修改 `lib/storage.mjs`。

## 16. 测试失败

```bash
node --version
npm test
bash -n bin/codex_poem_daemon.sh
node --check server.mjs
node --check bin/codex_recovery_pool.mjs
node --check bin/codex_tui_runner.mjs
```

测试使用临时文件和伪造 worker，不应发起真实 Codex 请求。如果测试触发真实登录或网络调用，应立即停止并检查是否误改了测试或启动命令。
