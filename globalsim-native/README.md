# globalsim-native

Native Node (napi-rs) addon that drop-in replaces the globalsim-wasm engine
wrapper in the sim server. It exports the same JS API (register_geometry plus
PreparedRace with new, run, run_compact, and free). The engine and all glue stay
in globalsim-wasm, used unmodified, and engine panics become JS Errors.

Build from the repo root (needs Rust 1.100+ and MSVC. napi 3 loads the N-API
symbols at runtime, so no node.lib is needed):

    npm run build:globalsim-native        # portable
    npm run build:globalsim-native-v3     # -C target-cpu=x86-64-v3

Both scripts copy the DLL to globalsim-native/globalsim_native.node.

## Profile-guided build

    npm run build:globalsim-native-pgo
    npm run build:globalsim-native-pgo-v3   # same CPU flag as the v3 plain build

The script builds an instrumented addon, runs the committed training set
(`pgo/workload.train.json`, 32 requests and 152 seed-races) through the real
addon API in Node, merges the LLVM profiles and rebuilds with `-Cprofile-use`.
It takes about two minutes on 20 logical cores. `pgo/profile/stamp.json` records
the engine, wrapper, addon, rustc, Node and workload hashes. The profile is not
committed: it binds to the rustc LLVM version and to those sources.
`--reuse-profile` rebuilds from the stored profile and refuses when a hash moved.
Retrain with the normal command after an engine, wrapper or addon change, a Rust
or LLVM upgrade, or a workload change. Training needs `globalsim/skills.json`,
the merged table. Generate it with
`node tools/globalsim-coverage.mjs --out globalsim/skills.json` when it is missing.

Regenerate the workload after editing the app presets or the merged skill table:

    npm run pgo:workload

`globalsim-native/pgo/compare-addon.mjs` byte-compares two addon builds over the
held-out cases and a 20,000 seed-race sweep. `globalsim-native/pgo/bench-addon.mjs`
runs interleaved ABBA timing on the trained and held-out 9-runner, CM, 18-runner
and fork workloads. Both take `--plain` and `--pgo` addon paths.

Test both backends (byte-compares run_compact output over seeds 1..100, then
times 1000 races each):

    node globalsim-native/test/parity-and-timing.mjs

Enable: an engine-less sim-server session gets this addon when it loads at
server startup, and wasm when it does not. Pin one session with
`{"engine":"native"}`, or pin the whole server with `SIM_SERVER_BACKENDS`.

## GPU lane (--features gpu)

With the `gpu` feature the addon also exports `gpuAvailable() -> {ok, reasons}`,
`gpuRunCompact(request, seed, trackSkillId, secondPlayerIndex, distance)`, and
`gpuRunCompactBatch(request, seeds, trackSkillId, secondPlayerIndex, distance)`.
They run races through the GPU facade in the engine fork's gpu-backend checkout
and fold the meta+packet into the same compact_record as run_compact. The batch
export answers a whole seed chunk in one facade call (a JSON array of the same
records, in seed order), which the sim server's gpu child wires as
`run_compact_batch` so one pool chunk costs one launch instead of one per seed
(`SIM_SERVER_GPU_BATCH=0` keeps the per-seed lane). A race the kernel gates
answers `{"seed":…,"gpuFallback":"<reason>"}`. The pool re-runs those seeds on a
CPU backend (pool.ts cpuFactory). One facade instance lives for the process
(Mutex<Option>, the OpenCL handles keep to the Node thread, see the code
comment).

`register_geometry(courseId, json)` feeds the same text to both lanes: the CPU
handle (globalsim-wasm, unchanged) and, in gpu builds, the facade as the
kernel's geometry authority for the course (injected into a facade that
already exists, held and applied when the facade builds later). The kernel
then flattens the app's vendor copy, not the engine checkout's
`data/course_geometry` files, so the two trees cannot drift apart silently.
The file fallback stays for courses the app never registers (engine-side
standalone tests). If the engine-side verification rejects the text the export
throws, so the worker reports a prepare error instead of racing on a geometry
the kernel lane would refuse.

The facade arrives as a path dep on the vendored engine tree's own `gpu/` crate
(`../vendor/GlobalSim/gpu`), so the addon compiles one engine package and needs
no sibling checkout, plus the Intel oneAPI lib dir on LIB for the OpenCL link.
The gpu build and the wasm|native builds are separate: default features stay
without gpu, so CI never links OpenCL. Set the LIB prefix and build in one pass
with `node tools/setup-gpu-lane.mjs`
([Enable the GPU lane](../README.md#enable-the-gpu-lane) in the repo README).

    npm run build:globalsim-native-gpu    # cargo build --features gpu + copy
    npm run build:globalsim-native-gpu-pgo  # profile-guided, finds the oneAPI LIB itself

Enable per session: NATIVE_ENGINE=gpu (the sim server's gpu backend), or start
with SIM_SERVER_BACKENDS=wasm,gpu to rotate. Acceptance:
`npm run test:globalsim-backend-gpu` (skips with a printed reason on a machine
where the device gate refuses).
