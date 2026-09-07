# 多账户隔离说明

## 目标

多账户模式用于同时维护多个 OpenAI Responses API 兼容端点或 API Key。每个启用账户独立执行完整唤醒流程，一个账户成功不会替代其他账户的成功。

系统仍通过真实 Codex 交互式 TUI 工作：新会话使用 `codex [PROMPT]`，恢复会话使用 `codex resume`。项目不会调用 `codex exec`，不会伪造 `codex-tui` 客户端标识。

## 身份边界

人工交互身份：

```text
/usr/local/bin/codex
/root/.codex/config.toml
/root/.codex/auth.json
/root/.codex/sessions/
```

定时账户身份：

```text
/opt/codex-wake/cli/<VERSION>/codex
/root/.local/share/codex-wake/accounts/<UUID>/codex-home/
```

账户服务显式设置自己的 `CODEX_HOME`。Codex profile 不能隔离 `auth.json`，所以系统不会用 profile 代替独立 `CODEX_HOME`。

## 创建和换钥

1. 后端验证名称、HTTPS 地址和模型格式。
2. 创建权限为 `0700` 的账户目录和临时 Codex home。
3. 生成只包含该端点和模型的 `config.toml`。
4. API Key 通过 stdin 传给固定版本 CLI 的 `codex login --with-api-key`。
5. CLI 登录成功且生成 `auth.json` 后，账户才写入面板元数据。
6. 创建失败时删除未完成目录；换钥失败时保留旧 `auth.json`。

浏览器接口永远不会返回 API Key。面板显示的 12 位十六进制值是 SHA-256 指纹前缀，仅用于区分是否换过密钥，不能还原密钥。

## 服务器原账号迁移

面板通过 `/api/legacy-account` 检查 `/root/.codex/config.toml` 和 `/root/.codex/auth.json`，只返回端点、模型和密钥指纹，不返回认证内容。点击“导入服务器原账号”后执行事务化迁移：

1. 将原配置、认证、旧历史和每日输出复制到新 UUID 目录。
2. 用固定版本 CLI 和新账户自己的 `CODEX_HOME` 执行真实 TUI 测试。
3. 测试成功后停止 `codex-poem.service` 并取消其自启。
4. 启用 `codex-wake-account@<UUID>.service`。
5. 任一步失败时移除未完成 UUID；如果旧服务之前正在运行或已启用，则恢复对应状态。

迁移不会移动、覆盖或删除 `/root/.codex`，所以正在使用的人工 Codex TUI 会话不受影响。一个 `origin = legacy-import` 的账户已经存在时，接口不会再次重复导入。

## 调度关系

以下配置由所有账户共享：

- 允许运行时间段
- 成功后的随机等待
- 单次 TUI 超时
- 同一固定槽位会话的无成功轮换时间
- 并发恢复槽位数和单批限制
- 任务类型列表
- 错误处理策略

共享计划保存采用事务流程。系统先记录保存时正在运行的 UUID，完成守护程序配置校验和原子写入后，再逐个重启这些实例。只启用自启但当前已停止的账户不会被意外启动。任何实例应用失败时，系统恢复上一份配置并重新启动保存前的运行实例；如果回滚本身失败，接口返回 `CONFIG_ROLLBACK_FAILED`，需要立即按账户日志检查。

以下数据按账户隔离：

- API 地址、模型和 API Key
- Codex config、auth 和 sessions
- 固定恢复槽位与会话 UUID
- systemd 服务状态和日志
- 生成历史、每日输出和当前状态

每个实例名称为：

```text
codex-wake-account@<UUID>.service
```

面板中的账户开关对应 `systemctl enable/disable --now`，同时控制当前运行和下次开机自启。账户卡片的“启动/停止”只控制本次 systemd 运行状态，不改变自启；“重启”也只影响该 UUID。概览页不直接批量启停账户，避免误操作其他密钥。

## 历史和日志

每次成功内容同时写入账户内 JSONL 主记录、兼容 TSV 和每日输出。全局“生成记录”可按账户筛选，每条记录都带账户名称和 UUID；账户详情只显示该账户。编辑会增加 revision，删除先进入 30 天回收站，支持恢复和永久删除。勾选“选择全部结果”后，面板由服务端直接处理当前账户、日期和关键词筛选命中的全部记录，不会逐页下载记录 ID，也没有 500 条上限；未勾选全部时仍可只处理手动选中的记录。

运行日志位于账户自己的 `logs/`，由 logrotate 管理。全局日志页可以合并查看或按账户筛选；选中具体账户后可查看轮转文件、下载、清空当前文件、按日期删除旧文件或清空该账户全部日志。输出前会根据该账户 `auth.json` 对密钥做精确脱敏。日志和历史的写操作都记录面板审计事件。

## 错误隔离

| 错误 | 行为 |
| --- | --- |
| 401、403、无效 API Key | 默认停止；按计划页面对应策略处理 |
| 中转站拒绝 `codex-tui` | 默认停止；按计划页面对应策略处理 |
| 429 | 默认仅该账户进入限流暂停；可改为补位或停止 |
| 网络、超时、5xx、内容不合格、重复或未知错误 | 按计划页面的账户内恢复策略处理 |
| 某账户 config/auth/session 损坏 | 停止该账户，其他账户继续 |
| tmux、磁盘或 systemd 等主机级故障 | 可能影响多个账户，需要查看系统日志 |

换钥或编辑端点时，服务先等待该账户停止，再清理它自己的 session、recovery 和 TUI 工作目录。其他 UUID 目录不会被访问。

## 全局限制器

每个账户仍遵守计划页面中的账户内并发和每分钟启动数。其外还有跨账户硬上限：

- `globalMaxActiveTui`
- `globalMaxStartsPerMinute`

启动 TUI 前，进程通过一个原子文件锁申请租约。租约记录账户 UUID、父进程 PID、获得时间和过期时间。服务正常结束会释放租约；父进程异常退出后，下一次申请会清理失效 PID 的租约。

全局启动计数只在真正获得启动资格时写入。等待容量的槽位保持原任务和原会话 UUID。

## API

所有写接口都需要已登录面板会话和 CSRF Token。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/accounts` | 账户、状态、CLI 和全局用量 |
| `POST` | `/api/accounts` | 创建账户并执行 CLI 登录 |
| `PUT` | `/api/accounts/:id` | 编辑端点、模型和名称 |
| `POST` | `/api/accounts/:id/key` | 验证并替换 API Key |
| `POST` | `/api/accounts/:id/test` | 运行一次真实 TUI 测试并清理会话 |
| `PUT` | `/api/accounts/:id/enabled` | 启用或停用账户及其自启 |
| `POST` | `/api/accounts/:id/service/:action` | 手动启动、停止或重启 |
| `GET` | `/api/accounts/:id/logs` | 获取该实例日志 |
| `GET` | `/api/accounts/:id/logs/files` | 列出该账户日志与轮转文件 |
| `GET` | `/api/accounts/:id/logs/download` | 下载脱敏后的指定日志文件 |
| `DELETE` | `/api/accounts/:id/logs` | 按文件、日期或账户清理日志 |
| `GET` | `/api/accounts/:id/history` | 获取该账户生成历史 |
| `PATCH` | `/api/accounts/:id/history/:recordId` | 编辑记录并检查 revision |
| `DELETE` | `/api/accounts/:id/history/:recordId` | 将记录移入回收站 |
| `POST` | `/api/history/delete-all` | 按账户、日期和关键词将全部匹配记录移入回收站 |
| `POST` | `/api/accounts/:id/history/delete-all` | 将该账户全部匹配记录移入回收站 |
| `POST` | `/api/accounts/:id/history/restore-all` | 恢复该账户回收站中的全部匹配记录 |
| `DELETE` | `/api/accounts/:id/history/purge-all` | 永久删除该账户回收站中的全部匹配记录 |
| `DELETE` | `/api/accounts/:id` | 停止并归档账户 |
| `GET` | `/api/accounts/stream` | SSE 实时状态 |
| `PUT` | `/api/accounts/settings` | 修改跨账户硬上限 |
| `GET` | `/api/status` | 账户池汇总状态；无账户时返回旧服务兼容状态 |
| `POST` | `/api/legacy-account/import` | 复制、测试并接管服务器原账号 |

## 兼容范围

自定义 provider 使用 Codex 的 `wire_api = "responses"`。端点必须实现 Codex 所需的 Responses API 流式行为。仅实现 `/v1/chat/completions` 的服务不能直接使用。

TUI 会话识别依赖 Codex JSONL 中的 `session_meta`、`originator`、`cli_version`、`event_msg` 和 `task_complete`。因此调度器 CLI 必须固定版本，并在升级前完成真实创建、恢复、完成事件读取和删除测试。
