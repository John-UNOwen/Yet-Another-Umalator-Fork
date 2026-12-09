# Wasm PGO builds

Builds `globalsim-wasm` with profile-guided optimization. The profile comes
from an instrumented wasm build trained on the native PGO workload, merged with
`llvm-profdata`, then consumed by a second build.

## Requirements

- rustc nightly `1.102.0-nightly (3839a756d 2026-12-08)`, LLVM 23.1.7, with the
  `wasm32-unknown-unknown` target. The instrumented and optimized builds must use
  the same rustc. A stable `1.100.0` build does not match the profile: its crate
  hash differs even though both use LLVM 23, 2,944 functions are reported
  missing (523 of them `race_solver`), and the run was 0.7% slower. rustup names
  a dated toolchain by its dist build date, so this compiler is
  `nightly-2026-12-09`: the 2026-12-08 dist carries `0d885462f` (dated
  2026-12-07). The workflows install `nightly-2026-12-09`.
- clang with the WebAssembly backend for minicov's C runtime. wasi-sdk 24's
  clang 18.1.2 was used here, and Ubuntu 24.04's apt clang 18.1.3 works.
  minicov's `build.rs` calls `clang` from PATH, so the build puts clang's
  directory there.
- wasm-pack 0.15.1.
- `llvm-profdata` from `llvm-tools-preview`. The selected nightly's copy works.
  On Linux it sits in `<sysroot>/lib/rustlib/<host>/bin`, where the script looks.
  The script falls back to the stable toolchain's copy when the nightly does not
  have it, and the stable 1.100.0 copy merged the nightly raw profile here
  (both LLVM 23).
- `globalsim/skills.json`:
  `node tools/globalsim-coverage.mjs --out globalsim/skills.json`.
- `globalsim-native/pgo/workload.train.json` (32 requests, 152 seed-races).

## Build

Set the clang path, then run the npm script:

```powershell
$env:CC_wasm32_unknown_unknown = 'C:\path\to\wasi-sdk\bin\clang.exe'
$env:AR_wasm32_unknown_unknown = 'C:\path\to\wasi-sdk\bin\llvm-ar.exe'
npm run build:globalsim-wasm-pgo
```

The script writes `globalsim-wasm/pkg` by default. Pass
`--out-dir target/pgo/pgo` to keep it beside the target tree, and
`--toolchain nightly-2026-12-09` to pin the compiler.

The run:

1. Builds minicov's C runtime and a weak stub.
2. Builds the instrumented pkg with `-Cprofile-generate` and
   `-Zno-profiler-runtime`, with the `pgo-instrument` feature.
3. Patches the instrumented JS with a no-op `__wbindgen_describe` import. The
   wasm-bindgen CLI strips its descriptor functions only in a plain build.
4. Runs `pgo/train-wasm.mjs` over the workload (472 calls) and writes one
   `.profraw`.
5. Merges with `llvm-profdata`.
6. Builds the optimized pkg with `-Cprofile-use` and wasm-opt -O4.
7. Fails when any engine function is missing from the profile, then loads the
   pkg and answers one compact seed.

`--reuse-profile` rebuilds from the stored profile and exits with
`profile is stale (...)` when the engine, wrapper, rustc, wasm-pack, workload or
skill table changed. The profile and stamp live in
`globalsim-wasm/pgo/profile/`, which is gitignored. Retrain after a material
engine or wrapper change, a rustc change, or a workload change.

## Why the engine cdylib needs link arguments

The engine crate lists `crate-type = ["rlib", "cdylib"]`. Cargo links a
throwaway engine cdylib during the instrumented build, and that link has no
minicov runtime, so it fails on `__llvm_profile_instrument_target` and
`__llvm_profile_runtime`. Removing `cdylib` from the engine manifest for the
build would fix the link, but it also changes the engine's crate hash, so the
optimized build can no longer match the profile. The first attempt did that and
reported 2,944 missing functions with no gain.

The build instead passes minicov's C archive and a weak stub
(`minicov_alloc_zeroed`, `minicov_dealloc`, `__llvm_profile_runtime`) as
`-C link-arg` for the instrumented build, which keeps the engine metadata
identical to the optimized build.

## Measured result

Plain pkg (current master build, wasm-opt -O4) against the PGO pkg, ABBA,
10 rounds, 16 seeds per pass, milliseconds per race. Noise is a second plain
handle measured in the same rounds.

### Node

`node pgo/bench-wasm.mjs --plain target/pgo/plain --pgo target/pgo/pgo3 --rounds 10 --seeds 16`

| Case | Field | Entry | Plain | PGO | Delta | Noise |
|---|---|---|---|---|---|---|
| train-mob-9 | 9 | run_compact | 8.614 | 7.286 | -15.4% | +0.1% |
| train-cm | 9 | run_compact | 9.728 | 8.679 | -10.8% | -0.2% |
| train-field-18 | 18 | run_compact | 16.240 | 14.583 | -10.2% | -0.7% |
| train-fork | 9 | fork | 15.432 | 14.201 | -8.0% | +0.9% |
| holdout-mob-9 | 9 | run_compact | 8.091 | 7.229 | -10.7% | -0.7% |
| holdout-cm | 9 | run_compact | 12.792 | 11.555 | -9.7% | -0.3% |
| holdout-field-18 | 18 | run_compact | 11.057 | 10.105 | -8.6% | -0.4% |
| holdout-fork | 9 | fork | 8.465 | 7.821 | -7.6% | +0.1% |

Summary: trained -11.09% (noise 0.02%), held-out -9.13% (noise -0.31%), all
-10.11%. The first case had a high plain baseline in this run (8.614 ms against
7.9 to 8.1 ms elsewhere), so its -15.4% is partly cold-start noise. The browser
run below measures -10.0% for the same case.

### Headless Chrome

`node pgo/browser-bench.mjs --plain target/pgo/plain --pgo target/pgo/pgo3 --rounds 10 --seeds 16`
runs the same cases in a module Web Worker, the way the app runs the pkg.

| Case | Field | Entry | Plain | PGO | Delta | Noise |
|---|---|---|---|---|---|---|
| train-mob-9 | 9 | run_compact | 7.753 | 6.981 | -10.0% | +0.3% |
| train-cm | 9 | run_compact | 9.375 | 8.447 | -9.9% | -0.2% |
| train-field-18 | 18 | run_compact | 15.981 | 14.222 | -11.0% | +0.4% |
| train-fork | 9 | fork | 15.131 | 13.725 | -9.3% | -0.8% |
| holdout-mob-9 | 9 | run_compact | 7.847 | 7.025 | -10.5% | +0.6% |
| holdout-cm | 9 | run_compact | 12.378 | 10.984 | -11.3% | -0.1% |
| holdout-field-18 | 18 | run_compact | 10.719 | 9.656 | -9.9% | +0.2% |
| holdout-fork | 9 | fork | 8.081 | 7.475 | -7.5% | +0.7% |

Summary: trained -10.04% (noise -0.07%), held-out -9.79% (noise 0.33%), all
-9.91%. A first run of the same pair measured -9.23% overall.

The wasm grows from 2,092,970 to 2,120,295 bytes (+27,325, +1.31%).

## Profile

- Merged profile: 1,346,144 bytes, 3,533 functions, 36,038 blocks, maximum
  function count 51,681,070.
- Training: 32 requests, 152 seed-races, 472 calls, 6.35 s against the
  instrumented wasm (5,591,350 bytes).
- The optimized build reports 0 missing engine functions and 113 missing
  `globalsim_wasm` wrapper functions. The wrapper's crate hash changes when the
  `pgo-instrument` feature is toggled, so its small share of the work stays
  cold. The engine, which dominates a race, is fully covered.

## Parity

- Held-out workload byte compare: 120 calls, 35,544,424 bytes, 0 differences.
- Seed sweep: 20,000 seed-races over five held-out fields (9, 9, 9, 12, 18
  runners), 0 differences.
- Full parity run with the PGO pkg in the wasm stage:
  `pwsh -File bench/parity/run.ps1 -Soak -AppRepo <app> -WasmPkg <pkg>` passed
  11 stages in 185.86 s. The wasm stage compared 59 cases and 563 records, the
  soak stages covered 22,720 seed-races, 18,370 worker replies, 1,000 prepared
  runs and 3,350 compact records, all with 0 failures.
- App suites on the PGO pkg: 50 compact, 28 fork, 99 adapter and 84 compare
  tests, all pass.

## Build time

Warm run on 20 logical cores, with the cargo target tree populated:
minicov 2.26 s, instrumented build 25.47 s, training 6.35 s, merge 0.03 s,
optimized build 29.81 s, total 64.18 s. A reuse-profile build took 9.36 s. A
cold target tree adds the cargo dependency build, about two minutes.

The script-built pkg was byte-identical to the manually built pgo3 pkg
(sha256 `41b51db7...`), so the profile and the build are reproducible from the
committed sources.

## CI and Pages

`pages.yml` (the deployed site) and the `wasm-parity` job in `ci.yml` build the
PGO pkg. Both install `nightly-2026-12-09` with `wasm32-unknown-unknown` and
`llvm-tools-preview`, and Ubuntu's `clang` and `lld` for minicov. They build
`globalsim/skills.json` before the wasm, then run
`node tools/build-wasm-pgo.mjs --toolchain nightly-2026-12-09`. The script
writes `globalsim-wasm/pkg`, the directory the old `wasm-pack build` step wrote.

The `optimizer` job in `ci.yml` keeps the plain stable `wasm-pack build`. Its
suites need a working pkg to run the engine, not PGO codegen, so the nightly,
clang and training steps would only add time.

The build of minicov's runtime uses the default toolchain, so the jobs keep the
stable `wasm32-unknown-unknown` target installed as well as the nightly one.

Ubuntu 24.04's clang 18.1.3 has the wasm32 target, and that stack builds the pkg
on Linux. In an `ubuntu:24.04` replay of the workflow steps, the Linux pkg
matched the Windows pkg on all 563 wasm-stage records. The two `.wasm` files
differ in bytes: 2,118,407 on Linux against 2,120,295 on Windows.

The `wasm-parity` job keeps the `globalsim-wasm/target` cache. The instrumented
and optimized builds share it, and a warm build takes about 65 s on top of the
nightly and clang installs. `pages.yml` has no target cache.

The profile is not committed. Training on every run is simple and costs about
7 s. A committed profile would have to match the exact engine commit, rustc
version, workload and skill table, and `--reuse-profile` already refuses one
that does not. The engine commit changes when the submodule moves, so training
in CI is the smaller maintenance burden.
