#!/usr/bin/env node
// Build the native addon without PGO and copy it to globalsim_native.node.
// Usage: node tools/build-native.mjs [--features gpu] [--target-cpu=<cpu>] [--out <file>]

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const ADDON = path.join(ROOT, 'globalsim-native');
const DLL = path.join(ADDON, 'target', 'release', libraryName('globalsim_native'));

const options = { features: [], targetCpu: null, out: path.join(ADDON, 'globalsim_native.node') };
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index];
  if (arg === '--features') options.features.push(argv[++index]);
  else if (arg.startsWith('--features=')) options.features.push(arg.slice('--features='.length));
  else if (arg.startsWith('--target-cpu=')) options.targetCpu = arg.slice('--target-cpu='.length);
  else if (arg === '--out') options.out = path.resolve(argv[++index]);
  else fail(`unknown option ${arg}`);
}

const env = { ...process.env };
delete env.RUSTFLAGS;
const flags = [];
if (options.targetCpu) flags.push(`-Ctarget-cpu=${options.targetCpu}`);
if (flags.length) env.CARGO_ENCODED_RUSTFLAGS = flags.join('\x1f');
else delete env.CARGO_ENCODED_RUSTFLAGS;
if (options.features.includes('gpu')) ensureOpenClLib(env);

const cargo = cargoPath();
const build = [cargo, 'build', '--release', '--locked', '--manifest-path', path.join(ADDON, 'Cargo.toml')];
if (options.features.length) build.push('--features', options.features.join(','));
const started = Date.now();
const result = spawnSync(build[0], build.slice(1), { cwd: ROOT, env, stdio: 'inherit' });
if (result.status !== 0) fail(`cargo build exited with ${result.status}`);
if (!fs.existsSync(DLL)) fail(`missing ${DLL}`);
fs.mkdirSync(path.dirname(options.out), { recursive: true });
fs.copyFileSync(DLL, options.out);
console.log(`addon: ${options.out}`);
console.log(`build seconds: ${((Date.now() - started) / 1000).toFixed(1)}`);

function fail(message) {
  console.error(`build-native: ${message}`);
  process.exit(1);
}

function cargoPath() {
  const name = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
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
