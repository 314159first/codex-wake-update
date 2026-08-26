# 部署指南

> 本文保留了完整的系统依赖、TLS 和诊断背景，其中直接启用 `codex-poem.service`、共用 `/root/.codex` 的步骤属于旧单账户兼容模式。当前新部署请先按 [README](../README.md) 使用 `bin/install_runtime.sh` 和固定 Codex CLI，再从面板添加账户或事务化导入服务器原账号。迁移完成后只操作 `codex-wake-account@<UUID>.service`，不要重新启用旧服务。升级与回滚以 [OPERATIONS.md](OPERATIONS.md) 为准。

本文从一台新 Linux 服务器开始，说明如何安装、验收、更新和移除 Codex Wake。默认部署使用 root、systemd 和 `/root/codex-poem-web`，与仓库内的 service 模板一致。

## 1. 部署前检查

### 1.1 支持范围

推荐环境：

- Ubuntu Server 22.04 或 24.04。
- systemd 作为 init 系统。
- Node.js 20+。
- Codex CLI 0.149.0。当前实现依赖交互式 TUI、`resume`、`delete --force`、`--no-alt-screen` 和会话 JSONL 格式，并固定完整平台 runtime bundle。
- `/usr/bin/tmux`。
- root 用户。

其他 systemd Linux 发行版也可以运行，但要核对二进制路径。当前代码明确使用 `/usr/bin/tmux`，Web 后端明确使用 `/usr/bin/systemctl` 和 `/usr/bin/journalctl`。

### 1.2 默认文件布局

| 路径 | 用途 | 是否进入 Git |
| --- | --- | --- |
| `/root/codex-poem-web` | Git 工作树和 Web 面板 | 是，只有源码 |
| `/root/codex-poem.env` | 守护配置 | 否 |
| `/root/codex_task_types.txt` | 实际任务池 | 否 |
| `/root/codex_poem_daemon.sh` | systemd 启动的主脚本 | 从仓库安装 |
| `/root/codex_recovery_pool.mjs` | 并发恢复帮助程序 | 从仓库安装 |
| `/root/codex_tui_runner.mjs` | 真实 TUI 运行器 | 从仓库安装 |
| `/root/codex-daily-YYYY-MM-DD.txt` | 默认每日内容输出 | 否 |
| `/root/codex_task_history.tsv` | 历史、统计和去重数据 | 否 |
| `/root/.local/state/codex-poem/recovery.json` | 固定槽位恢复状态 | 否 |
| `/root/.local/state/codex-poem/tui` | 隔离 TUI 工作目录 | 否 |
| `/run/codex-poem/status.json` | 面板实时状态 | 否，重启可重建 |
| `/root/codex-poem-web/data/auth.json` | 面板账号密码哈希 | 否 |
| `/root/codex-poem-web/certs/` | TLS 证书与私钥 | 否 |
| `/root/.codex` | Codex 配置、凭据和会话 | 否，严禁复制进仓库 |

### 1.3 时区

时间窗由服务器本地时间驱动，当前“今日任务”和面板今日统计按 `Asia/Shanghai` 计算。为了避免午夜附近出现日期不一致，推荐统一设置：

```bash
timedatectl set-timezone Asia/Shanghai
date --iso-8601=seconds
```

## 2. 安装依赖

### 2.1 系统工具

```bash
apt-get update
apt-get install -y tmux openssl util-linux coreutils
```

检查关键程序：

```bash
command -v bash
command -v flock
command -v tmux
command -v openssl
command -v systemctl
command -v journalctl
```

`command -v tmux` 必须返回 `/usr/bin/tmux`。若发行版安装在其他路径，应同时修改 `bin/codex_poem_daemon.sh` 和 `bin/codex_tui_runner.mjs`，然后重新运行测试。

### 2.2 Node.js

使用受信任的软件源安装 Node.js 20 或更高版本：

```bash
node --version
npm --version
command -v node
```

调度服务从 `/root/codex-poem.env` 的 `NODE_BIN` 读取 Node 路径；Web service 的 `ExecStart` 默认是 `/usr/bin/node`。如果 `command -v node` 返回其他位置，必须同时修改：

1. `/root/codex-poem.env` 中的 `NODE_BIN`。
2. `deploy/codex-poem-web.service` 的 `ExecStart`。

### 2.3 Codex CLI

官方 npm 包安装方式：

```bash
npm install --global @openai/codex
command -v codex
codex --version
```

把 `command -v codex` 的结果写入后续配置的 `CODEX_BIN`。不要依赖 systemd 的交互式 shell PATH。

## 3. 配置 Codex 身份

systemd 单元默认设置：

```text
User=root
HOME=/root
CODEX_HOME=/root/.codex
```

因此必须以 root 完成登录：

```bash
codex login
codex login status
```

API Key 登录可以从标准输入完成：

```bash
read -rsp 'OpenAI API key: ' OPENAI_API_KEY
printf '%s' "$OPENAI_API_KEY" | codex login --with-api-key
unset OPENAI_API_KEY
codex login status
```

不要把 API Key 写进仓库、service 文件或 `/root/codex-poem.env`。Codex CLI 自己负责持久化登录状态。

### 3.1 使用中转服务

本项目不实现中转协议，也不替换 Codex 的模型供应商配置。请先按照中转服务的说明配置 Codex CLI，然后人工启动交互式 `codex` 做一次验证。

需要确认：

1. 使用 root 运行交互式 Codex 能建立会话并返回结果。
2. 中转服务允许真实 `codex-tui` 客户端。
3. 服务端不会只允许 `codex_exec`，因为本项目明确不使用 `codex exec`。
4. 自定义 CA、代理或供应商所需的环境变量在 systemd 环境中同样可见。

出现 `This channel does not allow the current client` 时，错误会归类为 `client_forbidden`；调度器仍使用真实 `codex-tui` 并按该类别暂停开关继续补位，不会通过伪造 User-Agent 或切换 `codex exec` 绕过中转限制。

## 4. 获取源码

```bash
git clone https://github.com/314159first/codex-wake-update.git /root/codex-poem-web
cd /root/codex-poem-web
```

先检查仓库内容中没有运行凭据：

```bash
test ! -e data/auth.json
test ! -e certs/server.key
test ! -e .env
```

运行离线测试：

```bash
npm test
bash -n bin/codex_poem_daemon.sh
node --check server.mjs
node --check bin/codex_recovery_pool.mjs
node --check bin/codex_tui_runner.mjs
```

## 5. 安装调度文件

```bash
cd /root/codex-poem-web
install -m 0755 bin/codex_poem_daemon.sh /root/codex_poem_daemon.sh
install -m 0755 bin/codex_recovery_pool.mjs /root/codex_recovery_pool.mjs
install -m 0755 bin/codex_tui_runner.mjs /root/codex_tui_runner.mjs
```

首次安装示例配置和 500 个任务：

```bash
if [ ! -e /root/codex-poem.env ]; then
  install -m 0600 config/codex-poem.env.example /root/codex-poem.env
fi
if [ ! -e /root/codex_task_types.txt ]; then
  install -m 0644 config/codex_task_types.example.txt /root/codex_task_types.txt
fi
```

创建运行目录：

```bash
install -d -m 0700 /root/.local/state/codex-poem
install -d -m 0700 /root/.local/state/codex-poem/tui
install -d -m 0700 /root/codex-poem-web/data
install -d -m 0700 /root/codex-poem-web/certs
```

编辑配置：

```bash
editor /root/codex-poem.env
```

至少核对：

```text
CODEX_BIN=/usr/local/bin/codex
NODE_BIN=/usr/bin/node
RECOVERY_HELPER=/root/codex_recovery_pool.mjs
TUI_RUNNER=/root/codex_tui_runner.mjs
TASK_FILE=/root/codex_task_types.txt
ALLOWED_WINDOWS=08:30-12:00,14:00-18:00,19:00-23:00
```

执行只读配置检查：

```bash
CONFIG_FILE=/root/codex-poem.env /root/codex_poem_daemon.sh --check-config
```

成功输出类似：

```text
configuration valid: 3 window(s), 500 task(s)
```

## 6. 准备 HTTPS

Web 服务强制使用 TLS。缺少证书时不会启动。

### 6.1 IP 自签名证书

适合内网或首次验收：

```bash
PANEL_IP=203.0.113.10
openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 365 \
  -keyout /root/codex-poem-web/certs/server.key \
  -out /root/codex-poem-web/certs/server.crt \
  -subj "/CN=${PANEL_IP}" \
  -addext "subjectAltName=IP:${PANEL_IP}"
chmod 0600 /root/codex-poem-web/certs/server.key
chmod 0644 /root/codex-poem-web/certs/server.crt
```

### 6.2 域名自签名证书

```bash
PANEL_DOMAIN=codex.example.com
openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 365 \
  -keyout /root/codex-poem-web/certs/server.key \
  -out /root/codex-poem-web/certs/server.crt \
  -subj "/CN=${PANEL_DOMAIN}" \
  -addext "subjectAltName=DNS:${PANEL_DOMAIN}"
chmod 0600 /root/codex-poem-web/certs/server.key
```

### 6.3 正式证书

生产环境使用受信任证书。将证书和私钥放到只有 root 可读的位置，并修改 `deploy/codex-poem-web.service`：

```ini
Environment=PANEL_TLS_CERT=/absolute/path/fullchain.pem
Environment=PANEL_TLS_KEY=/absolute/path/privkey.pem
```

证书续期后需要重启 Web 服务，Node.js 才会重新读取文件：

```bash
systemctl restart codex-poem-web.service
```

## 7. 创建管理员认证

认证文件只存储用户名和 scrypt 密码哈希，不存储明文密码。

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

密码必须为 12 至 256 个字符。不要长期把 `PANEL_INITIAL_PASSWORD` 写进 systemd 单元。首次创建后，日常修改密码在面板“账号设置”完成。

## 8. 安装 systemd 单元

```bash
cd /root/codex-poem-web
install -m 0644 deploy/codex-poem.service /etc/systemd/system/codex-poem.service
install -m 0644 deploy/codex-poem-web.service /etc/systemd/system/codex-poem-web.service
systemctl daemon-reload
```

检查 systemd 解析结果：

```bash
systemd-analyze verify /etc/systemd/system/codex-poem.service
systemd-analyze verify /etc/systemd/system/codex-poem-web.service
```

先启动面板：

```bash
systemctl enable --now codex-poem-web.service
systemctl status codex-poem-web.service --no-pager
```

再启动调度器：

```bash
systemctl enable --now codex-poem.service
systemctl status codex-poem.service --no-pager
```

防火墙只开放实际需要的来源。例如使用 UFW 时，应先确保 SSH 规则正确，再开放面板端口。不要在不清楚现有防火墙策略时直接重置规则。

## 9. 首次验收

### 9.1 服务与页面

```bash
systemctl is-enabled codex-poem-web.service
systemctl is-active codex-poem-web.service
systemctl is-enabled codex-poem.service
systemctl is-active codex-poem.service
```

浏览器访问：

```text
https://服务器 IP 或域名/
```

自签名证书会出现浏览器信任提示，这是证书本身的预期行为，不应在生产环境长期忽略。

### 9.2 调度状态

```bash
journalctl -u codex-poem.service -n 100 --no-pager
sed -n '1,160p' /run/codex-poem/status.json
```

不在允许时间段时，正常状态是 `waiting_window`。要做短时间验收，可以在面板中临时添加覆盖当前时间的时间窗，测试后再恢复，不要直接删除生产历史。

### 9.3 真实 TUI 验收

首次建议：

1. 保持 `RECOVERY_ENABLED=0`。
2. 把单次超时设置为 60 至 120 秒。
3. 使用只覆盖测试时间的窄时间窗。
4. 等待一条结果写入 `/root/codex-daily-YYYY-MM-DD.txt`。
5. 确认日志中没有 `codex exec`，面板会话客户端显示 `codex-tui`。

串行成功后再启用恢复并逐步增加并发。不要直接在未知账号限额下启用 10 并发。

## 10. 手动前台诊断

停止对应 systemd 服务后才能前台运行，守护脚本自身也有文件锁，避免两个调度器同时写入。

```bash
systemctl stop codex-poem.service
CONFIG_FILE=/root/codex-poem.env /root/codex_poem_daemon.sh
```

按 `Ctrl+C` 停止，再恢复 systemd：

```bash
systemctl start codex-poem.service
```

Web 服务前台诊断：

```bash
systemctl stop codex-poem-web.service
cd /root/codex-poem-web
PANEL_HOST=127.0.0.1 \
PANEL_PORT=8787 \
PANEL_TLS_CERT=/root/codex-poem-web/certs/server.crt \
PANEL_TLS_KEY=/root/codex-poem-web/certs/server.key \
PANEL_AUTH_FILE=/root/codex-poem-web/data/auth.json \
node server.mjs
```

诊断结束后恢复：

```bash
systemctl start codex-poem-web.service
```

## 11. 更新

先查看版本差异和运行状态：

```bash
cd /root/codex-poem-web
git status --short
git fetch --all --prune
git log --oneline HEAD..@{upstream}
systemctl is-active codex-poem.service
```

确认没有需要保留的源码修改后更新：

```bash
git pull --ff-only
npm test
```

重新安装运行文件和单元模板。不要覆盖 `/root/codex-poem.env`、实际任务文件、认证、证书和历史：

```bash
install -m 0755 bin/codex_poem_daemon.sh /root/codex_poem_daemon.sh
install -m 0755 bin/codex_recovery_pool.mjs /root/codex_recovery_pool.mjs
install -m 0755 bin/codex_tui_runner.mjs /root/codex_tui_runner.mjs
install -m 0644 deploy/codex-poem.service /etc/systemd/system/codex-poem.service
install -m 0644 deploy/codex-poem-web.service /etc/systemd/system/codex-poem-web.service
systemctl daemon-reload
systemctl restart codex-poem-web.service
systemctl restart codex-poem.service
```

检查两项服务的状态和日志。若更新改变配置格式，应先根据发行说明更新 `/root/codex-poem.env`，再重启调度器。

## 12. 备份与恢复

建议备份：

- `/root/codex-poem.env`
- `/root/codex_task_types.txt`
- `/root/codex_task_history.tsv`
- `/root/codex-daily-*.txt`
- `/root/codex-poem-web/data/auth.json`
- 正式 TLS 证书和私钥，使用安全的密钥备份方案

`recovery.json` 是临时连续性状态，不是长期业务数据。备份恢复状态时应先停止调度服务，确保状态文件、TUI 工作目录和 Codex 会话是一致快照。

## 13. 卸载

先停止并禁用服务：

```bash
systemctl disable --now codex-poem.service
systemctl disable --now codex-poem-web.service
```

移除 systemd 单元和已安装的程序文件：

```bash
rm /etc/systemd/system/codex-poem.service
rm /etc/systemd/system/codex-poem-web.service
rm /root/codex_poem_daemon.sh
rm /root/codex_recovery_pool.mjs
rm /root/codex_tui_runner.mjs
systemctl daemon-reload
```

以上步骤不会删除配置、任务、历史、输出、认证、证书或 Codex 登录信息。确认备份后，再由管理员逐项决定是否移除这些数据。不要使用针对 `/root` 或项目根目录的递归删除命令。
