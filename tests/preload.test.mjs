import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SETUP_SH_PATH = path.join(REPO_ROOT, 'setup.sh');

function extractPreloadSource() {
  const sh = fs.readFileSync(SETUP_SH_PATH, 'utf8');
  const match = sh.match(/cat > "\$PRELOAD_CJS" << 'EOF'\n([\s\S]*?)\nEOF\n/);
  assert.ok(match, 'Could not extract PRELOAD_CJS heredoc from setup.sh');
  return match[1];
}

function findRealSh() {
  const candidates = [
    '/bin/sh',
    path.join(process.env.PREFIX || '/data/data/com.termux/files/usr', 'bin', 'sh'),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

describe('copilot-termux-preload.cjs unit tests', () => {
  let tmpRoot;
  let preloadPath;

  before(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-preload-test-'));
    preloadPath = path.join(tmpRoot, 'copilot-termux-preload.cjs');
    fs.writeFileSync(preloadPath, extractPreloadSource(), 'utf8');
  });

  after(() => {
    if (tmpRoot) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  function makeFakePrefix(opts = {}) {
    const prefixDir = fs.mkdtempSync(path.join(tmpRoot, 'prefix-'));
    fs.mkdirSync(path.join(prefixDir, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(prefixDir, 'tmp'), { recursive: true });
    fs.mkdirSync(path.join(prefixDir, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(prefixDir, 'glibc', 'lib'), { recursive: true });
    fs.mkdirSync(path.join(prefixDir, 'glibc', 'libexec', 'copilot-shell'), { recursive: true });

    if (opts.createShellWrapper) {
      const wrapper = path.join(prefixDir, 'glibc', 'libexec', 'copilot-shell', 'bash');
      fs.writeFileSync(wrapper, '#!/bin/sh\n', { mode: 0o755 });
    }
    if (opts.mockTermuxExec) {
      fs.writeFileSync(path.join(prefixDir, 'lib', 'libtermux-exec-ld-preload.so'), '');
    }
    if (opts.realSh) {
      const shBin = findRealSh();
      assert.ok(shBin, 'Expected a POSIX sh binary on host');
      fs.symlinkSync(shBin, path.join(prefixDir, 'bin', 'sh'));
    }
    return prefixDir;
  }

  function runIsolated(scriptBody, opts = {}) {
    const prefixDir = opts.prefixDir ?? makeFakePrefix(opts);
    const childEnv = {
      ...process.env,
      PREFIX: prefixDir,
      PRELOAD_CJS: preloadPath,
      ...opts.env,
    };
    for (const [k, v] of Object.entries(childEnv)) {
      if (v === undefined) delete childEnv[k];
    }
    const res = cp.spawnSync(process.execPath, ['-e', scriptBody], {
      env: childEnv,
      encoding: 'utf8',
    });
    assert.strictEqual(
      res.status,
      0,
      `Child exited with ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`
    );
    return { prefixDir, stdout: res.stdout, stderr: res.stderr };
  }

  it('sets process.execPath, argv[0], TMPDIR, DBUS guard, and shell defaults', () => {
    const prefixWithWrapper = makeFakePrefix({ createShellWrapper: true });
    runIsolated(
      `
      const assert = require('node:assert/strict');
      process.argv[0] = process.env.PREFIX + '/glibc/lib/ld-linux-aarch64.so.1';
      require(process.env.PRELOAD_CJS);
      const p = process.env.PREFIX;
      assert.equal(process.execPath, p + '/bin/copilot');
      assert.equal(process.argv[0], p + '/bin/copilot');
      assert.equal(process.env.TMPDIR, p + '/tmp');
      assert.equal(process.env.DBUS_SESSION_BUS_ADDRESS, 'disabled:');
      assert.equal(process.env.COPILOT_DISABLE_KEYTAR, '1');
      assert.equal(process.env.SHELL, p + '/glibc/libexec/copilot-shell/bash');
      assert.equal(process.env.COPILOT_BASH_PATH, p + '/glibc/libexec/copilot-shell/bash');
      `,
      {
        prefixDir: prefixWithWrapper,
        env: { TMPDIR: '/tmp', DBUS_SESSION_BUS_ADDRESS: undefined, COPILOT_DISABLE_KEYTAR: undefined },
      }
    );

    // Preserve explicit COPILOT_DISABLE_KEYTAR override
    runIsolated(
      `
      const assert = require('node:assert/strict');
      require(process.env.PRELOAD_CJS);
      assert.equal(process.env.COPILOT_DISABLE_KEYTAR, '0');
      `,
      {
        prefixDir: prefixWithWrapper,
        env: { COPILOT_DISABLE_KEYTAR: '0' },
      }
    );

    // Fallback to $PREFIX/bin/bash when SHELL_WRAPPER does not exist
    runIsolated(
      `
      const assert = require('node:assert/strict');
      require(process.env.PRELOAD_CJS);
      const p = process.env.PREFIX;
      assert.equal(process.env.SHELL, p + '/bin/bash');
      assert.equal(process.env.COPILOT_BASH_PATH, p + '/bin/bash');
      `,
      { createShellWrapper: false }
    );
  });

  it('rewrites /bin/sh in spawnSync and wraps glibc ELFs vs Bionic children in spawn', () => {
    runIsolated(
      `
      const assert = require('node:assert/strict');
      const cp = require('node:child_process');
      require(process.env.PRELOAD_CJS);
      const out = cp.spawnSync('/bin/sh', ['-c', 'echo preload-ok'], { encoding: 'utf8' });
      assert.equal(out.status, 0);
      assert.equal(out.stdout.trim(), 'preload-ok');
      `,
      { realSh: true }
    );

    runIsolated(
      `
      const assert = require('node:assert/strict');
      const cp = require('node:child_process');
      const recorded = [];
      cp.ChildProcess.prototype.spawn = function (options) {
        recorded.push(structuredClone(options));
        return 0;
      };
      require(process.env.PRELOAD_CJS);
      const p = process.env.PREFIX;
      const fakeChild = Object.create(cp.ChildProcess.prototype);

      cp.ChildProcess.prototype.spawn.call(fakeChild, {
        file: '/opt/copilot/copilot-runtime',
        args: ['/opt/copilot/copilot-runtime', '--stdio'],
        envPairs: ['FOO=1', 'LD_PRELOAD=/bad.so', 'LD_LIBRARY_PATH=/bad/lib'],
      });
      assert.equal(recorded[0].file, p + '/glibc/lib/ld-linux-aarch64.so.1');
      assert.deepEqual(recorded[0].args, [
        p + '/glibc/lib/ld-linux-aarch64.so.1',
        '--library-path',
        p + '/glibc/lib',
        '/opt/copilot/copilot-runtime',
        '--stdio',
      ]);
      assert.deepEqual(recorded[0].envPairs, ['FOO=1']);

      cp.ChildProcess.prototype.spawn.call(fakeChild, {
        file: '/bin/bash',
        args: ['/bin/bash', '-lc', 'true'],
        envPairs: ['FOO=1'],
      });
      assert.equal(recorded[1].file, p + '/glibc/libexec/copilot-shell/bash');
      assert.equal(recorded[1].args[0], p + '/glibc/libexec/copilot-shell/bash');
      assert.ok(recorded[1].envPairs.includes('LD_PRELOAD=' + p + '/lib/libtermux-exec-ld-preload.so'));
      `,
      { createShellWrapper: true, mockTermuxExec: true }
    );
  });

  it('routes http(s) xdg-open calls to termux-open-url when available and leaves others untouched', () => {
    const withOpener = makeFakePrefix();
    fs.writeFileSync(path.join(withOpener, 'bin', 'termux-open-url'), '#!/bin/sh\n', { mode: 0o755 });
    fs.writeFileSync(path.join(withOpener, 'bin', 'xdg-open'), '#!/bin/sh\n', { mode: 0o755 });

    runIsolated(
      `
      const assert = require('node:assert/strict');
      const cp = require('node:child_process');
      const recorded = [];
      cp.ChildProcess.prototype.spawn = function (options) {
        recorded.push(structuredClone(options));
        return 0;
      };
      require(process.env.PRELOAD_CJS);
      const p = process.env.PREFIX;
      const openUrl = p + '/bin/termux-open-url';
      const xdgOpen = p + '/bin/xdg-open';
      const fakeChild = Object.create(cp.ChildProcess.prototype);

      cp.ChildProcess.prototype.spawn.call(fakeChild, {
        file: 'xdg-open',
        args: ['xdg-open', 'https://github.com'],
        envPairs: [],
      });
      cp.ChildProcess.prototype.spawn.call(fakeChild, {
        file: xdgOpen,
        args: [xdgOpen, 'http://localhost:3000'],
        envPairs: [],
      });
      cp.ChildProcess.prototype.spawn.call(fakeChild, {
        file: '/usr/bin/xdg-open',
        args: ['/usr/bin/xdg-open', 'HTTPS://example.com/path'],
        envPairs: [],
      });
      cp.ChildProcess.prototype.spawn.call(fakeChild, {
        file: 'xdg-open',
        args: ['xdg-open', 'file:///tmp/a.md'],
        envPairs: [],
      });
      cp.ChildProcess.prototype.spawn.call(fakeChild, {
        file: 'xdg-open',
        args: ['xdg-open', '--help'],
        envPairs: [],
      });

      assert.equal(recorded[0].file, openUrl);
      assert.deepEqual(recorded[0].args, [openUrl, 'https://github.com']);
      assert.equal(recorded[1].file, openUrl);
      assert.deepEqual(recorded[1].args, [openUrl, 'http://localhost:3000']);
      assert.equal(recorded[2].file, openUrl);
      assert.deepEqual(recorded[2].args, [openUrl, 'HTTPS://example.com/path']);
      assert.equal(recorded[3].file, 'xdg-open');
      assert.deepEqual(recorded[3].args, ['xdg-open', 'file:///tmp/a.md']);
      assert.equal(recorded[4].file, 'xdg-open');
      assert.deepEqual(recorded[4].args, ['xdg-open', '--help']);
      `,
      { prefixDir: withOpener }
    );

    // Without termux-open-url in $PREFIX/bin, keep xdg-open
    runIsolated(
      `
      const assert = require('node:assert/strict');
      const cp = require('node:child_process');
      const recorded = [];
      cp.ChildProcess.prototype.spawn = function (options) {
        recorded.push(structuredClone(options));
        return 0;
      };
      require(process.env.PRELOAD_CJS);
      const fakeChild = Object.create(cp.ChildProcess.prototype);
      cp.ChildProcess.prototype.spawn.call(fakeChild, {
        file: 'xdg-open',
        args: ['xdg-open', 'https://github.com'],
        envPairs: [],
      });
      assert.equal(recorded[0].file, 'xdg-open');
      assert.deepEqual(recorded[0].args, ['xdg-open', 'https://github.com']);
      `,
      { prefixDir: makeFakePrefix() }
    );
  });

  it('injects DECSET 1002 and normalizes OSC 52 on stdout without duplicating', () => {
    runIsolated(
      `
      const assert = require('node:assert/strict');
      let captured = '';
      process.stdout.write = (chunk) => {
        if (typeof chunk === 'string') captured += chunk;
        return true;
      };
      require(process.env.PRELOAD_CJS);

      process.stdout.write('\\x1b[?1003h\\x1b[?1006h');
      assert.equal(captured, '\\x1b[?1002h\\x1b[?1003h\\x1b[?1006h');

      captured = '';
      process.stdout.write('\\x1b[?1002h\\x1b[?1003h');
      assert.equal(captured, '\\x1b[?1002h\\x1b[?1003h');

      captured = '';
      process.stdout.write('\\x1b]52;p!;aGVsbG8=;\\x07');
      assert.equal(captured, '\\x1b]52;c;aGVsbG8=\\x07');

      captured = '';
      process.stdout.write('\\x1b]52;p!;d29ybGQ=;\\x1b\\\\');
      assert.equal(captured, '\\x1b]52;c;d29ybGQ=\\x1b\\\\');
      `,
      { env: { COPILOT_TERMUX_MOUSE_SCROLL: undefined } }
    );

    runIsolated(
      `
      const assert = require('node:assert/strict');
      let captured = '';
      process.stdout.write = (chunk) => {
        if (typeof chunk === 'string') captured += chunk;
        return true;
      };
      require(process.env.PRELOAD_CJS);
      process.stdout.write('\\x1b[?1003h\\x1b[?1006h');
      assert.equal(captured, '\\x1b[?1003h\\x1b[?1006h');
      `,
      { env: { COPILOT_TERMUX_MOUSE_SCROLL: '0' } }
    );
  });

  it('auto-brackets unbracketed multiline pastes without breaking Enter or short submit sequences', () => {
    runIsolated(`
      const assert = require('node:assert/strict');
      process.stdout.write = () => true;
      require(process.env.PRELOAD_CJS);

      const seen = [];
      const onData = (d) => seen.push(Buffer.isBuffer(d) ? d.toString('utf8') : String(d));
      process.stdin.on('data', onData);

      // Inactive DECSET 2004: do not wrap
      process.stdin.emit('data', Buffer.from('line1\\rline2'));

      // Activate DECSET 2004
      process.stdout.write('\\x1b[?2004h');
      process.stdin.emit('data', Buffer.from('line1\\rline2'));
      process.stdin.emit('data', Buffer.from('line1\\nline2'));
      process.stdin.emit('data', Buffer.from('line1\\r\\nline2'));
      process.stdin.emit('data', Buffer.from('\\rline2'));

      // Single/double Enter, CRLF, menu choice + Enter, mouse SGR: must stay unwrapped
      process.stdin.emit('data', Buffer.from('\\r'));
      process.stdin.emit('data', Buffer.from('\\n'));
      process.stdin.emit('data', Buffer.from('\\r\\n'));
      process.stdin.emit('data', Buffer.from('\\r\\r'));
      process.stdin.emit('data', Buffer.from('1\\r'));
      process.stdin.emit('data', Buffer.from('ok\\r'));
      process.stdin.emit('data', Buffer.from('\\x1b[<64;1;1M'));

      // Already-bracketed paste (even with split opening marker) must not double-wrap
      process.stdin.emit('data', Buffer.from('\\x1b[20'));
      process.stdin.emit('data', Buffer.from('0~'));
      process.stdin.emit('data', Buffer.from('a\\rb'));
      process.stdin.emit('data', Buffer.from('\\x1b[201~'));

      // Deactivate DECSET 2004
      process.stdout.write('\\x1b[?2004l');
      process.stdin.emit('data', Buffer.from('after\\rdisable'));

      process.stdin.removeListener('data', onData);
      process.stdin.pause();

      assert.deepEqual(seen, [
        'line1\\rline2',
        '\\x1b[200~line1\\rline2\\x1b[201~',
        '\\x1b[200~line1\\nline2\\x1b[201~',
        '\\x1b[200~line1\\r\\nline2\\x1b[201~',
        '\\x1b[200~\\rline2\\x1b[201~',
        '\\r',
        '\\n',
        '\\r\\n',
        '\\r\\r',
        '1\\r',
        'ok\\r',
        '\\x1b[<64;1;1M',
        '\\x1b[20',
        '0~',
        'a\\rb',
        '\\x1b[201~',
        'after\\rdisable',
      ]);
    `);
  });

  it('bridges cli-native.node clipboard calls to termux-clipboard helpers with fallback on error', () => {
    const okPrefix = makeFakePrefix();
    const outFile = path.join(okPrefix, 'clip.txt');
    const setBin = path.join(okPrefix, 'bin', 'termux-clipboard-set');
    const getBin = path.join(okPrefix, 'bin', 'termux-clipboard-get');
    fs.writeFileSync(
      setBin,
      `#!${process.execPath}\nconst fs = require('node:fs');\nfs.writeFileSync(${JSON.stringify(outFile)}, fs.readFileSync(0, 'utf8'));\n`,
      { mode: 0o755 }
    );
    fs.writeFileSync(
      getBin,
      `#!${process.execPath}\nprocess.stdout.write('from-termux-clip');\n`,
      { mode: 0o755 }
    );

    runIsolated(
      `
      (async () => {
        const assert = require('node:assert/strict');
        const fs = require('node:fs');
        let origSetCalled = false;
        let origGetCalled = false;
        process.dlopen = (mod) => {
          mod.exports = {
            clipboardSetText: async () => { origSetCalled = true; },
            clipboardGetText: async () => { origGetCalled = true; return 'fallback'; },
          };
        };
        require(process.env.PRELOAD_CJS);
        const mod = { exports: {} };
        process.dlopen(mod, '/tmp/prebuilds/linux-arm64/cli-native.node');
        await mod.exports.clipboardSetText('hello-clip');
        const got = await mod.exports.clipboardGetText();
        assert.equal(fs.readFileSync(${JSON.stringify(outFile)}, 'utf8'), 'hello-clip');
        assert.equal(got, 'from-termux-clip');
        assert.equal(origSetCalled, false);
        assert.equal(origGetCalled, false);
      })().catch((err) => { console.error(err); process.exit(1); });
      `,
      { prefixDir: okPrefix }
    );

    const failPrefix = makeFakePrefix();
    fs.writeFileSync(
      path.join(failPrefix, 'bin', 'termux-clipboard-set'),
      `#!${process.execPath}\nprocess.exit(1);\n`,
      { mode: 0o755 }
    );
    fs.writeFileSync(
      path.join(failPrefix, 'bin', 'termux-clipboard-get'),
      `#!${process.execPath}\nprocess.exit(1);\n`,
      { mode: 0o755 }
    );

    runIsolated(
      `
      (async () => {
        const assert = require('node:assert/strict');
        let origSetArg = null;
        let origGetCalled = false;
        process.dlopen = (mod) => {
          mod.exports = {
            clipboardSetText: async (t) => { origSetArg = t; },
            clipboardGetText: async () => { origGetCalled = true; return 'fallback-clip'; },
          };
        };
        require(process.env.PRELOAD_CJS);
        const mod = { exports: {} };
        process.dlopen(mod, '/tmp/prebuilds/linux-arm64/cli-native.node');
        await mod.exports.clipboardSetText('abc');
        const got = await mod.exports.clipboardGetText();
        assert.equal(origSetArg, 'abc');
        assert.equal(origGetCalled, true);
        assert.equal(got, 'fallback-clip');
      })().catch((err) => { console.error(err); process.exit(1); });
      `,
      { prefixDir: failPrefix }
    );
  });

  it('patches requireViewBeforeApprove defaults to !1 when importing cli-main.js via registerHooks', () => {
    const pkgDir = fs.mkdtempSync(path.join(tmpRoot, 'esm-pkg-'));
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ type: 'module' }));
    fs.writeFileSync(
      path.join(pkgDir, 'cli-main.js'),
      [
        'export const a = ({requireViewBeforeApprove:s=!0} = {}) => s;',
        'export const b = ({requireViewBeforeApprove=!0} = {}) => requireViewBeforeApprove;',
        'export const c = ({requireViewBeforeApprove:x=true} = {}) => x;',
        'export const d = () => ({requireViewBeforeApprove:!1}.requireViewBeforeApprove);',
      ].join('\n')
    );

    runIsolated(`
      (async () => {
        const assert = require('node:assert/strict');
        const { pathToFileURL } = require('node:url');
        require(process.env.PRELOAD_CJS);
        const mod = await import(pathToFileURL(${JSON.stringify(path.join(pkgDir, 'cli-main.js'))}).href);
        assert.equal(mod.a(), false);
        assert.equal(mod.b(), false);
        assert.equal(mod.c(), false);
        assert.equal(mod.d(), false);
      })().catch((err) => { console.error(err); process.exit(1); });
    `);
  });

  it('has valid setup.sh syntax and working launcher semver comparison ver_gt', () => {
    const syntax = cp.spawnSync('bash', ['-n', SETUP_SH_PATH], { encoding: 'utf8' });
    assert.equal(syntax.status, 0, syntax.stderr);

    const sh = fs.readFileSync(SETUP_SH_PATH, 'utf8');
    const verGtMatch = sh.match(/ver_gt\(\) \{\n([\s\S]*?)\n\s*\}/);
    assert.ok(verGtMatch, 'Could not find ver_gt() in setup.sh');
    const verGtFn = `ver_gt() {\n${verGtMatch[1].replace(/\\\$/g, '$')}\n}`;

    const checks = [
      ['2.4.2', '2.4.1', 0],
      ['2.4.10', '2.4.2', 0],
      ['2.4.1', '2.4.2', 1],
      ['2.4.2', '2.4.2', 1],
    ];
    for (const [a, b, expected] of checks) {
      const res = cp.spawnSync('bash', ['-c', `${verGtFn}\nver_gt "$1" "$2"`, '_', a, b], {
        encoding: 'utf8',
      });
      assert.equal(res.status, expected, `ver_gt(${a}, ${b}) returned ${res.status}`);
    }
  });
});
