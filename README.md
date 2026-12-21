# DSH Desktop

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)

English | [中文](README.zh.md)

> ⚠️ **Disclaimer**: **pure LLM Coding by a script kiddie** — built entirely through AI conversations, with no human code review.
> Please review the source code yourself before using it in production. Issues welcome: https://github.com/HGXY2004/dsh-desktop

A Windows 10/11 desktop app built around **DeepSeek Harness (dsh)**. The harness and its entire runtime live inside **WSL2**; the desktop shell only bootstraps, supervises, and windows it - zero-config on first launch, with all dsh configuration surfaces and plugin extensibility preserved.

## Architecture

```
┌────────────────────────── Windows 10/11 ──────────────────────────┐
│  DSH Desktop (Electron)                                           │
│  ├─ Control center: status / settings / plugins / config / logs    │
│  ├─ Main window: the dsh Web GUI (http://127.0.0.1:<port>)         │
│  └─ Bootstrapper driven through wsl.exe ↓                          │
│ ────────────────────────── WSL2 (Ubuntu, ...) ──────────────────── │
│  ~/.dsh-desktop/                 ← all user-space, no sudo         │
│  ├─ runtime/node-v22.x/          ← Node.js from the official tar   │
│  ├─ npm-global/                  ← dsh, pnpm (private prefix)      │
│  └─ state/                       ← pid & co.                       │
│  ~/.dsh/                         ← native dsh home (profiles, ...) │
│  └─ profiles/web/                ← web profile (auto-initialized)  │
│  dsh web --host 127.0.0.1 --port 0  ->  WSL2 localhost forwarding  │
└───────────────────────────────────────────────────────────────────┘
```

Design points:

- **dsh stays untouched**: the desktop app is a lifecycle shell around `dsh web`. Every dsh capability (`--patch`, `--dump-config`, `dsh plugin`, profiles) remains available.
- **No sudo ever**: Node.js / dsh / pnpm install under `~/.dsh-desktop` in the distro; a shipped `launch.sh` assembles the PATH.
- **Network-friendly**: Node mirror and npm registry are configurable fallback chains (default npmmirror -> official).

## Requirements

- Windows 10 (1903+, with WSL2 support) or Windows 11
- WSL2 enabled with any distro (Ubuntu recommended; `wsl -l -v` shows VERSION 2)
- Internet on first launch (downloads Node.js ~30MB and dsh); offline afterwards

No WSL2 yet? Run `wsl --install -d Ubuntu` as administrator, reboot, and finish the distro init in the Microsoft Store.

## Quick start

### Installer

1. Build or obtain `DSH Desktop-1.0.0-setup.exe` (NSIS; a portable build is also produced)
2. On launch the app automatically: detects WSL2 + distro, installs the user-space runtime (Node.js + dsh + pnpm) inside it, starts `dsh web`, and opens the desktop window
3. Configure models / API keys in the Web GUI settings (stored inside WSL at `~/.dsh`, identical to the CLI)

### From source

```powershell
npm install        # .npmrc points at npmmirror mirrors
npm start          # dev run
npm run smoke      # headless end-to-end verification (exit 0 = pipeline ready)
npm run dist       # build the Windows installer + portable (release/)
```

## Preserved configuration

DSH Desktop intercepts nothing. Desktop settings (`%APPDATA%/dsh-desktop/settings.json`) only decide *how dsh is launched*:

| Desktop setting | dsh side |
|---|---|
| Workspace (Windows path) | mapped to `/mnt/c/...` as dsh's launch cwd (workspace root) |
| DSH_HOME | injected as `DSH_HOME` (default `~/.dsh`) |
| Fixed port | `dsh web --port` (0 = OS-picked) |
| Extra args | passed through to `dsh web` (e.g. `--patch extra.yml`) |
| Extra env vars | per-line KEY=VALUE injected into the dsh process |
| Node mirror / registry / dsh version | bootstrapper parameters |

dsh's own layering is editable in the **Config** tab (or via `\\wsl.localhost\<distro>\home\<user>\.dsh` in any editor):

`dsh.profile.bundles -> profiles/web/cordis.patch.yml -> ~/.dsh/cordis.patch.yml -> --patch`

## Safe mode & auto-fallback (1.1.0+)

When a normal start breaks on user plugins / extra args / env vars, DSH Desktop can degrade to **safe mode**: dsh boots the dedicated pristine profile `desktop-safe` (auto-initialized from the shipped web template on first use, then reused idempotently).

| | Normal | Safe mode |
|---|---|---|
| profile | `web` (all your plugin layers) | `desktop-safe` (official `dsh-base` + `dsh-web-app` bundles only) |
| profile patch layer | `profiles/web/cordis.patch.yml` | `profiles/desktop-safe/cordis.patch.yml` (starts empty) |
| extra args / extra env / DSH_HOME override | applied | all ignored |
| DSH_HOME | setting or default `~/.dsh` | always the default `~/.dsh` (sessions & credentials stay visible) |
| bind host / port / workspace | applied | applied |

> Note: the home layer `~/.dsh/cordis.patch.yml` stacks onto every profile including safe mode (native dsh behavior); it is not a plugin layer and rarely the culprit.

Three ways in:

- Control center Status tab -> **Safe restart**; the Server menu and the tray menu have the same entry
- Direct launch: `"C:\Program Files\DSH Desktop\DSH Desktop.exe" --safe` (make a "DSH Desktop (safe mode)" desktop shortcut)
- **Auto-fallback**: with auto-restart enabled, 3 consecutive failed retries degrade once to safe mode (Settings -> "fall back to safe mode after retries", on by default). The control center flags the degradation and "Restart" returns to normal mode; a safe-mode server that itself fails never degrades again - no ping-pong.

Related mechanism: a **startup watchdog** - 180s of total silence with no ready line counts as a hung start and feeds the normal retry/fallback chain (first-use pnpm install output keeps resetting the timer, so it is never killed by mistake).

## Extensibility

- **Plugins**: the Plugins tab is a graphical front for `dsh plugin --profile web <pnpm args>` - `add / remove / update / outdated / ls / why`; packages declaring `dsh.bundle` join the layer stack automatically.
- **Arbitrary CLI**: the "dump composed config" button runs `dsh --profile web --dump-config`; any other args can be passed in the input box.
- **WSL terminal**: one click opens a terminal in the workspace (Windows Terminal preferred) for native dsh/pnpm use.
- **Profiles**: switch or add profiles by editing "extra args" (e.g. a `--profile tui` boot) - native dsh semantics throughout.

## Troubleshooting

- **"WSL2 required"**: run `wsl --install -d Ubuntu`; convert a WSL1 distro with `wsl --set-version <name> 2`.
- **localhost forwarding broken**: make sure it is not disabled in `%USERPROFILE%\.wslconfig` (on by default). The app keeps probing and logs progress.
- **Corporate network / offline**: point the mirror chains at internal sources in settings; or bootstrap `~/.dsh-desktop` once on a connected machine and copy the tree over.
- **Upgrading dsh**: set the dsh version in settings (or keep `latest`) -> "Reinstall runtime (force)".

## License

MIT
