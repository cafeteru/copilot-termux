# copilot-termux: GitHub Copilot CLI for Termux (Pure Native - No PRoot)

Native adaptation and optimization of **GitHub Copilot CLI** directly on **Termux** (Android/aarch64) without PRoot or containers.

## Background

GitHub Copilot CLI ships a self-contained Node.js Single Executable Application (`@github/copilot-linux-arm64/copilot`) and native Rust addons (`runtime.node`, `cli-native.node`, `copilot-runtime`) compiled against **glibc**, which is incompatible with Android's Bionic libc.

Why earlier approaches failed on modern Android (Android 14/15+):
1. **ELF corruption with `patchelf`:** Running `patchelf` on Node/SEA binaries corrupts ELF program headers (`PHDR`), causing `Segmentation fault` (exit 139) on Android 14+.
2. **Bionic `LD_PRELOAD` vs Rust subprocesses:** Termux's `LD_PRELOAD` (`libtermux-exec-ld-preload.so`) is compiled for Bionic and crashes glibc processes if not unset before invoking `ld-linux-aarch64.so.1`. However, Copilot's `bash` tool is spawned directly from its Rust engine (`runtime.node`) rather than Node's `child_process`, so child shells need a Bionic shell wrapper (`$PREFIX/glibc/libexec/copilot-shell/bash`) to restore `LD_PRELOAD` (enabling `#!/usr/bin/env` and `/bin/sh` shebangs) without leaking it into glibc binaries.
3. **Android Phantom Process Killer & D-Bus keyring leaks:** Without a D-Bus session guard, CLI tools (`gh`, `glab`, keyring probes) auto-spawn orphaned `dbus-daemon --fork` processes on every invocation, hitting Android's 32-child phantom process limit and terminating the Copilot session mid-turn. The launcher and preload hook also set `COPILOT_DISABLE_KEYTAR=1` by default so Copilot CLI skips the unavailable Linux Secret Service keychain during startup and `/logout`.
4. **Termux paths & DNS:** Android lacks a writable `/tmp`, `/etc/resolv.conf`, and standard `/etc/ssl` paths; Copilot requires `TMPDIR=$PREFIX/tmp`, `resolv-conf` (`$PREFIX/etc/resolv.conf`), and `$PREFIX/etc/tls/cert.pem` + `$PREFIX/etc/tls/certs`.
5. **Termux touch scrolling (`DECSET 1003` vs `1002`):** Copilot CLI enables mouse tracking with `MOUSE_ANY` (`\x1b[?1003h\x1b[?1006h`) without `DECSET 1002` (`\x1b[?1002h`). Termux's `TerminalEmulator` ignores mode `1003` and only activates mouse-wheel scroll events (`64`/`65`) when mode `1000` or `1002` is enabled; otherwise, vertical finger swipes in alternate-screen mode emit `Up`/`Down` arrow keys and cycle prompt history instead of scrolling the conversation. The preload hook injects `\x1b[?1002h` alongside `\x1b[?1003h` so touch scrolling works natively (set `COPILOT_TERMUX_MOUSE_SCROLL=0` if you prefer native Termux long-press selection and tap-to-keyboard).
6. **Clipboard & multiline paste on Termux:** The preload hook normalizes `copyToPrimary` OSC 52 sequences (`p!;...;` -> `c;...`) for Termux's Base64 decoder, auto-brackets unbracketed multiline IME pastes while `DECSET 2004` is active (only when text follows `\r`/`\n`, keeping `\r\n` and fast Enter sequences untouched), and bridges `cli-native.node` clipboard calls to `termux-clipboard-set`/`termux-clipboard-get` (with a 1s timeout + cooldown when Termux:API is unavailable).
   - **Known limitation (alternate-screen selection):** Because Copilot CLI always runs in alternate-screen mode (`\x1b[?1049h`), Termux's alternate buffer has zero scrollback lines, so native long-press selection is limited to the currently visible viewport and cancels if the screen scrolls. Use `/copy` for the full last response, enable `copyOnCodeBlockClick` under `/settings` -> Input to tap-copy code blocks, use `/share file` to export the full session to Markdown, or hide the soft keyboard first to fit more visible lines.
7. **Authorization prompt approval on mobile viewports:** Since Copilot CLI 1.0.123, long permission prompts enforce `requireViewBeforeApprove`, silently disabling approval choices until `PgUp`/`PgDn` scrolls to the end. Because Termux's soft keyboard shrinks viewport height and lacks `PgUp`/`PgDn`, the preload hook uses `node:module` `registerHooks` to default `requireViewBeforeApprove` to `false` when loading `cli-main.js` so Enter always authorizes.
8. **Clickable links on Termux:** The preload hook routes `http://`/`https://` `xdg-open` calls to `termux-open-url` (`am start`) instead of `termux-open` (`am broadcast` to `TermuxOpenReceiver`, which Android 14/15 can block), while leaving `file://` links on `termux-open` (which requires `allow-external-apps = true` in `~/.termux/termux.properties`). Copilot's `screenReader` setting must also be `false` because screen-reader mode strips OSC 8 hyperlinks and disables tap-to-open.

This script runs `@github/copilot-linux-arm64/copilot` directly via Termux's native glibc dynamic linker (`$PREFIX/glibc/lib/ld-linux-aarch64.so.1`) without `proot` and without `patchelf`.

## Requirements

- **Termux** on an **aarch64/arm64** Android device
- Internet connection

## Installation

### One-line install (Recommended)

```bash
curl -fsSL https://raw.githubusercontent.com/cafeteru/copilot-termux/main/setup.sh | bash
```

### Or clone and run locally

```bash
git clone https://github.com/cafeteru/copilot-termux.git
cd copilot-termux
bash setup.sh
```

The installer automatically runs the full 16-check `self-test` verification suite before finishing.

### Verify an existing install

You can also run the verification suite at any time without modifying the installation:

```bash
bash setup.sh self-test
```

What `self-test` checks:
- `ld-linux-aarch64.so.1`, `cert.pem`, `etc/tls/certs`, `etc/resolv.conf`, and writable `$PREFIX/tmp`
- Copilot SEA binary, Node preload hook (`copilot-termux-preload.cjs`), Bionic shell wrapper (`copilot-shell/bash`), `$PREFIX/bin/copilot` launcher (with background update check), and `copilot-termux-update` tool
- Shell wrapper restoration of `LD_PRELOAD`, `TMPDIR`, and `DBUS_SESSION_BUS_ADDRESS` when spawned from an clean-env parent (simulating `runtime.node`)
- Shebang execution (`#!/usr/bin/env sh`) through the shell wrapper
- Node preload hook `/bin/sh` path rewriting and environment setup
- `copilot --help` and `copilot --version` execution

### Run unit and upstream compatibility tests

Run the Node unit tests and upstream CLI contract checks locally:

```bash
node --test tests/*.test.mjs
```

## Usage

```bash
copilot
```

On first launch, use `/login` to authenticate with your GitHub account.

When starting in an interactive terminal, the launcher automatically checks if an update is available (for upstream Copilot CLI or `copilot-termux`) and prompts whether to update immediately (`¿Deseas actualizar ahora? [s/N]`). If accepted, it runs `copilot-termux-update` and restarts into the updated version.

## Updating

To update Copilot CLI and all `copilot-termux` components in one command:

```bash
copilot-termux-update
```

Or via `setup.sh`:

```bash
bash setup.sh update
```

To check for upstream Copilot runtime updates only:

```bash
copilot update
```

See [CHANGELOG.md](CHANGELOG.md) for release history and technical details.

## License

MIT
