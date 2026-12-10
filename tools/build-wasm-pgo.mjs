#!/usr/bin/env node
// Build globalsim-wasm with PGO: instrumented build, training run in Node,
// llvm-profdata merge, then a profile-use build. The default run retrains.
// --reuse-profile rebuilds from the stored profile and refuses a stale one.
//
// Usage: node tools/build-wasm-pgo.mjs [--out-dir pkg] [--toolchain nightly]
//        [--workload <file>] [--reuse-profile] [--no-verify]

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const WASM = path.join(ROOT, 'globalsim-wasm');
const PGO = path.join(WASM, 'pgo');
const BUILD = path.join(WASM, 'target', 'pgo');
const PROFILE = path.join(PGO, 'profile');
const RAW = path.join(PROFILE, 'raw');
const MERGED = path.join(PROFILE, 'merged.profdata');
const STAMP = path.join(PROFILE, 'stamp.json');
const WORKLOAD = path.join(ROOT, 'globalsim-native', 'pgo', 'workload.train.json');
const SKILLS = path.join(ROOT, 'globalsim', 'skills.json');

const options = {
  outDir: 'pkg',
  // Same pin as ci.yml and pages.yml, so a local build trains and builds with the shipped compiler.
  toolchain: process.env.PGO_TOOLCHAIN ?? 'nightly-2026-12-09',
  workload: WORKLOAD,
  reuseProfile: false,
  verify: true,
};
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index];
  if (arg === '--out-dir') options.outDir = argv[++index];
  else if (arg === '--toolchain') options.toolchain = argv[++index];
  else if (arg === '--workload') options.workload = path.resolve(argv[++index]);
  else if (arg === '--reuse-profile') options.reuseProfile = true;
  else if (arg === '--no-verify') options.verify = false;
  else fail(`unknown option ${arg}`);
}
if (!fs.existsSync(options.workload)) fail(`missing workload ${options.workload}`);
if (!fs.existsSync(SKILLS)) {
  fail(`missing ${SKILLS}. Run: node tools/globalsim-coverage.mjs --out globalsim/skills.json`);
}
const outAbs = path.resolve(WASM, options.outDir);
const outRelative = path.relative(WASM, outAbs);
if (outRelative.startsWith('..') || path.isAbsolute(outRelative)) fail('--out-dir must stay inside globalsim-wasm');

const startedAll = Date.now();
const cargo = cargoPath();
const rustup = rustupPath();
const wasmPack = wasmPackPath();
const wasmPackVersion = output(wasmPack, ['--version']).trim();
const version = output(rustup, ['run', options.toolchain, 'rustc', '-vV']);
const host = /^host: (.+)$/m.exec(version)?.[1];
if (!host) fail('rustc -vV did not report a host target');
const rustcVersion = version.trim();
const installed = output(rustup, ['target', 'list', '--installed', '--toolchain', options.toolchain]);
if (!installed.split(/\r?\n/).includes('wasm32-unknown-unknown')) {
  fail(`wasm32-unknown-unknown is not installed for ${options.toolchain}. ` +
    `Run: rustup target add wasm32-unknown-unknown --toolchain ${options.toolchain}`);
}
const clang = findClang();
const ar = findAr(clang);
const profdata = findProfdata(host);
const env = wasmEnv(clang, ar);

const timings = { minicov: 0, instrumentedBuild: 0, training: 0, merge: 0, optimizedBuild: 0 };
const components = fingerprintComponents();
const fingerprint = sha256(JSON.stringify(components));

console.log(`toolchain: ${options.toolchain} (${firstLine(rustcVersion)})`);
console.log(`wasm-pack: ${wasmPackVersion}`);
console.log(`clang: ${clang}`);
console.log(`llvm-profdata: ${profdata}`);
if (!/nightly/.test(rustcVersion)) fail('PGO instrumentation needs a nightly rustc (-Zno-profiler-runtime)');

if (options.reuseProfile) {
  if (!fs.existsSync(MERGED) || !fs.existsSync(STAMP)) {
    fail('no stored profile to reuse. Run npm run build:globalsim-wasm-pgo to train one.');
  }
  const stamp = JSON.parse(fs.readFileSync(STAMP, 'utf8'));
  const changed = Object.keys(components).filter(
    (key) => JSON.stringify(components[key]) !== JSON.stringify(stamp.components?.[key]));
  if (stamp.fingerprint !== fingerprint || changed.length) {
    fail(`profile is stale (${changed.join(', ') || 'components'}). ` +
      'Run npm run build:globalsim-wasm-pgo to retrain.');
  }
  console.log(`Reusing profile ${path.relative(ROOT, MERGED)} from ${stamp.createdAt}`);
} else {
  fs.rmSync(RAW, { recursive: true, force: true });
  fs.mkdirSync(RAW, { recursive: true });
  fs.mkdirSync(PROFILE, { recursive: true });
  fs.mkdirSync(BUILD, { recursive: true });

  console.log('Building the minicov C runtime for wasm');
  const minicovAt = Date.now();
  const runtime = buildMinicovRuntime();
  const stub = buildStub(clang);
  timings.minicov = (Date.now() - minicovAt) / 1000;

  console.log('Building the instrumented pkg');
  const instrumentedAt = Date.now();
  const instrumentedDir = path.join(BUILD, 'instrumented');
  fs.rmSync(instrumentedDir, { recursive: true, force: true });
  buildWasmPack({
    outDir: path.relative(WASM, instrumentedDir),
    flags: ['-Cprofile-generate=pgo-raw', '-Zno-profiler-runtime', `-Clink-arg=${runtime}`, `-Clink-arg=${stub}`],
    features: ['pgo-instrument'],
    noOpt: true,
    log: path.join(BUILD, 'instrumented.log'),
  });
  patchInstrumentedPkg(instrumentedDir);
  timings.instrumentedBuild = (Date.now() - instrumentedAt) / 1000;

  console.log(`Training on ${path.relative(ROOT, options.workload)}`);
  const trainingAt = Date.now();
  const raw = path.join(RAW, 'train.profraw');
  const training = spawnSync(process.execPath,
    [path.join(PGO, 'train-wasm.mjs'), instrumentedDir, options.workload, '--out', raw],
    { cwd: ROOT, env, stdio: 'inherit' });
  if (training.status !== 0) fail(`training exited with ${training.status}`);
  if (!fs.existsSync(raw) || fs.statSync(raw).size === 0) fail(`training wrote no profile to ${raw}`);
  timings.training = (Date.now() - trainingAt) / 1000;

  console.log('Merging the raw profile');
  const mergeAt = Date.now();
  const merge = spawnSync(profdata, ['merge', '-o', MERGED, RAW], { cwd: ROOT, stdio: 'inherit' });
  if (merge.status !== 0) fail(`llvm-profdata merge exited with ${merge.status}`);
  timings.merge = (Date.now() - mergeAt) / 1000;
}

console.log('Building the optimized pkg with profile-use');
console.log('Engine functions missing from the profile fail this build.');
const optimizedAt = Date.now();
fs.rmSync(outAbs, { recursive: true, force: true });
buildWasmPack({
  outDir: outRelative,
  flags: [`-Cprofile-use=${MERGED}`, '-Cllvm-args=-pgo-warn-missing-function'],
  features: [],
  noOpt: false,
  log: path.join(BUILD, 'optimized.log'),
});
const optimizedLog = fs.readFileSync(path.join(BUILD, 'optimized.log'), 'utf8');
const missingEngine = optimizedLog.split(/\r?\n/)
  .filter((line) => /no profile data available for function/.test(line) && /globalsim\.[0-9a-f]+-cgu/.test(line));
if (missingEngine.length) {
  fail(`profile did not match the engine build: ${missingEngine.length} engine functions missing. ` +
    'The profile is from a different rustc version or source. Retrain.');
}
timings.optimizedBuild = (Date.now() - optimizedAt) / 1000;
if (options.verify) await verifyPkg(outAbs, options.workload);
timings.total = (Date.now() - startedAll) / 1000;

if (options.reuseProfile) {
  const stamp = JSON.parse(fs.readFileSync(STAMP, 'utf8'));
  stamp.engineCommit = gitHead(path.join(ROOT, 'vendor', 'GlobalSim'));
  stamp.lastBuildAt = new Date().toISOString();
  stamp.output = outInfo(outAbs);
  writeJson(STAMP, stamp);
} else {
  const stamp = {
    schema: 1,
    createdAt: new Date().toISOString(),
    fingerprint,
    engineCommit: gitHead(path.join(ROOT, 'vendor', 'GlobalSim')),
    components,
    flags: { toolchain: options.toolchain, wasmPack: wasmPackVersion, clang },
    workload: { path: path.relative(ROOT, options.workload).split(path.sep).join('/'), sha256: sha256File(options.workload), bytes: fs.statSync(options.workload).size },
    skillTable: { path: path.relative(ROOT, SKILLS).split(path.sep).join('/'), sha256: sha256File(SKILLS) },
    profile: { path: path.relative(ROOT, MERGED).split(path.sep).join('/'), sha256: sha256File(MERGED), bytes: fs.statSync(MERGED).size },
    output: outInfo(outAbs),
    timingsSeconds: round(timings),
  };
  writeJson(STAMP, stamp);
  console.log(`profile: ${MERGED} (${stamp.profile.bytes} bytes, sha256 ${stamp.profile.sha256.slice(0, 16)})`);
  console.log(`stamp: ${STAMP}`);
}
console.log(`pkg: ${outAbs}`);
console.log(`wasm sha256: ${sha256File(path.join(outAbs, 'globalsim_wasm_bg.wasm'))}`);
console.log(`timings: ${JSON.stringify(round(timings))}`);

function buildMinicovRuntime() {
  const metadata = JSON.parse(output(cargo, ['metadata', '--manifest-path', path.join(WASM, 'Cargo.toml'), '--format-version', '1', '--features', 'pgo-instrument']));
  const minicov = metadata.packages.find((pkg) => pkg.name === 'minicov');
  if (!minicov) fail('minicov is not in the dependency graph. Add the pgo-instrument dependency first.');
  const targetDir = path.join(PROFILE, 'minicov-target');
  run(cargo, ['build', '--manifest-path', minicov.manifest_path, '--target', 'wasm32-unknown-unknown',
    '--release', '--target-dir', targetDir], { env, cwd: ROOT });
  const archive = findFile(targetDir, 'libllvm_profiler_runtime.a');
  if (!archive) fail(`minicov built no profiler runtime under ${targetDir}`);
  const stable = path.join(PROFILE, 'minicov');
  fs.mkdirSync(stable, { recursive: true });
  const copy = path.join(stable, 'libllvm_profiler_runtime.a');
  fs.copyFileSync(archive, copy);
  return copy;
}

function buildStub(clangPath) {
  const dir = path.join(PROFILE, 'minicov');
  fs.mkdirSync(dir, { recursive: true });
  const source = path.join(dir, 'pgo-stub.c');
  fs.writeFileSync(source, [
    '__attribute__((weak)) void *minicov_alloc_zeroed(unsigned long size, unsigned long align) { (void)size; (void)align; return 0; }',
    '__attribute__((weak)) void minicov_dealloc(void *ptr, unsigned long size, unsigned long align) { (void)ptr; (void)size; (void)align; }',
    '__attribute__((weak)) unsigned char __llvm_profile_runtime;',
    '',
  ].join('\n'));
  const object = path.join(dir, 'pgo-stub.o');
  run(clangPath, ['--target=wasm32-unknown-unknown', '-nostdlibinc', '-c', source, '-o', object], { env, cwd: ROOT });
  return object;
}

function buildWasmPack({ outDir, flags, features, noOpt, log }) {
  const args = ['build', '--target', 'web', '--release', '--out-dir', outDir];
  if (noOpt) args.push('--no-opt');
  if (features.length) args.push('--', '--features', features.join(','));
  const buildEnv = { ...env, CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') };
  delete buildEnv.RUSTFLAGS;
  const result = spawnSync(rustup, ['run', options.toolchain, wasmPack, ...args], {
    cwd: WASM, env: buildEnv, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024,
  });
  fs.writeFileSync(log, (result.stdout ?? '') + (result.stderr ?? ''));
  if (result.status !== 0) {
    console.error(tail(result.stdout ?? '', 3000));
    console.error(tail(result.stderr ?? '', 6000));
    fail(`wasm-pack build exited with ${result.status}. Log: ${log}`);
  }
}

function patchInstrumentedPkg(dir) {
  const wasm = path.join(dir, 'globalsim_wasm_bg.wasm');
  const imports = WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(wasm)));
  const placeholder = imports.filter((entry) => entry.module === '__wbindgen_placeholder__');
  if (!placeholder.length) return;
  const unknown = placeholder.filter((entry) => entry.name !== '__wbindgen_describe');
  if (unknown.length) fail(`unsupported placeholder imports: ${unknown.map((entry) => entry.name).join(', ')}`);
  const file = path.join(dir, 'globalsim_wasm.js');
  const text = fs.readFileSync(file, 'utf8');
  const needle = /(return \{\s*__proto__: null,\s*"\.\/globalsim_wasm_bg\.js": import0,)(\s*\};)/;
  if (!needle.test(text)) fail(`could not find the imports block in ${file}`);
  fs.writeFileSync(file, text.replace(needle,
    '$1\n        "__wbindgen_placeholder__": { __wbindgen_describe: () => {} },$2'));
  console.log('patched the instrumented pkg with a no-op __wbindgen_describe import');
}

async function verifyPkg(dir, workloadPath) {
  const workload = JSON.parse(fs.readFileSync(workloadPath, 'utf8'));
  const item = workload.requests.find((entry) => entry.entries.includes('run_compact'));
  const mod = await import(pathToFileURL(path.join(dir, 'globalsim_wasm.js')).href + `?verify=${Date.now()}`);
  const init = mod.default ?? mod.init;
  await init({ module_or_path: fs.readFileSync(path.join(dir, 'globalsim_wasm_bg.wasm')) });
  mod.set_skill_table(fs.readFileSync(SKILLS, 'utf8'));
  mod.register_geometry(item.courseId,
    fs.readFileSync(path.join(ROOT, 'vendor', 'GlobalSim', 'data', 'course_geometry', `${item.courseId}.json`), 'utf8'));
  const race = new mod.PreparedRace(JSON.stringify(item.request));
  try {
    const text = race.run_compact(item.seeds[0], item.trackSkillId ?? '', item.secondPlayerIndex ?? -1, item.distance);
    const record = JSON.parse(text);
    if (record.error) fail(`the built pkg returned an error: ${record.error}`);
    console.log(`verified: ${item.id} seed ${item.seeds[0]} answers a compact record`);
  } finally {
    race.free();
  }
}

function fingerprintComponents() {
  return {
    engine: hashInputs(['vendor/GlobalSim/Cargo.toml', 'vendor/GlobalSim/Cargo.lock', 'vendor/GlobalSim/src', 'vendor/GlobalSim/data']),
    wrapper: hashInputs(['globalsim-wasm/Cargo.toml', 'globalsim-wasm/Cargo.lock', 'globalsim-wasm/src']),
    rustc: rustcVersion,
    toolchain: options.toolchain,
    wasmPack: wasmPackVersion,
    workload: sha256File(options.workload),
    skillTable: sha256File(SKILLS),
  };
}

function hashInputs(entries) {
  const digest = crypto.createHash('sha256');
  for (const entry of entries) {
    const absolute = path.join(ROOT, entry);
    if (!fs.existsSync(absolute)) continue;
    const files = fs.statSync(absolute).isDirectory() ? walk(absolute) : [absolute];
    for (const file of files) {
      digest.update(path.relative(ROOT, file).split(path.sep).join('/'));
      digest.update('\0');
      digest.update(fs.readFileSync(file));
      digest.update('\0');
    }
  }
  return digest.digest('hex');
}

function walk(root) {
  const files = [];
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    if (fs.statSync(current).isDirectory()) {
      for (const name of fs.readdirSync(current).sort()) stack.push(path.join(current, name));
    } else {
      files.push(current);
    }
  }
  return files.sort();
}

function findFile(root, name) {
  if (!fs.existsSync(root)) return null;
  for (const entry of walk(root)) if (path.basename(entry) === name) return entry;
  return null;
}

function findProfdata(hostTriple) {
  const sysroot = output(rustup, ['run', options.toolchain, 'rustc', '--print', 'sysroot']).trim();
  const local = path.join(sysroot, 'lib', 'rustlib', hostTriple, 'bin', process.platform === 'win32' ? 'llvm-profdata.exe' : 'llvm-profdata');
  if (fs.existsSync(local)) return local;
  const stableSysroot = output(rustup, ['run', 'stable', 'rustc', '--print', 'sysroot']).trim();
  const stable = path.join(stableSysroot, 'lib', 'rustlib', hostTriple, 'bin', process.platform === 'win32' ? 'llvm-profdata.exe' : 'llvm-profdata');
  if (fs.existsSync(stable)) return stable;
  fail(`missing llvm-profdata for ${options.toolchain}. Run: rustup component add llvm-tools-preview --toolchain ${options.toolchain}`);
}

function findClang() {
  const fromEnv = process.env.CC_wasm32_unknown_unknown ?? process.env['CC_wasm32-unknown-unknown'];
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const found = which('clang');
  if (!found) {
    fail('no wasm clang found. Set CC_wasm32_unknown_unknown to a clang with the WebAssembly backend, ' +
      'or put one on PATH.');
  }
  return found;
}

function findAr(clangPath) {
  const fromEnv = process.env.AR_wasm32_unknown_unknown ?? process.env['AR_wasm32-unknown-unknown'];
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const beside = path.join(path.dirname(clangPath), process.platform === 'win32' ? 'llvm-ar.exe' : 'llvm-ar');
  if (fs.existsSync(beside)) return beside;
  return which(process.platform === 'win32' ? 'llvm-ar' : 'ar') ?? 'ar';
}

function wasmEnv(clangPath, arPath) {
  const result = { ...process.env };
  delete result.RUSTFLAGS;
  delete result.CARGO_ENCODED_RUSTFLAGS;
  const bin = path.dirname(cargoPath());
  result.PATH = [bin, path.dirname(clangPath), result.PATH].filter(Boolean).join(path.delimiter);
  result.CC_wasm32_unknown_unknown = clangPath;
  result.AR_wasm32_unknown_unknown = arPath;
  return result;
}

function which(name) {
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const extension of extensions) {
      const file = path.join(dir, name + extension);
      if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
    }
  }
  return null;
}

function cargoPath() {
  return toolPath('cargo');
}
function rustupPath() {
  return toolPath('rustup');
}
function wasmPackPath() {
  const local = path.join(os.homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'wasm-pack.exe' : 'wasm-pack');
  return fs.existsSync(local) ? local : (which('wasm-pack') ?? 'wasm-pack');
}
function toolPath(name) {
  const file = path.join(os.homedir(), '.cargo', 'bin', process.platform === 'win32' ? `${name}.exe` : name);
  return fs.existsSync(file) ? file : name;
}

function output(command, args) {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8' });
  if (result.status !== 0) fail(`${command} ${args.join(' ')} exited with ${result.status}`);
  return result.stdout;
}

function run(command, args, { env: runEnv, cwd }) {
  const result = spawnSync(command, args, { cwd, env: runEnv, encoding: 'utf8' });
  if (result.status !== 0) {
    console.error(tail(result.stdout ?? '', 2000));
    console.error(tail(result.stderr ?? '', 4000));
    fail(`${command} ${args.join(' ')} exited with ${result.status}`);
  }
  return result;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function outInfo(dir) {
  const wasm = path.join(dir, 'globalsim_wasm_bg.wasm');
  return {
    path: path.relative(ROOT, dir).split(path.sep).join('/'),
    wasmSha256: sha256File(wasm),
    wasmBytes: fs.statSync(wasm).size,
  };
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}
function gitHead(directory) {
  const result = spawnSync('git', ['-C', directory, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}
function round(values) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, +value.toFixed(2)]));
}
function firstLine(text) {
  return text.split(/\r?\n/)[0];
}
function tail(text, length) {
  return text.length > length ? text.slice(-length) : text;
}
function fail(message) {
  console.error(`build-wasm-pgo: ${message}`);
  process.exit(1);
}
