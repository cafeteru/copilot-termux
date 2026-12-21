# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

## [2.4.4] - 2026-12-21

### Fixed
- Routed `http://`/`https://` `xdg-open` calls to `termux-open-url` (`am start`) in `copilot-termux-preload.cjs` so tapping web links works reliably on Android 14/15 while keeping `termux-open` for `file://` links.
- Added unit, upstream compatibility, and `self-test` checks for `xdg-open` -> `termux-open-url` routing.

## [2.4.3] - 2026-12-21

### Fixed
- Set `COPILOT_DISABLE_KEYTAR=1` by default in `$PREFIX/bin/copilot` and `copilot-termux-preload.cjs` so `/logout` (`account.logout` / `session.account.logout`) removes saved credentials cleanly on Termux instead of failing with `Keychain error: Platform failure: no secret service provider or dbus session found`, and suppresses startup keychain warnings.

## [2.4.2] - 2026-12-08

### Fixed
- Disabled `requireViewBeforeApprove` in `cli-main.js` via `node:module` `registerHooks` in `copilot-termux-preload.cjs` so authorization prompts on Termux's short mobile viewport (especially with soft keyboard open and no `PgUp`/`PgDn` keys) never silently lock "1. Yes" against Enter.
- Narrowed the Android soft-keyboard multiline paste guard in `copilot-termux-preload.cjs` to wrap chunks only when non-newline characters follow `\r`/`\n`, preventing `\r\n`, fast double-Enter (`\r\r`), or `1\r` from being misclassified as a bracketed paste.
- Replaced the removed `--binary-version` check in `self-test` with `--help` for Copilot CLI 1.0.123+.

## [2.4.1] - 2026-11-28

### Fixed
- Rewrote malformed `copyToPrimary` OSC 52 sequences (`\x1b]52;p!;<base64>;\x07` -> `\x1b]52;c;<base64>\x07`) so Termux's Base64 decoder accepts copied text.
- Auto-bracketed unbracketed multiline pastes from Android soft keyboards (Gboard/Samsung IME) while `DECSET 2004` is active so embedded `\r` characters do not submit lines prematurely.
- Bridged `cli-native.node` `clipboardSetText`/`clipboardGetText` calls to `termux-clipboard-set`/`termux-clipboard-get` with a 1s timeout and 60s failure cooldown for safe fallback when Termux:API is unavailable.
- Added `COPILOT_TERMUX_MOUSE_SCROLL=0` option to disable `DECSET 1002` injection when native Termux long-press selection or tap-to-keyboard is preferred.

### Known Limitations
- Termux's native long-press selection cannot span beyond the currently visible viewport in Copilot's alternate-screen TUI (`\x1b[?1049h`) and cancels when scrolling (`rowsInHistory == 0`). Use `/copy`, `copyOnCodeBlockClick`, or `/share file` for multi-screen copies.

## [2.4.0] - 2026-11-11

### Changed
- Renamed project to `copilot-termux` to reflect ongoing adaptation and enhancements of GitHub Copilot CLI for Termux across releases.
- Updated repository URLs, installation commands, updater endpoints, and documentation.
- Added backwards-compatible fallback resolution for `$HOME/copilot-termux` and `$HOME/copilot-termux-setup` directories and release endpoints in launcher and `copilot-termux-update`.

## [2.3.2] - 2026-11-11

### Fixed
- Fixed update detection in `$PREFIX/bin/copilot`: previously used inequality (`!=`), triggering downgrade notices when local versions were ahead of GitHub releases (e.g. `v2.3.0 -> v2.2.0`). Now compares versions semantically (`sort -V`) so update notices only trigger when a strictly newer release is detected.
- Added self-test check verifying semver comparison in the launcher.

## [2.3.1] - 2026-11-11

### Fixed
- Fixed touch scrolling in Termux: Copilot CLI enables mouse tracking using `MOUSE_ANY` (`\x1b[?1003h\x1b[?1006h`), which Termux's terminal emulator ignores. In alternate-screen mode, this caused Termux to translate finger swipe gestures into Up/Down arrow keys, cycling command history instead of scrolling the conversation. The preload hook now injects `\x1b[?1002h` alongside `\x1b[?1003h` so Termux activates mouse-wheel scroll events natively.
- Added self-test verification for `DECSET 1002` injection on `stdout.write`.

## [2.3.0] - 2026-11-11

### Added
- Interactive startup update prompt: when launching `copilot`, checks both upstream Copilot CLI npm releases and `copilot-termux-setup` repository releases.
- Prompts user `¿Deseas actualizar ahora? [s/N]` upon detecting an update, and automatically executes `copilot-termux-update` before launching the new version.
- Configurable check interval via `COPILOT_UPDATE_CHECK_INTERVAL` (default 3600s), manual check force via `COPILOT_CHECK_UPDATE=1`, and bypass via `COPILOT_NO_UPDATE_CHECK=1`.

## [2.2.0] - 2026-11-01

### Added
- Non-blocking background update checker in `$PREFIX/bin/copilot`: checks GitHub releases once per 24 hours asynchronously without delaying launch or blocking offline usage.
- On-screen notification in interactive terminals when a new version of `copilot-termux-setup` is available.
- Added self-test check verifying background update check presence in launcher (16 total checks).

### Changed
- `copilot-termux-update` automatically clears pending update notices upon completion.
- Documented one-line `curl` installer in `README.md`.

## [2.1.0] - 2026-11-01

### Added
- `copilot-termux-update` CLI tool installed to `$PREFIX/bin/copilot-termux-update` for one-command updates of the setup repository, wrapper scripts, glibc hooks, and upstream Copilot engine.
- `setup.sh update` action alias.
- Added self-test check verifying `copilot-termux-update` presence and permissions (15 total checks).

### Changed
- Always enforce `--force` reinstallation of `@github/copilot-linux-arm64` during setup/updates to keep native binaries in lockstep with `@github/copilot`.
- Documented update commands in `README.md`.

## [2.0.0] - 2026-11-01

### Added
- Pure native Termux installation without `proot-distro` or `patchelf`, executing `@github/copilot-linux-arm64/copilot` directly via `$PREFIX/glibc/lib/ld-linux-aarch64.so.1`.
- Bionic shell wrapper (`$PREFIX/glibc/libexec/copilot-shell/bash`) configured as `COPILOT_BASH_PATH` and `SHELL` so shells spawned directly by Copilot's Rust engine (`runtime.node`) restore `LD_PRELOAD` (`libtermux-exec-ld-preload.so`), `TMPDIR=$PREFIX/tmp`, and `DBUS_SESSION_BUS_ADDRESS=disabled:`.
- Automatic `resolv-conf` package installation and `$PREFIX/etc/tls/certs` + `$PREFIX/tmp` directory initialization.
- Expanded 14-check `self-test` verification suite (`bash setup.sh self-test`), now also executed automatically at the end of `bash setup.sh`.

### Changed
- Removed `proot-distro` dependency and container overhead in favor of native glibc execution on Termux.
- Updated `copilot-termux-preload.cjs` to strip `LD_PRELOAD` and `LD_LIBRARY_PATH` when spawning glibc ELF binaries while preserving `libtermux-exec` for Bionic child processes.
- Updated `README.md` with technical architecture and `self-test` coverage details.

### Fixed
- Unexpected Copilot session shutdowns (`SIGTERM`/`SIGHUP`) caused by orphaned `dbus-daemon --fork` processes hitting Android's Phantom Process Killer limit when CLI tools (`glab`, `gh`, keyring checks) probed D-Bus without an active bus.
- Failed shebang execution (`#!/usr/bin/env: bad interpreter`) inside Copilot's `bash` tool caused by `runtime.node` (Rust) spawning shells via native `fork/exec` without `LD_PRELOAD`.
- `Permission denied` errors on `/tmp` during tool execution by enforcing `TMPDIR=$PREFIX/tmp`.
- Missing OS TLS trust anchor directory warning (`$PREFIX/etc/tls/certs`).
- `Segmentation fault` (exit 139) on Android 14+ / SDK 35 caused by `patchelf` corrupting Node SEA ELF headers.
