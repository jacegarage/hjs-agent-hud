---
name: hjs-hud-configure-zh-cn
description: 配置、预览或诊断 HJS Codex HUD。用户提到给 HUD 换主题、调整进度条、查看 HUD 设置、HUD 不显示、cxhud watch 提示多个会话、需要确认 PID 或想在普通终端连接 HUD 时使用。Use for previewing, configuring, or diagnosing HJS Codex HUD.
---

# 配置 HJS Codex HUD

从本文件目录向上两级找到插件根目录，再用 `node "<插件根目录>/bin/cxhud.mjs"` 执行下面的子命令。使用本插件携带的程序。macOS 需要 [Node.js](https://nodejs.org/) 22 或更新版本，可通过 Node.js 官网安装。用 `node --version` 和 HUD 的 `doctor` 自检。用带绝对路径的实参，保留引号。

- **终端命令**：需要在普通终端共用已安装的插件时，从插件根目录执行 `node scripts/cxhud.cjs install --existing`，再用 `type -a cxhud` 确认指向 `~/.local/bin/cxhud`。该命令支持 `cxhud update`，更新后检查 `cxhud --version` 和 `cxhud doctor`。仅在明确要求移除插件和入口时运行 `cxhud uninstall`。独立包按原安装方式维护。
- **看效果**：运行 `preview --plain`。结果使用合成数据。要看渐变，给用户同一程序的 `preview --visual` 命令，由用户在支持图形的终端执行。
- **跨仓工作树**：内嵌页脚汇总本会话的其他仓库和冲突文件数。只有一个已接入的会话时，在同目录另一个终端运行 `HJS_HUD_WORKTREES=all cxhud watch`。多会话先按下方方法选定 PID。`all` 只展开选定会话已登记的工作树。只有单仓时保留原布局。按 Ctrl+C 退出监看，省略变量再运行恢复摘要。缺项核对会话归属和建树工具的索引，单独 bind 只绑定当前仓。
- **查看配置**：运行 `theme show`。询问可用配色时运行 `theme list`。主题编号可跟进度条样式 a–e，省略时使用 a。a 是带交错点阵的方块，b 是斜块，c 是线条，d 是圆点，e 是方点。
- **换主题**：先将用户给出的名字或编号和 `theme list` 匹配。唯一匹配且用户明确要求应用时，运行 `theme set <编号> [dark|light]`，再用 `theme show` 和 `preview --plain` 验证。例如“换成浅色橙柚薄荷”对应 `theme set B2b light`。有多个候选时给少量选项。导入用户指定的文件用 `theme import <路径>`。仅调整一个颜色或进度条时，先读取当前配置，再用输出中的 `theme` 对象生成临时 JSON，用 `theme import` 验证并应用，保留其余字段。配置落在 HUD 自有配置文件，尊重用户设置的环境变量路径，不修改 Codex 全局配置。
- **排查连接**：运行 `doctor`。其中的终端状态只代表命令执行的环境。插件的 HUD 显示用 `codex --no-daemon` 启动。请让用户在 `/hooks` 审查并信任插件的两个会话钩子，再开始或恢复会话。cmux 或已有 tmux 会自动分屏。普通终端可用上述绝对路径运行 `pane`（需要 tmux），或在第二个独立 shell 进入同一目录后运行 `watch`，同目录多个会话按下方步骤处理。

## 同一目录有多个会话

1. 给当前会话提供命令前，先查 HUD 私有登记中同目录、owner 与 pid 都存活的记录。进程号用 pid，不用 owner。对照目标会话标识，不能按候选顺序、进程号大小或目录猜测。
2. 用插件的 `src/session-store.mjs` 中的 readControl 读取候选登记。有 sessionId 时精确核对，并按 `src/watch.mjs` 用 verifySessionFile 或 findSessionFile 核验。启动器没有 sessionId 时，调用 `src/system.mjs` 的 findSessionFile(pid, home)，再用同模块的 verifySessionFile(file, home, CODEX_THREAD_ID) 核对返回文件的主会话标识。文件名可能有附加编号，不能用文件名后缀判断归属。只输出匹配结果，不打印日志正文、路径或会话标识。
3. 唯一匹配后给出填好实际数字的 `HJS_HUD_WORKTREES=all cxhud watch PID`。未能唯一匹配时说明原因，请用户在目标对话里发起核对，或用终端设备号区分。进程退出、会话切换或重启后重新核对。不要保存或复用旧 PID。

结尾说明实际验证结果和配置文件路径。不要把真实会话内容放进示例，不代替用户信任钩子，不默认安装系统依赖。
