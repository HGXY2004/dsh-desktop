# DSH Desktop 1.1.0 — 安全模式与自动降级 / safe mode & auto-fallback

## 新增内容 / What's new

### 1. 安全模式（仅启动纯净 DSH） / Safe mode (pure dsh only)

以专用纯净 profile `desktop-safe` 启动 `dsh web`：首次进入时由 dsh 内置 web 模板
自动初始化（`--from-default-profile web`，需要联网跑一次 pnpm 安装两个官方 bundle），
之后幂等复用。

Safe mode boots `dsh web` on the dedicated pristine profile `desktop-safe`:
initialized once from the shipped web template on first use, then reused.

安全模式忽略的东西（可能的故障源）：用户插件层（profile `web` 的全部插件）、
profile patch、`extraArgs`、`extraEnv`、DSH_HOME 覆盖。保留的东西：默认
`~/.dsh`（**会话与凭据可见**）、绑定地址 / 端口 / 工作目录。

Ignored (likely breakage sources): user plugin layers, profile patch, extraArgs,
extraEnv, the DSH_HOME override. Kept: the default ~/.dsh (sessions & credentials
stay visible), bind host / port / workspace.

入口 / entry points：

- 控制中心「状态」页 **安全模式重启 / Safe restart**；「服务器」菜单、托盘菜单同款
- 命令行直启 `DSH Desktop.exe --safe`（可建桌面快捷方式）
- 自动降级（见下）

### 2. 自动重试失败后降级至安全启动 / Auto-fallback to safe boot after retries

原 1.0.1 行为：服务器异常 → 自动重试最多 3 次 → 放弃。1.1.0 在其后追加一步：
重试用尽且当前不是安全模式 → **自动降级为安全模式再试一次**。控制中心会显示
「已自动降级至安全模式」的醒目提示，点「重启服务器」即恢复正常模式。

安全模式自身失败只重试、不再降级，绝无正常↔安全来回震荡。设置页可关闭
「自动重试用尽后降级至安全模式」（默认开启；需开启自动重启）。

Previously: failure -> up to 3 auto-retries -> give up. Now: retries exhausted
(and not already in safe mode) -> one automatic degradation to safe mode, with
a prominent control-center notice. A failing safe-mode server retries but never
degrades again - no ping-pong. Toggle in Settings (default on; requires
auto-restart).

### 3. 启动看门狗 / Startup watchdog

启动期间 dsh 连续 180 秒零输出且未打印就绪 URL → 视为卡死，杀掉并按普通失败
进入重试 / 降级链。首次安全模式引导的 pnpm 安装会持续打印进度、不断重置计时。

180s of total silence with no ready line counts as a hung start and feeds the
retry/fallback chain; pnpm install output keeps resetting the timer.

## 安装方式 A：完整安装器（推荐）/ Full installer (recommended)

下载 Release 附件 `DSH.Desktop-1.1.0-setup.exe`（NSIS）覆盖安装，或使用
`DSH.Desktop-1.1.0-portable.exe`（便携版）。配置与 WSL2 内运行时不受影响。

## 安装方式 B：asar 原地补丁（无需重装）/ In-place patch

前提：已安装 DSH Desktop（`C:\Program Files\DSH Desktop`），WSL2 内 dsh ≥ 0.1.5。

1. 解压本压缩包
2. 双击 `install-patch-1.1.0.bat`，UAC 弹窗点「是」（仅一次）
3. 脚本自动完成：退出应用 → 停止 WSL 内旧服务器 → 备份 `resources\app.asar`
   为 `app.asar.bak-pre-1.1.0`（仅首次）→ 安装新 `app.asar` → 询问以
   **正常 / 安全模式 / 稍后自行** 启动

⚠️ 安装瞬间 WebUI 会话服务器会终止；会话已持久化，重启后在历史会话中继续即可。

**回滚 / Rollback**：把 `app.asar.bak-pre-1.1.0` 复制回 `app.asar`。

## 文件清单 / Contents

- `app-1.1.0.asar` — 打包后的应用主体
- `install-patch-1.1.0.bat` / `install-patch-1.1.0.ps1` — 原地补丁安装器
- `PATCH-NOTES-1.1.0.md` — 本说明

## 验证 / Verification

- `node tools/verify-safe-mode.mjs` — 命令构建 + 重试/降级决策表 + 完整失败剧情模拟
- `bash tools/dry-run-launch.sh` — 假 dsh + 沙箱 HOME 演练真实启动命令的引号与两个 manifest 分支
- `npm run smoke`（源码树内）— Windows 侧无头全链路验证；`--smoke --safe` 可验证安全模式链路
