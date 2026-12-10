#!/usr/bin/env node
// Download the prebuilt engine for this checkout: the wasm pkg the sim server
// falls back to, and on Windows x64 the native addon. CI publishes both to a
// GitHub release tagged engine-<key>, where the key names the exact engine
// sources and build recipe (see engineKey), so a download always matches the
// checkout's code.
//
// A file this script did not install is never touched: the stamp records the
// hash of every file it wrote, and a file that no longer matches is a local
// build (cargo, wasm-pack, a gpu or PGO addon). A download of an older key is
// replaced when the key moves.
//
// Usage: node tools/fetch-engine.mjs [--print-key] [--force] [--quiet]
// Exits 0 unless --print-key cannot compute a key: the launcher starts the
// server either way, and the server reports a missing engine itself.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DEFAULT_REPO = 'John-UNOwen/Yet-Another-Umalator-Fork';
const MANIFEST = 'engine.json';
const NATIVE_ASSET = 'globalsim_native-win32-x64.node';
const WASM_ASSETS = ['globalsim_wasm.js', 'globalsim_wasm_bg.wasm'];
// What feeds the binaries: the two binding crates, the engine pin, and the
// recipe CI builds them with.
const KEY_TREES = ['globalsim-native', 'globalsim-wasm'];
const KEY_BLOBS = ['tools/build-native.mjs', '.github/workflows/engine-release.yml'];
const MANIFEST_TIMEOUT_MS = 20_000;
const ASSET_TIMEOUT_MS = 180_000;

const args = new Set(process.argv.slice(2));
const quiet = args.has('--quiet');
const log = (...a) => { if (!quiet) console.log('[engine]', ...a); };

function git(...gitArgs) {
  const r = spawnSync('git', ['-c', `safe.directory=${ROOT.replace(/\\/g, '/')}`, '-C', ROOT, ...gitArgs], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** The engine's identity: the committed trees of both binding crates, the
 *  pinned engine submodule, and the build recipe. Any change to what the
 *  binaries are built from, or how, moves it. */
export function engineKey() {
  const hashes = git('rev-parse', ...[...KEY_TREES, ...KEY_BLOBS].map((p) => `HEAD:${p}`));
  const pin = git('ls-tree', 'HEAD', 'vendor/GlobalSim');
  if (!hashes || !pin) return null;
  return createHash('sha256').update(`${hashes}\n${pin}\n`).digest('hex').slice(0, 16);
}

if (args.has('--print-key')) {
  const key = engineKey();
  if (!key) { console.error('fetch-engine: no git checkout, cannot compute the engine key'); process.exit(1); }
  console.log(key);
  process.exit(0);
}

const pkgDir = path.join(ROOT, 'globalsim-wasm', 'pkg');
const targets = {
  wasm: {
    dir: pkgDir,
    files: WASM_ASSETS.map((name) => ({ asset: name, out: path.join(pkgDir, name) })),
    stamp: path.join(pkgDir, '.engine-key'),
  },
  native: process.platform === 'win32' && process.arch === 'x64' ? {
    dir: path.join(ROOT, 'globalsim-native'),
    files: [{ asset: NATIVE_ASSET, out: path.join(ROOT, 'globalsim-native', 'globalsim_native.node') }],
    stamp: path.join(ROOT, 'globalsim-native', '.engine-key'),
  } : null,
};

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const fileHash = (file) => { try { return sha256(fs.readFileSync(file)); } catch { return null; } };

/** {key, files: {asset: sha256}} as install() wrote it, or null. */
function readStamp(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return s && typeof s.key === 'string' && s.files && typeof s.files === 'object' ? s : null;
  } catch { return null; }
}

/** 'install' when the files are missing or are an older download, 'keep' when
 *  they are this key's download, 'local' when anything else wrote them. */
function decide(target, key) {
  if (!target.files.every((f) => fs.existsSync(f.out))) return 'install';
  if (args.has('--force')) return 'install';
  const stamp = readStamp(target.stamp);
  if (!stamp) return 'local';
  const ours = target.files.every((f) => stamp.files[f.asset] && stamp.files[f.asset] === fileHash(f.out));
  if (!ours) return 'local';
  return stamp.key === key ? 'keep' : 'install';
}

function repos() {
  const list = [];
  if (process.env.SIM_ENGINE_REPO) list.push(process.env.SIM_ENGINE_REPO);
  const origin = git('remote', 'get-url', 'origin');
  const m = origin && /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(origin);
  if (m) list.push(m[1]);
  list.push(DEFAULT_REPO);
  return [...new Set(list)];
}

async function download(url, timeoutMs, label) {
  const res = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'umalator-sim-server' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) { const e = new Error(`HTTP ${res.status} for ${url}`); e.status = res.status; throw e; }
  const total = Number(res.headers.get('content-length')) || 0;
  if (!label || !res.body || total < 1048576) return Buffer.from(await res.arrayBuffer());
  const chunks = [];
  let got = 0;
  let shown = -1;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    got += chunk.length;
    const pct = total ? Math.floor((got / total) * 10) * 10 : -1;
    if (pct !== shown && pct >= 0) { shown = pct; if (!quiet) process.stdout.write(`\r[engine] ${label}: ${pct}% of ${(total / 1048576).toFixed(1)} MB`); }
  }
  if (!quiet && total) process.stdout.write('\n');
  return Buffer.concat(chunks);
}

const reason = (e) => (e?.name === 'TimeoutError' ? 'timed out' : e?.message || String(e));

/** The release manifest for this key, from the first source that has one. */
async function findRelease(key) {
  const tag = `engine-${key}`;
  let last = null;
  // SIM_ENGINE_URL replaces the GitHub releases root, for a mirror or a test.
  const bases = process.env.SIM_ENGINE_URL
    ? [`${process.env.SIM_ENGINE_URL.replace(/\/+$/, '')}/${tag}`]
    : repos().map((repo) => `https://github.com/${repo}/releases/download/${tag}`);
  for (const base of bases) {
    try {
      const manifest = JSON.parse((await download(`${base}/${MANIFEST}`, MANIFEST_TIMEOUT_MS)).toString('utf8'));
      if (manifest.key !== key) throw new Error(`manifest names key ${manifest.key}, expected ${key}`);
      return { base, manifest };
    } catch (e) { last = e; }
  }
  throw new Error(last ? reason(last) : 'no repository to download from');
}

/** All files of a target land together or not at all: each old file moves to
 *  .bak before its replacement moves in, and a failure puts the .bak files
 *  back, so a locked file never leaves a .js from one build beside a .wasm
 *  from another. */
async function install(target, key, release) {
  const staged = [];
  for (const f of target.files) {
    const want = release.manifest.files?.[f.asset];
    if (!want) throw new Error(`release has no ${f.asset}`);
    const buf = await download(`${release.base}/${f.asset}`, ASSET_TIMEOUT_MS, f.asset);
    if (sha256(buf) !== want.sha256) throw new Error(`${f.asset} failed its checksum`);
    staged.push({ f, buf, sha: want.sha256 });
  }
  fs.mkdirSync(target.dir, { recursive: true });
  for (const s of staged) { s.tmp = `${s.f.out}.download`; fs.writeFileSync(s.tmp, s.buf); }
  const moved = [];
  try {
    for (const s of staged) {
      const bak = `${s.f.out}.bak`;
      const had = fs.existsSync(s.f.out);
      if (had) { fs.rmSync(bak, { force: true }); fs.renameSync(s.f.out, bak); }
      moved.push({ s, bak: had ? bak : null });
      fs.renameSync(s.tmp, s.f.out);
      moved[moved.length - 1].done = true;
    }
  } catch (e) {
    for (const m of moved.reverse()) {
      try { if (m.done) fs.rmSync(m.s.f.out, { force: true }); if (m.bak) fs.renameSync(m.bak, m.s.f.out); } catch { /* left as found */ }
    }
    for (const s of staged) fs.rmSync(s.tmp, { force: true });
    throw e;
  }
  for (const m of moved) if (m.bak) fs.rmSync(m.bak, { force: true });
  fs.writeFileSync(target.stamp, `${JSON.stringify({ key, files: Object.fromEntries(staged.map((s) => [s.f.asset, s.sha])) })}\n`);
}

/** wasm-pack writes a package.json marking its glue as ESM. The release ships
 *  only the glue and the binary, so the server's import() needs one too. */
function ensurePkgModuleType() {
  const file = path.join(pkgDir, 'package.json');
  if (fs.existsSync(path.join(pkgDir, WASM_ASSETS[0])) && !fs.existsSync(file)) {
    fs.writeFileSync(file, `${JSON.stringify({ name: 'globalsim-wasm', type: 'module', private: true }, null, 2)}\n`);
  }
}

/** A local addon built before the fork entry runs every optimizer race the slow
 *  way. Say so, since this script never replaces a local build on its own. */
function warnStaleLocalAddon(file) {
  const probe = spawnSync(process.execPath, ['-e',
    'const m=require(process.argv[1]);process.stdout.write(String(typeof (m.PreparedRace&&m.PreparedRace.prototype.run_fork_compact)))', file],
    { encoding: 'utf8' });
  if (probe.status === 0 && probe.stdout !== 'function') {
    log(`warning: ${path.relative(ROOT, file)} is an old local build. Rebuild it (npm run build:globalsim-native),`);
    log('or delete it and run this again to download the current engine.');
  }
}

/** The key reads the last commit. Uncommitted engine changes (a moved
 *  submodule, edited crates) are not in any release. */
function warnUncommittedEngine() {
  const dirty = git('status', '--porcelain', '--', ...KEY_TREES, 'vendor/GlobalSim');
  if (dirty) {
    log('warning: the engine sources differ from the last commit:');
    for (const line of dirty.split('\n').slice(0, 5)) log(`  ${line}`);
    log('A downloaded engine matches the commit, not these changes. Build locally to race them.');
  }
}

async function main() {
  const key = engineKey();
  if (!key) {
    log('This folder is not a git checkout, so the matching engine cannot be looked up.');
    log('Clone the repository with git, or build the engine: npm run build:globalsim-native');
    return;
  }
  warnUncommittedEngine();
  const plan = Object.entries(targets).filter(([, t]) => t).map(([name, t]) => ({ name, t, action: decide(t, key) }));
  for (const p of plan) {
    if (p.action === 'local') log(`${p.name}: using the local build`);
    if (p.action === 'keep') log(`${p.name}: engine ${key} is installed`);
  }
  const native = plan.find((p) => p.name === 'native');
  if (native?.action === 'local') warnStaleLocalAddon(native.t.files[0].out);
  const todo = plan.filter((p) => p.action === 'install');
  if (todo.length) {
    log(`downloading engine ${key} (${todo.map((p) => p.name).join(' + ')})...`);
    let release = null;
    try {
      release = await findRelease(key);
    } catch (e) {
      log(`no prebuilt engine for this version (${e.message}).`);
      log('If you just pulled, the build may still be running: try again in a few minutes.');
      log('Otherwise build it here: npm run build:globalsim-native');
    }
    for (const p of release ? todo : []) {
      try {
        await install(p.t, key, release);
        log(`${p.name}: installed engine ${key}`);
      } catch (e) {
        log(`${p.name}: download failed: ${reason(e)}`);
        if (e.code === 'EBUSY' || e.code === 'EPERM') log('Close any running sim server and try again.');
      }
    }
  }
  ensurePkgModuleType();
}

await main();
