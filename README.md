# dsh-gpt-compat

为 DeepSeek Harness（DSH）上的 GPT / Codex 模型修复“同级 sandbox 权限重复请求”兼容问题。

GPT/Codex 有时会在工具参数中重复传入当前已经生效的 `sandbox_permissions`。这个请求并没有提升权限，但 DSH `rc.6`–`rc.8` 的 Bash / 文件工具会先按“新提权”校验参数，进而报错或触发不必要的 approval。

本包把**与当前 standing policy 完全相同**的权限请求视为 no-op：

- Bash：忽略同级请求携带的 escalation 字段，保持当前 policy，不发起 approval。
- 文件工具：同级请求直接复用当前 policy。
- 真正请求更高权限时仍走 DSH 原有校验和 approval，安全边界不变。

> 这不是 GPT 模型供应商配置包，也不会替你添加 API Key 或模型。它只修复工具调用兼容性。
>
> 本项目仅通过 GitHub 源码发布；`package.json` 标记为 `private`，不会发布到 npm（npm 上的同名包属于其他作者，与本项目无关）。

## 特点

- 已针对 DSH `0.1.0-rc.6`、`rc.7`、`rc.8` 官方包做集成测试。
- 双文件全部预检后才写入；任一 source fragment 漂移就退出，不猜测、不部分修改。
- 每个文件通过临时文件 + rename 原子替换；普通 I/O 失败会回滚，回滚不完整时保留备份并明确报错。
- 受管 SHA-256 备份；卸载仅在当前文件仍等于本包产物时恢复，避免覆盖后续人工修改或 DSH 升级。
- 安装时记录精确的 DSH root / bin / home；多轮升级或分目标重打后，卸载会一次恢复全部当前活动的受管目标。
- 重复执行安全；适合 DSH 升级后重新运行。
- **不会自动启动、停止或重启 DSH。**

## macOS / Linux 安装

```bash
git clone https://github.com/1396634704/dsh-gpt-compat.git
cd dsh-gpt-compat
./install.sh
```

指定另一套 DSH：

```bash
./install.sh /path/to/DSH_HOME /path/to/dsh
```

安装器会把运行文件复制到：

```text
<DSH_HOME>/plugins/dsh-gpt-compat/
```

然后应用补丁，并在安装目录写入 `install.json` 绑定精确的 DSH root / bin / home，供无参数卸载安全定位原实例。它不会重启 DSH；请在你方便时自行重启目标 DSH。

## Windows PowerShell

```powershell
git clone https://github.com/1396634704/dsh-gpt-compat.git
cd dsh-gpt-compat
.\install.ps1
```

指定路径：

```powershell
.\install.ps1 -DshHome "D:\dsh-home" -DshBin "C:\path\to\dsh.cmd"
```

Windows 安装入口按 PowerShell 5.1 / 7+ 兼容语法编写；GitHub Actions 会在 `windows-latest` 的 Windows PowerShell 5.1 上执行三版本核心测试和完整安装/卸载生命周期。

## 检查状态

```bash
node ~/.dsh/plugins/dsh-gpt-compat/cli.mjs check
```

可能状态：

- `applied`：补丁已在目标 DSH 文件中。
- `not-applied`：识别为支持的上游源码，但尚未打补丁。
- `source-drift`：DSH 版本或源码结构变化，本包拒绝猜测修改。

JSON 输出：

```bash
node cli.mjs check --json
```

## DSH 升级后重打

DSH 升级通常会覆盖其全局 npm 包。升级后，在重启目标 DSH 前重新执行：

```bash
node ~/.dsh/plugins/dsh-gpt-compat/cli.mjs apply
```

也可以把这一行放进你自己的 DSH 启动/重启脚本，位置必须在启动 DSH 进程之前。本包本身不会修改你的守护脚本。

## 恢复 / 卸载

恢复本包当前全部活动的受管修改：

```bash
node ~/.dsh/plugins/dsh-gpt-compat/cli.mjs restore
```

恢复并删除安装目录（默认读取安装时保存的 `install.json`，不会误用 PATH 中另一套 DSH）：

```bash
node ~/.dsh/plugins/dsh-gpt-compat/uninstall.mjs
```

旧安装没有 `install.json`，或你要显式覆盖目标时：

```bash
node /path/to/dsh-gpt-compat/uninstall.mjs /path/to/DSH_HOME /path/to/dsh
```

如果 DSH 文件在打补丁后又被升级或人工修改，restore 会拒绝覆盖，退出码为 `4`。

所有命令都不会重启 DSH。恢复后请在方便时自行重启。

普通 I/O 异常由回滚处理；进程被 `SIGKILL`、机器断电等不可捕获中断不具备跨文件事务日志保证。此类极端情况先运行 `check`，再依据受管备份恢复。

## CLI

```text
node cli.mjs apply   [--bin /path/to/dsh | --root /path/to/package] [--home ~/.dsh]
node cli.mjs check   [--bin /path/to/dsh | --root /path/to/package]
node cli.mjs restore [--bin /path/to/dsh | --root /path/to/package] [--home ~/.dsh]
```

退出码：

| 退出码 | 含义 |
|---:|---|
| 0 | 成功 / 已应用 |
| 1 | check 检测到尚未应用 |
| 2 | 参数、路径、状态文件或 I/O 错误 |
| 3 | 上游源码漂移，拒绝修改 |
| 4 | 恢复校验失败，拒绝覆盖 |

受管状态和备份位于：

```text
<DSH_HOME>/state/dsh-gpt-compat.json
<DSH_HOME>/backups/dsh-gpt-compat/<timestamp>/
```

## 为什么不是普通 Cordis 运行时插件

DSH 在进入 `tools/pre-execute` 事件之前，已经对工具参数做了 lossless snapshot 和 deep freeze。该事件只能 allow / deny / ask，不能替换 `exec.arguments`。因此普通运行时插件无法安全删除冗余 escalation 字段。

本项目采用严格、可恢复的源码补丁器，并在 source drift 时 fail closed。若未来 DSH 官方原生支持 same-mode no-op，本项目会将对应版本识别为无需补丁或发布新版适配。

## 测试

```bash
npm test
```

集成测试会从 npm 获取 DSH `rc.6`、`rc.7`、`rc.8` 的官方 Bash / FS 工具包，并逐版本验证：

- apply；
- 二次 apply 幂等；
- check；
- restore 字节级还原与补丁后外部修改防覆盖；
- 分目标、多 application 一次恢复；
- 旧 state、root symlink、Windows 本地 `.bin/dsh.cmd`；
- 不完整补丁拒绝、第二目标 source drift 零部分写入；
- state I/O 失败退出 `2` 并回滚；
- 真实 rc.8 Bash/FS ToolDefinition 权限语义：same-mode 0 approval、真实提权 1 approval、缺 justification 执行前拒绝；
- macOS/Linux 与 Windows PowerShell 安装、重复安装、无参数卸载。

## 安全说明

本包只对“请求模式 === 当前模式”的情况做 no-op。任何不同模式仍由 DSH 原有 sandbox / approval 栈决定，插件不会自动授权更高权限。

## License

MIT
