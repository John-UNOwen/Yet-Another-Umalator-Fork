#!/usr/bin/env node
// Build the native addon with profile-guided optimization.
//
// The default run builds an instrumented addon, runs the committed training
// workload through it in Node, merges the profiles with llvm-profdata, then
// rebuilds with -Cprofile-use. The result replaces globalsim_native.node.
// --reuse-profile rebuilds from the stored profile and refuses when the engine,
// wrapper, addon, rustc or workload changed since it was recorded.
//
// Usage: node tools/build-native-pgo.mjs [--features gpu] [--target-cpu=<cpu>]
//        [--workload <file>] [--out <file>] [--reuse-profile] [--no-verify]

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const ADDON = path.join(ROOT, 'globalsim-native');
const PGO = path.join(ADDON, 'pgo');
const BUILD = path.join(PGO, 'build');
const TRAINER = path.join(PGO, 'train-addon.mjs');

const options = {
  features: [],
  targetCpu: null,
  workload: path.join(PGO, 'workload.train.json'),
  out: path.join(ADDON, 'globalsim_native.node'),
  profileDir: path.join(PGO, 'profile'),
  reuseProfile: false,
  verify: true,
};
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index];
  if (arg === '--features') options.features.push(argv[++index]);
  else if (arg.startsWith('--features=')) options.features.push(arg.slice('--features='.length));
  else if (arg.startsWith('--target-cpu=')) options.targetCpu = arg.slice('--target-cpu='.length);
  else if (arg === '--workload') options.workload = path.resolve(argv[++index]);
  else if (arg === '--out') options.out = path.resolve(argv[++index]);
  else if (arg === '--profile-dir') options.profileDir = path.resolve(argv[++index]);
  else if (arg === '--reuse-profile') options.reuseProfile = true;
  else if (arg === '--no-verify') options.verify = false;
  else fail(`unknown option ${arg}`);
}
options.features = [...new Set(options.features.filter(Boolean).flatMap((list) => list.split(',')))].sort();
const PROFILE = options.profileDir;
const RAW = path.join(PROFILE, 'raw');
const MERGED = path.join(PROFILE, 'merged.profdata');
const STAMP = path.join(PROFILE, 'stamp.json');

const startedBuild = Date.now();
const cargo = cargoPath();
const rustc = rustcPath();
const version = output(rustc, ['-vV']);
const host = /^host: (.+)$/m.exec(version)?.[1];
if (!host) fail('rustc -vV did not report a host target');
const sysroot = output(rustc, ['--print', 'sysroot']).trim();
const profdata = path.join(sysroot, 'lib', 'rustlib', host, 'bin',
  process.platform === 'win32' ? 'llvm-profdata.exe' : 'llvm-profdata');
if (!fs.existsSync(profdata)) fail(`missing ${profdata}. Run: rustup component add llvm-tools-preview`);
if (!fs.existsSync(options.workload)) fail(`missing workload ${options.workload}`);
for (const file of [path.join(ADDON, 'Cargo.lock'), path.join(ADDON, 'Cargo.toml')]) {
  if (!fs.existsSync(file)) fail(`missing ${file}`);
}

const env = { ...process.env };
delete env.RUSTFLAGS;
const inherited = (env.CARGO_ENCODED_RUSTFLAGS ?? '').split('\x1f').filter(Boolean);
if (inherited.some((flag) => /profile-(generate|use)/.test(flag))) {
  fail('remove profile-generate/profile-use from CARGO_ENCODED_RUSTFLAGS first');
}
const baseFlags = inherited.slice();
if (options.targetCpu) baseFlags.push(`-Ctarget-cpu=${options.targetCpu}`);
if (options.features.includes('gpu')) ensureOpenClLib(env);

const components = fingerprintComponents();
const fingerprint = sha256(JSON.stringify(components));
let timings = { instrumentedBuild: 0, training: 0, merge: 0, optimizedBuild: 0 };

if (options.reuseProfile) {
  if (!fs.existsSync(MERGED) || !fs.existsSync(STAMP)) {
    fail('no stored profile to reuse. Run npm run build:globalsim-native-pgo to train one.');
  }
  const stamp = JSON.parse(fs.readFileSync(STAMP, 'utf8'));
  const changed = Object.keys(components).filter(
    (key) => JSON.stringify(components[key]) !== JSON.stringify(stamp.components?.[key]));
  if (stamp.fingerprint !== fingerprint || changed.length) {
    fail(`profile is stale (${changed.join(', ') || 'components'}). ` +
      'Run npm run build:globalsim-native-pgo to retrain.');
  }
  console.log(`Reusing profile ${path.relative(ROOT, MERGED)} from ${stamp.createdAt}`);
} else {
  fs.rmSync(RAW, { recursive: true, force: true });
  fs.mkdirSync(RAW, { recursive: true });
  fs.mkdirSync(BUILD, { recursive: true });

  console.log('Building instrumented addon');
  const instrumentedAt = Date.now();
  const instrumentedDir = path.join(BUILD, 'instrumented');
  runCargo(instrumentedDir, baseFlags.concat(`-Cprofile-generate=${RAW}`));
  timings.instrumentedBuild = (Date.now() - instrumentedAt) / 1000;
  const instrumentedNode = path.join(BUILD, 'instrumented.node');
  fs.copyFileSync(path.join(instrumentedDir, 'release', libraryName('globalsim_native')), instrumentedNode);

  console.log(`Training on ${path.relative(ROOT, options.workload)}`);
  const trainingAt = Date.now();
  const training = spawnSync(process.execPath, [TRAINER, instrumentedNode, options.workload], {
    cwd: ROOT,
    env: { ...env, LLVM_PROFILE_FILE: path.join(RAW, '%m-%p.profraw') },
    stdio: 'inherit',
  });
  if (training.status !== 0) fail(`training exited with ${training.status}`);
  timings.training = (Date.now() - trainingAt) / 1000;
  const raws = fs.readdirSync(RAW).filter((name) => name.endsWith('.profraw') &&
    fs.statSync(path.join(RAW, name)).size > 0);
  if (!raws.length) fail(`training wrote no profiles to ${RAW}`);

  console.log(`Merging ${raws.length} raw profiles`);
  const mergeAt = Date.now();
  const merge = spawnSync(profdata, ['merge', '-o', MERGED, RAW], { cwd: ROOT, stdio: 'inherit' });
  if (merge.status !== 0) fail(`llvm-profdata merge exited with ${merge.status}`);
  timings.merge = (Date.now() - mergeAt) / 1000;
}

console.log('Building optimized addon with profile-use');
console.log('Functions missing from the profile are reported by -pgo-warn-missing-function.');
const optimizedAt = Date.now();
const optimizedDir = path.join(BUILD, 'optimized');
runCargo(optimizedDir, baseFlags.concat(`-Cprofile-use=${MERGED}`, '-Cllvm-args=-pgo-warn-missing-function'));
timings.optimizedBuild = (Date.now() - optimizedAt) / 1000;
const dll = path.join(optimizedDir, 'release', libraryName('globalsim_native'));
if (!fs.existsSync(dll)) fail(`missing ${dll}`);
fs.mkdirSync(path.dirname(options.out), { recursive: true });
fs.copyFileSync(dll, options.out);
if (options.verify) verifyLoad(options.out);
timings.total = (Date.now() - startedBuild) / 1000;

if (options.reuseProfile) {
  const stamp = JSON.parse(fs.readFileSync(STAMP, 'utf8'));
  stamp.engineCommit = gitHead(path.join(ROOT, 'vendor', 'GlobalSim'));
  stamp.lastBuildAt = new Date().toISOString();
  stamp.output = {
    path: path.relative(ROOT, options.out).split(path.sep).join('/'),
    sha256: sha256File(options.out),
    bytes: fs.statSync(options.out).size,
  };
  const temporary = `${STAMP}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(stamp, null, 2) + '\n');
  fs.renameSync(temporary, STAMP);
} else {
  fs.mkdirSync(PROFILE, { recursive: true });
  const stamp = {
    schema: 1,
    createdAt: new Date().toISOString(),
    fingerprint,
    engineCommit: gitHead(path.join(ROOT, 'vendor', 'GlobalSim')),
    components,
    flags: { features: options.features, targetCpu: options.targetCpu, rustc: version.trim() },
    workload: {
      path: path.relative(ROOT, options.workload).split(path.sep).join('/'),
      sha256: sha256File(options.workload),
      bytes: fs.statSync(options.workload).size,
    },
    profile: {
      path: path.relative(ROOT, MERGED).split(path.sep).join('/'),
      sha256: sha256File(MERGED),
      bytes: fs.statSync(MERGED).size,
    },
    output: {
      path: path.relative(ROOT, options.out).split(path.sep).join('/'),
      sha256: sha256File(options.out),
      bytes: fs.statSync(options.out).size,
    },
    timingsSeconds: round(timings),
  };
  const temporary = `${STAMP}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(stamp, null, 2) + '\n');
  fs.renameSync(temporary, STAMP);
  console.log(`profile: ${MERGED} (${stamp.profile.bytes} bytes, sha256 ${stamp.profile.sha256.slice(0, 16)})`);
  console.log(`stamp: ${STAMP}`);
}
console.log(`addon: ${options.out}`);
console.log(`addon sha256: ${sha256File(options.out)}`);
console.log(`timings: ${JSON.stringify(round(timings))}`);

function runCargo(targetDir, flags) {
  const environment = { ...env, CARGO_TARGET_DIR: targetDir, CARGO_INCREMENTAL: '0' };
  if (flags.length) environment.CARGO_ENCODED_RUSTFLAGS = flags.join('\x1f');
  else delete environment.CARGO_ENCODED_RUSTFLAGS;
  const args = ['build', '--release', '--locked', '--manifest-path', path.join(ADDON, 'Cargo.toml')];
  if (options.features.length) args.push('--features', options.features.join(','));
  const result = spawnSync(cargo, args, { cwd: ROOT, env: environment, stdio: 'inherit' });
  if (result.status !== 0) {
    fail(`cargo build exited with ${result.status}. If rustc reported a stale or mismatched ` +
      'profile, retrain with npm run build:globalsim-native-pgo.');
  }
}

function fingerprintComponents() {
  return {
    engine: hashInputs([
      'vendor/GlobalSim/Cargo.toml',
      'vendor/GlobalSim/Cargo.lock',
      'vendor/GlobalSim/src',
      'vendor/GlobalSim/data',
    ]),
    wrapper: hashInputs([
      'globalsim-wasm/Cargo.toml',
      'globalsim-wasm/Cargo.lock',
      'globalsim-wasm/src',
    ]),
    addon: hashInputs([
      'globalsim-native/Cargo.toml',
      'globalsim-native/Cargo.lock',
      'globalsim-native/build.rs',
      'globalsim-native/src',
    ]),
    gpu: options.features.includes('gpu') ? hashInputs(['vendor/GlobalSim/gpu']) : null,
    rustc: version.trim(),
    node: process.version,
    flags: { features: options.features, targetCpu: options.targetCpu },
    workload: sha256File(options.workload),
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

function verifyLoad(file) {
  const script = `const m = require(${JSON.stringify(file)});` +
    ' if (typeof m.PreparedRace !== "function" || typeof m.register_geometry !== "function") process.exit(2);' +
    ' process.stdout.write("addon loads\\n");';
  const result = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8' });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.status !== 0) fail(`the built addon does not load: ${(result.stderr ?? '').trim()}`);
}

function output(command, args) {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8' });
  if (result.status !== 0) fail(`${command} ${args.join(' ')} exited with ${result.status}`);
  return result.stdout;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function gitHead(directory) {
  const result = spawnSync('git', ['-C', directory, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function round(values) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, +value.toFixed(2)]));
}

function cargoPath() {
  const name = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const local = path.join(os.homedir(), '.cargo', 'bin', name);
  return fs.existsSync(local) ? local : name;
}

function rustcPath() {
  const name = process.platform === 'win32' ? 'rustc.exe' : 'rustc';
  const local = path.join(os.homedir(), '.cargo', 'bin', name);
  return fs.existsSync(local) ? local : name;
}

function libraryName(stem) {
  if (process.platform === 'win32') return `${stem}.dll`;
  if (process.platform === 'darwin') return `lib${stem}.dylib`;
  return `lib${stem}.so`;
}

function ensureOpenClLib(environment) {
  const marker = process.platform === 'win32' ? 'OpenCL.lib' : 'libOpenCL.so';
  const listed = (environment.LIB ?? '').split(path.delimiter).filter(Boolean);
  if (listed.some((dir) => fs.existsSync(path.join(dir, marker)))) return;
  for (const root of ['C:\\Program Files (x86)\\Intel\\oneAPI', 'C:\\Program Files\\Intel\\oneAPI']) {
    if (!fs.existsSync(root)) continue;
    const versions = fs.readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d/.test(entry.name))
      .map((entry) => entry.name).sort().reverse();
    for (const version of versions) {
      const lib = path.join(root, version, 'lib');
      if (fs.existsSync(path.join(lib, marker))) {
        environment.LIB = [lib, environment.LIB].filter(Boolean).join(path.delimiter);
        return;
      }
    }
  }
  fail(`the gpu feature needs ${marker} on LIB, no Intel oneAPI lib directory was found`);
}

function fail(message) {
  console.error(`build-native-pgo: ${message}`);
  process.exit(1);
}
