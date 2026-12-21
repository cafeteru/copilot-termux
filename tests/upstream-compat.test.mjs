import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SETUP_SH_PATH = path.join(REPO_ROOT, 'setup.sh');

function resolvePkgDir() {
  if (process.env.COPILOT_PKG_DIR) {
    return process.env.COPILOT_PKG_DIR;
  }
  const cacheRoot = path.join(
    process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'),
    'copilot',
    'pkg'
  );
  if (!fs.existsSync(cacheRoot)) return null;

  const candidates = [];
  for (const plat of fs.readdirSync(cacheRoot)) {
    if (!plat.startsWith('linux-')) continue;
    const platDir = path.join(cacheRoot, plat);
    if (!fs.statSync(platDir).isDirectory()) continue;
    for (const ver of fs.readdirSync(platDir)) {
      const dir = path.join(platDir, ver);
      if (fs.existsSync(path.join(dir, 'cli-main.js'))) {
        candidates.push({ ver, dir });
      }
    }
  }
  candidates.sort((a, b) => a.ver.localeCompare(b.ver, undefined, { numeric: true }));
  return candidates.at(-1)?.dir ?? null;
}

const PKG_DIR = resolvePkgDir();

function requirePkgDir(t) {
  if (!PKG_DIR) {
    if (process.env.CI === 'true') {
      assert.fail('COPILOT_PKG_DIR is required in CI and no cached Copilot package was found');
    }
    t.skip('No extracted Copilot CLI package found locally; set COPILOT_PKG_DIR to run.');
    return null;
  }
  return PKG_DIR;
}

describe('Upstream @github/copilot compatibility contracts', () => {
  it('index.js keeps the createRequire injection anchor used by setup.sh', (t) => {
    const dir = requirePkgDir(t);
    if (!dir) return;

    const indexSrc = fs.readFileSync(path.join(dir, 'index.js'), 'utf8');
    assert.ok(
      indexSrc.includes('createRequire(import.meta.url);'),
      'index.js no longer contains createRequire(import.meta.url);'
    );
  });

  it('package.json is ESM and app.js dynamically imports ./cli-main.js', (t) => {
    const dir = requirePkgDir(t);
    if (!dir) return;

    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    assert.equal(pkg.type, 'module');

    const appSrc = fs.readFileSync(path.join(dir, 'app.js'), 'utf8');
    assert.match(appSrc, /\bimport\s*\(\s*(["'])\.\/cli-main\.js\1\s*\)/);
  });

  it('cli-main.js keeps expected mouse, bracketed-paste, and OSC 52 sequences', (t) => {
    const dir = requirePkgDir(t);
    if (!dir) return;

    const mainSrc = fs.readFileSync(path.join(dir, 'cli-main.js'), 'utf8');
    for (const marker of ['[?1003h', '[?2004h', '[?2004l', ']52;p!;']) {
      assert.ok(mainSrc.includes(marker), `cli-main.js missing expected sequence: ${marker}`);
    }
  });

  it('cli-main.js matches setup.sh requireViewBeforeApprove registerHooks regex', (t) => {
    const dir = requirePkgDir(t);
    if (!dir) return;

    const setupSrc = fs.readFileSync(SETUP_SH_PATH, 'utf8');
    assert.ok(
      setupSrc.includes('/(requireViewBeforeApprove(?::[A-Za-z0-9_$]+)?=)(?:!0|true)\\b/g'),
      'setup.sh registerHooks regex changed; update upstream-compat test to match'
    );

    const mainSrc = fs.readFileSync(path.join(dir, 'cli-main.js'), 'utf8');
    const re = /(requireViewBeforeApprove(?::[A-Za-z0-9_$]+)?=)(?:!0|true)\b/g;
    const matches = mainSrc.match(re) ?? [];
    assert.ok(
      matches.length >= 1,
      'cli-main.js has 0 requireViewBeforeApprove=!0/true matches; check if upstream renamed it'
    );

    const patched = mainSrc.replace(re, '$1!1');
    const remaining = patched.match(re) ?? [];
    assert.equal(remaining.length, 0);
  });

  it('prebuilds/linux-*/cli-native.node exists and exports clipboardSetText/GetText', (t) => {
    const dir = requirePkgDir(t);
    if (!dir) return;

    const prebuildsDir = path.join(dir, 'prebuilds');
    const linuxSubdirs = fs.readdirSync(prebuildsDir).filter((d) => d.startsWith('linux-'));
    const nativePath = linuxSubdirs
      .map((d) => path.join(prebuildsDir, d, 'cli-native.node'))
      .find((p) => fs.existsSync(p));
    assert.ok(nativePath, 'cli-native.node not found under prebuilds/linux-*');

    if (process.platform === 'android') {
      t.skip('Bionic Node on Termux/Android cannot dlopen glibc cli-native.node directly');
      return;
    }

    const mod = { exports: {} };
    process.dlopen(mod, nativePath);
    assert.equal(typeof mod.exports.clipboardSetText, 'function');
    assert.equal(typeof mod.exports.clipboardGetText, 'function');
  });

  it('cli-main.js still uses xdg-open for Linux link opening', (t) => {
    const dir = requirePkgDir(t);
    if (!dir) return;

    const mainSrc = fs.readFileSync(path.join(dir, 'cli-main.js'), 'utf8');
    assert.ok(
      mainSrc.includes('case"linux":return{command:"xdg-open"') || mainSrc.includes('"xdg-open"'),
      'cli-main.js no longer references xdg-open for Linux link opening'
    );
  });

  it('prebuilds/linux-*/runtime.node keeps COPILOT_DISABLE_KEYTAR env var', (t) => {
    const dir = requirePkgDir(t);
    if (!dir) return;

    const prebuildsDir = path.join(dir, 'prebuilds');
    const linuxSubdirs = fs.readdirSync(prebuildsDir).filter((d) => d.startsWith('linux-'));
    const runtimePath = linuxSubdirs
      .map((d) => path.join(prebuildsDir, d, 'runtime.node'))
      .find((p) => fs.existsSync(p));
    assert.ok(runtimePath, 'runtime.node not found under prebuilds/linux-*');

    assert.ok(
      fs.readFileSync(runtimePath).includes(Buffer.from('COPILOT_DISABLE_KEYTAR')),
      'runtime.node no longer contains COPILOT_DISABLE_KEYTAR; /logout keychain bypass may break on Termux'
    );
  });
});
