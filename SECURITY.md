# 安全说明

Codex Wake 会以服务器上的已登录 Codex 身份发起请求，默认 Web 面板以 root 运行并控制 systemd。部署者必须把它视为高权限管理服务，而不是普通静态网站。

## 支持边界

本项目的安全目标包括：

- 面板要求账号密码登录。
- 密码使用带随机 salt 的 scrypt 哈希存储。
- 登录失败按 IP 限制，且限制并发 scrypt 校验数量。
- 写操作要求会话 Cookie 和 CSRF token。
- Cookie 使用 `Secure`、`HttpOnly`、`SameSite=Strict` 和 `__Host-` 前缀。
- Web 服务使用 HTTPS，并设置 CSP、HSTS、frame、MIME 和 referrer 等响应头。
- 配置和任务通过临时文件加原子替换写入。
- 每个 API 账户使用独立 `CODEX_HOME`、认证文件、会话、恢复状态、历史和日志目录。
- Codex TUI 在空的账户隔离工作目录、只读沙箱和不请求审批模式下运行。
- 每次 TUI 使用一次性 Codex profile，只信任该槽位的隔离目录。
- 会话清理只处理本 generation 创建且通过 UUID、cwd 和 originator 校验的会话。
- 认证失败、客户端政策拒绝和本机错误只停止对应账户，避免无限请求并隔离故障。
- 日志接口按账户 `auth.json` 精确脱敏，历史删除先进入 30 天回收站并记录审计事件。

这些措施不能代替主机加固、网络隔离、正式证书、账号权限管理和上游服务安全评估。

## 不应提交的文件

以下内容不得进入 Git：

```text
/data/
/certs/
/.env
/*.env
*.key
*.pem
*.crt
*.tsv
*.log
status.json
recovery.json
codex-daily-*.txt
~/.codex/
```

仓库只提供 `*.env.example`。实际 `/root/codex-poem.env` 即使当前没有密钥，也可能暴露内部路径、中转配置习惯和运行策略，不应直接提交。

发布前建议执行：

```bash
git status --short
git ls-files | grep -E '(^|/)(data|certs)/|\.(key|pem|crt|env|tsv|log)$'
grep -RIn --exclude-dir=.git --exclude-dir=public/vendor \
  -E 'BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|api[_-]?key|access[_-]?token|bearer[[:space:]]+[A-Za-z0-9._-]+' .
```

任何扫描工具都可能漏报。最终仍需人工审查待提交 diff。

## 网络暴露

- 优先只在内网、VPN 或受控来源中开放面板。
- 公网部署必须使用受信任证书，不要长期依赖浏览器忽略自签名警告。
- 使用云安全组或主机防火墙限制 443 和 SSH 的来源。
- 不要把面板放在允许任意互联网用户尝试登录的地址上。
- 若使用反向代理，应保留 HTTPS、安全 Cookie 和 SSE 长连接，并配置可信来源 IP 传递策略。当前应用的登录限流使用直接 TCP 对端 IP，不解析任意客户端提供的转发头。

## 权限与 systemd

面板需要调用：

```text
systemctl start|stop|restart codex-wake-account@<UUID>.service
systemctl enable|disable codex-wake-account@<UUID>.service
journalctl -u codex-wake-account@<UUID>.service
```

默认 service 以 root 运行，并启用了 `NoNewPrivileges`、`PrivateTmp`、`PrivateDevices`、内核保护和只读系统目录等 systemd 加固项。由于它仍可管理目标服务并写入 `/root` 配置，面板账户泄露仍是严重事件。

不要随意移除 service 中的加固选项。若改为非 root 运行，应设计精确的 polkit 或 sudo 权限、文件所有权和低端口监听方式，不要授予通配 systemctl 权限。

## Codex 凭据

- 面板添加账户时，API Key 只通过 stdin 交给固定版本 Codex CLI；不要在命令行参数、日志或 service 环境中传递密钥。
- 不要把 `~/.codex/auth.json`、`/root/.local/share/codex-wake/accounts/`、access token、API Key 或完整 `config.toml` 复制到仓库。
- 导入服务器原账号只会复制认证到受保护的 UUID 目录，不会移动或改写人工交互使用的 `/root/.codex`。
- 不要把 API Key 作为全局 service 环境长期保存，优先使用 Codex 官方登录机制或安全的凭据注入方式。
- 定期运行 `codex login status`，并按组织策略轮换或撤销凭据。
- 服务器转让、快照共享或故障日志外发前，先清除或隔离凭据与会话。

Codex 官方支持 ChatGPT 登录和 API Key 登录。使用 API Key 时按平台账户计费；使用第三方中转时，其安全与数据处理不由本项目保证。

## 会话与生成内容

Codex 会话 JSONL、调度历史和生成输出可能包含：

- 提示内容。
- 模型返回内容。
- 任务名称和内部用途。
- 时间、工作目录和会话 UUID。
- 上游错误与请求标识。

不要把任一账户的 `codex-home/sessions`、结构化历史、兼容 TSV、运行日志或 journal 原文当作无敏感信息。分享问题时做最小化截取和脱敏。

## 并发、成本和账号风险

并发恢复会真实启动多个 Codex TUI，会消耗账号额度或产生 API 费用。配置：

- `RECOVERY_CONCURRENCY`
- `RECOVERY_MAX_LAUNCHES`
- `RECOVERY_MAX_SECONDS`
- `MAX_WORKER_STARTS_PER_MINUTE`
- `CODEX_TIMEOUT_SECONDS`

共同决定最大压力。最初探测同样计入启动总数和每分钟总数。先使用低并发测试，并根据上游明确限额调整。不要用高并发绕过供应商的访问、速率或账号政策。

## 中转服务

使用第三方中转前应评估：

- 凭据是否会被其读取或记录。
- 提示和输出保存多久。
- 是否明确支持当前 Codex CLI 和 `codex-tui`。
- 限流与并发规则。
- 403、429 和 5xx 的具体语义。
- 事故响应、日志和请求 ID 的处理方式。

项目不会伪造客户端标识，也不会自动绕过 `This channel does not allow the current client`。

## 密码与会话

- 面板密码要求 12 至 256 个字符，建议使用密码管理器生成的独立随机密码。
- 不要复用 Codex、GitHub、SSH 或邮箱密码。
- 修改密码后当前内存会话全部失效。
- Web 服务重启后会话也会失效。
- 怀疑面板账户泄露时，立即限制网络访问、修改密码、检查 journal 审计事件和配置/任务改动，并审查 Codex 与上游使用记录。

## TLS

自签名证书只用于测试。正式环境：

- 使用受信任 CA 签发的证书。
- 私钥权限设为 0600，并限制备份访问。
- 续期后重启 Web 服务。
- 不要把私钥复制到 issue、聊天、CI artifact 或容器镜像层。

## 报告安全问题

公开仓库建立后，请通过仓库所有者提供的私密安全报告渠道联系维护者。报告中包含：

- 受影响版本或 commit。
- 可复现步骤。
- 实际与预期影响。
- 已做过脱敏的日志或最小示例。
- 建议修复方向（如有）。

在维护者有机会修复前，不要在公开 issue 中发布有效凭据、私钥、可直接利用的高危细节或真实服务器地址。
