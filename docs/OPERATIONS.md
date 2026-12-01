# 安装、升级与回滚

## 初次安装

以下路径与仓库自带 systemd 文件一致：

```bash
git clone https://github.com/314159first/codex-wake-update.git /root/codex_wake
cd /root/codex_wake

bin/install_runtime.sh
```

`install_runtime.sh` 会安装账户守护脚本、恢复与历史辅助程序、运行时 `lib/storage.mjs` 和它依赖的 `lib/validation.mjs`、systemd 模板及 logrotate 配置。它只复制文件并执行 `daemon-reload`，不会启动或重启 Web、旧调度或任何账户。

本机 Web 单元使用自定义源码路径时，用 `CODEX_WAKE_INSTALL_WEB_SERVICE=0 bin/install_runtime.sh` 保留现有 `/etc/systemd/system/codex-poem-web.service`；账户运行时和模板仍会更新。

固定 CLI：

```bash
CODEX_VERSION=0.172.0
CODEX_NATIVE="$(find -L "$(npm root -g)" /opt/codex-cli/current/node_modules -type f -path '*/vendor/*/bin/codex' -perm /111 2>/dev/null | head -n 1)"
bin/install_pinned_codex.sh "$CODEX_NATIVE" "$CODEX_VERSION"
/opt/codex-wake/cli/$CODEX_VERSION/codex --version
(cd /opt/codex-wake/cli/$CODEX_VERSION && sha256sum -c SHA256SUMS)
```

完成主 README 中的 TLS、面板密码和调度配置后：

```bash
systemctl daemon-reload
systemctl enable --now codex-poem-web.service
```

不要批量启用新账户。先在面板创建一个账户，执行“真实测试”，确认中转站看到 `codex-tui/<固定版本>` 后再启用。

服务器已经存在 `/root/.codex` 和旧 `codex-poem.service` 时，使用面板“导入服务器原账号”，不要手工复制认证文件。迁移会在隔离账户中完成真实测试后才关闭旧调度；失败时自动恢复旧服务。确认原账号已出现在账户列表后，后续启停、自启、计划、日志和历史都从面板操作。

## 备份

升级前停止写入并保存以下内容：

```bash
BACKUP_DIR="/root/codex-wake-backup-$(date +%Y%m%d-%H%M%S)"
install -d -m 0700 "$BACKUP_DIR"
cp -a /root/codex_wake "$BACKUP_DIR/source"
cp -a /root/codex-wake-runtime "$BACKUP_DIR/runtime"
cp -a /root/.local/share/codex-wake "$BACKUP_DIR/accounts"
cp -a /root/codex-poem.env /root/codex_task_types.txt "$BACKUP_DIR/"
cp -a /etc/systemd/system/codex-poem.service /etc/systemd/system/codex-poem-web.service /etc/systemd/system/codex-wake-account@.service "$BACKUP_DIR/"
cp -a /etc/logrotate.d/codex-wake "$BACKUP_DIR/"
chmod -R go-rwx "$BACKUP_DIR"
```

如需备份人工交互身份，单独复制 `/root/.codex/config.toml` 和 `/root/.codex/auth.json`，不要把它们迁移进任一调度账户。

## 应用代码更新

1. 记录当前运行实例：`systemctl list-units 'codex-wake-account@*.service'`。
2. 运行 `npm test`。
3. 执行 `bin/install_runtime.sh` 复制脚本、运行时模块、systemd 模板和 logrotate 配置。
4. 执行 `systemctl daemon-reload`。
5. 先重启 Web 面板，确认账户列表和状态正常。
6. 等活动恢复批次结束后，再逐个重启账户实例。

只修改 Web 资源和 API 时，不需要重启正在生成内容的账户实例。

通过面板保存“计划参数”时不需要人工逐个重启。后端会记录当时正在运行的 UUID，校验并写入共享配置，然后逐个重启这些账户；停用或已停止账户保持原状态。任一重启失败时会恢复旧配置并重新拉起原运行账户。接口提示回滚也失败时，立即停止继续修改并检查 Web 日志和所有受影响账户日志。

## 升级固定 Codex CLI

不要覆盖旧目录，也不要自动跟随 `/usr/local/bin/codex` 更新。

```bash
NEW_VERSION=0.172.0
NEW_NATIVE=/path/to/new/native/codex
bin/install_pinned_codex.sh "$NEW_NATIVE" "$NEW_VERSION"
```

验证新二进制：

```bash
/opt/codex-wake/cli/$NEW_VERSION/codex --version
(cd /opt/codex-wake/cli/$NEW_VERSION && sha256sum -c SHA256SUMS)
```

`NEW_NATIVE` 必须指向官方安装包平台 bundle 中的 `.../vendor/<target>/bin/codex`。安装器会复制完整 bundle，而不是只复制主二进制；这样升级后 `codex-code-mode-host`、内置 `rg` 和沙箱资源仍能按 Codex 预期的相对路径加载。

然后使用一个停用的测试账户完成：

1. `codex login --with-api-key` 写入隔离 `CODEX_HOME`。
2. 新建真实 TUI 会话。
3. 检查 `originator` 为 `codex-tui`。
4. 使用 `codex resume` 恢复同一 UUID。
5. 检查 `task_complete`。
6. 使用 `codex delete --force` 删除测试会话。

验证通过后，在 `deploy/codex-wake-account@.service` 和 `deploy/codex-poem-web.service` 中把 `CODEX_WAKE_CODEX_BIN` 改为新路径。部署两个单元并执行 `systemctl daemon-reload` 后，逐个重启正在运行的账户，再重启面板。保留旧版本目录至少一个发布周期。

Web 服务使用新固定路径启动后，会把所有现有账户 `account.json` 中的 `cliVersion` 校准为实际固定版本，保证面板与后续结构化历史不再沿用旧版本标记。固定 CLI 不可用时跳过校准，面板仍可启动并显示诊断状态。

## 回滚

代码回滚：恢复备份的源目录和已安装脚本，执行 `systemctl daemon-reload`，重启 Web 面板和受影响账户。

回滚 CLI 时，将账户模板和面板单元的 `CODEX_WAKE_CODEX_BIN` 指回旧目录。执行 `systemctl daemon-reload` 后，逐个重启运行中的账户和面板。

账户误归档：在所有相关服务停止后，把 `/root/.local/share/codex-wake/archive/<UUID>-<时间>` 移回 `accounts/<UUID>`，再执行：

```bash
systemctl enable --now codex-wake-account@<UUID>.service
```

## 检查命令

```bash
systemctl status codex-poem-web.service
systemctl list-units 'codex-wake-account@*.service'
systemctl list-unit-files 'codex-wake-account@*.service'
journalctl -u 'codex-wake-account@<UUID>.service' -n 200 --no-pager

stat -c '%a %n' /root/.local/share/codex-wake/accounts
find /root/.local/share/codex-wake/accounts -name auth.json -exec stat -c '%a %n' {} \;
```

账户根目录应为 `0700`，`auth.json` 和 `account.json` 应为 `0600`。

## 面板验收清单

升级或迁移完成后逐项确认：

1. “API 账户”列出所有预期账户，原账号显示“服务器原账号迁移副本”。
2. 每个账户的开关能独立启停和设置自启，操作一个 UUID 不改变其他账户。
3. “运行概览”的账户总数、运行数、异常数、活动 TUI 和最早下一动作会自动刷新。
4. 账户详情“并发进程”显示全部固定槽位、会话 UUID、PID、启动/重启次数和运行时间，无需刷新浏览器。
5. 保存共享计划时只重启保存前正在运行的账户。
6. “生成记录”和“运行日志”可在全部账户与单一账户之间切换，记录显示账户来源，密钥不会出现在页面或下载文件中。
7. `/root/.codex/config.toml`、`auth.json` 和当前人工会话仍存在且未被修改。
