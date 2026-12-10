/**
 * Local sim server acceptance test (CPU offload):
 *
 *  (a) /ping shape; token server rejects sessions without the token,
 *  (b) PARITY: runGlobalsimCompare through the HTTP SimWorker factory is
 *      bit-identical to the same run through the in-process bridge factory —
 *      the whole point of the server reusing workerCore,
 *  (c) a dead server-side child surfaces to the pool as a worker 'error'
 *      (via the __died control message), proven against a fake transport,
 *  (d) a transport failure is not a dead session: a dropped mux poll is
 *      retried and a dropped message POST is re-sent, while a poll that stays
 *      down reports its reason once,
 *  (e) a POST whose response is lost is delivered once: the retry repeats its
 *      message number and the server drops the repeat,
 *  (f) an engine-less POST /session gets native when the addon loads, wasm
 *      when it does not, and an explicit engine still picks its backend.
 *
 * The master is spawned as a real child process on an ephemeral port
 * (port=0 → the listening line reports it) and killed by PID at the end.
 *
 * Run: npm run test:globalsim-simserver
 */

// Same CC_GLOBAL-before-import trick as compare.acceptance.test.ts.
(globalThis as any).CC_GLOBAL = true;

import { spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import http from 'http';
import test from 'node:test';
import assert from 'node:assert/strict';

import { HorseState, SkillSet } from '../../../../components/HorseDefTypes';
import { GroundCondition, Weather, Season, Time, Grade } from '../../../../uma-skill-tools/RaceParameters';
import { runGlobalsimCompare } from './compare';
import type { WorkerFactory } from './pool';
import { createGlobalsimWorkerCore, WasmApi } from './workerCore';
import { SimWorker, pingSimServer, simSessionFactory } from './simLink';
import { engineVerdict, isRepeatMsgSeq } from './sim-server';

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const SERVER = path.join(__dirname, 'sim-server.ts');
const TS_NODE = path.join(REPO, 'node_modules', 'ts-node', 'dist', 'bin.js');
const NATIVE_NODE = path.join(REPO, 'globalsim-native', 'globalsim_native.node');
// The native-default case needs the addon, which a fresh clone does not have.
let nativeSkip = '';
try { require(NATIVE_NODE); } catch (e: any) { nativeSkip = `native addon not loadable: ${String(e?.message || e).split('\n')[0]}`; }
if (nativeSkip) console.log(`[sim-server-acceptance] skipped native-default cases: ${nativeSkip}`);
const mergedTable = require(path.join(REPO, 'globalsim/skills.json'));
const knownSkillIds = new Set<string>(Object.keys(mergedTable));
const mobPresets = require('./mob-presets.json');
const courseIds: string[] = Object.keys(require(path.join(REPO, 'vendor/GlobalSim/data/course_data.json')));

// ── in-process bridge (the parity reference) ─────────────────────────────────

const pkgDir = path.join(REPO, 'globalsim-wasm', 'pkg');
const geomDir = path.join(REPO, 'vendor', 'GlobalSim', 'data', 'course_geometry');
let instances = 0;
async function loadPkgFresh(): Promise<WasmApi> {
	const dynImport = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
	const mod = await dynImport(pathToFileURL(path.join(pkgDir, 'globalsim_wasm.js')).href + `?w=${instances++}`);
	const init = mod.default ?? mod.init;
	await init({ module_or_path: fs.readFileSync(path.join(pkgDir, 'globalsim_wasm_bg.wasm')) });
	return { register_geometry: (id: number, t: string) => mod.register_geometry(id, t), PreparedRace: mod.PreparedRace, setSkillTable: (text: string) => mod.set_skill_table(text) };
}
function bridgeFactory(): WorkerFactory {
	return (): any => {
		const cbs: ((e: { data: any }) => void)[] = [];
		let dead = false;
		const core = createGlobalsimWorkerCore({
			postMessage: (m) => queueMicrotask(() => { if (!dead) for (const cb of cbs) cb({ data: m }); }),
			loadWasm: loadPkgFresh,
			fetchText: (url) => fs.promises.readFile(path.join(geomDir, path.basename(url)), 'utf8'),
		});
		return {
			postMessage: (m: any) => queueMicrotask(() => { if (!dead) core.onMessage(m); }),
			addEventListener: (t: string, cb: any) => { if (t === 'message') cbs.push(cb); },
			terminate: () => { dead = true; },
		};
	};
}

// ── real master ──────────────────────────────────────────────────────────────

function spawnMaster(extraArgs: string[], env: Record<string, string> = {}): Promise<{ proc: ChildProcess; url: string; out: () => string }> {
	return new Promise((resolve, reject) => {
		const proc = spawn(process.execPath, [
			TS_NODE, '--transpile-only',
			'--compiler-options', JSON.stringify({ moduleResolution: 'node', module: 'commonjs' }),
			SERVER, '--port=0', ...extraArgs,
		], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
		let buf = '';
		const t = setTimeout(() => { try { proc.kill(); } catch { /* gone */ } reject(new Error(`sim-server did not bind:\n${buf}`)); }, 60_000);
		proc.stdout!.on('data', (d: Buffer) => {
			buf += d.toString();
			const m = /listening on (https?:\/\/[^ ]+) /.exec(buf);
			if (m) { clearTimeout(t); resolve({ proc, url: m[1], out: () => buf }); }
		});
		proc.stderr!.on('data', (d) => { if (process.env.SIMSRV_DEBUG) console.error('[server]', d.toString()); });
		proc.on('exit', () => { clearTimeout(t); reject(new Error(`sim-server exited:\n${buf}`)); });
	});
}
const stop = (proc: ChildProcess) => { try { proc.kill(); } catch { /* gone */ } };

function horse(skills: string[]) {
	return new HorseState({
		speed: 1100, stamina: 1000, power: 1050, guts: 900, wisdom: 1000,
		strategy: 'Senkou', distanceAptitude: 'A', surfaceAptitude: 'A', strategyAptitude: 'A', mood: 0,
	}).set('skills', SkillSet(skills));
}
const baseInput = (factory: WorkerFactory) => ({
	uma1: horse(['100011', '200011']),
	uma2: horse(['100011', '200011', '200791']),
	courseId: '10504', distance: 2000,
	ground: GroundCondition.Good, weather: Weather.Sunny, season: Season.Spring, time: Time.Midday,
	grade: Grade.G1,
	knownSkillIds, skillData: mergedTable, courseIds,
	mobPreset: mobPresets['default'], fieldLayout: 'mob' as const,
	seedBase: 777, sampleCount: 12, threads: 2, workerFactory: factory,
});

test('ping reports cores and no token by default', async () => {
	const { proc, url } = await spawnMaster([]);
	try {
		const r = await pingSimServer(url);
		assert.equal(r.ok, true);
		assert.ok((r.cores ?? 0) >= 2);
		assert.equal(r.tokenRequired, false);
	} finally { stop(proc); }
});

test('token server: ping public, session 401 without the token', async () => {
	const { proc, url } = await spawnMaster(['--token=s3cret']);
	try {
		const r = await pingSimServer(url);
		assert.equal(r.ok, true);
		assert.equal(r.tokenRequired, true);
		const open = await fetch(`${url}/session`, { method: 'POST', body: '{}' });
		assert.equal(open.status, 401);
		const open2 = await fetch(`${url}/session`, { method: 'POST', headers: { 'x-sim-token': 's3cret' }, body: '{}' });
		assert.equal(open2.status, 200);
	} finally { stop(proc); }
});

test('engine-less session defaults to native when the addon loads, and an explicit engine still wins', { skip: nativeSkip ? nativeSkip : false }, async () => {
	const { proc, url, out } = await spawnMaster([], { SIM_SERVER_BACKENDS: '', SIM_SERVER_NATIVE_ADDON: NATIVE_NODE });
	try {
		const open = async (body: string): Promise<any> => {
			const r = await fetch(`${url}/session`, { method: 'POST', body });
			assert.equal(r.status, 200);
			return r.json();
		};
		const def = await open('{}');
		assert.equal(def.backend, 'native', 'an engine-less session gets native when the addon loads');
		const wasm = await open(JSON.stringify({ engine: 'wasm' }));
		assert.equal(wasm.backend, 'wasm', 'an explicit wasm engine is respected');
		const native = await open(JSON.stringify({ engine: 'native' }));
		assert.equal(native.backend, 'native', 'an explicit native engine is respected');
		assert.ok(out().includes('[sim-server] engine-less sessions: native (native addon loaded)'),
			'the startup log reports the native default');
		for (const s of [def, wasm, native]) await fetch(`${url}/session/${s.sessionId}`, { method: 'DELETE' });
	} finally { stop(proc); }
});

test('engine-less session falls back to wasm when the native addon cannot load', async () => {
	const missing = path.join(REPO, 'globalsim-native', 'missing-native-addon.node');
	const { proc, url, out } = await spawnMaster([], { SIM_SERVER_BACKENDS: '', SIM_SERVER_NATIVE_ADDON: missing });
	try {
		const r = await fetch(`${url}/session`, { method: 'POST', body: '{}' });
		assert.equal(r.status, 200);
		const s = await r.json() as any;
		assert.equal(s.backend, 'wasm', 'the addon check failed, so the rotation falls back to wasm');
		assert.ok(out().includes('[sim-server] engine-less sessions: wasm (native addon unavailable'),
			'the startup log names the wasm fallback');
		await fetch(`${url}/session/${s.sessionId}`, { method: 'DELETE' });
	} finally { stop(proc); }
});

test('a server with no engine says so on ping and refuses sessions', async () => {
	const missingAddon = path.join(REPO, 'globalsim-native', 'missing-native-addon.node');
	const missingPkg = path.join(REPO, 'globalsim-wasm', 'missing-pkg');
	const { proc, url } = await spawnMaster([], { SIM_SERVER_BACKENDS: '', SIM_SERVER_NATIVE_ADDON: missingAddon, SIM_SERVER_WASM_PKG: missingPkg });
	try {
		const r = await pingSimServer(url);
		assert.equal(r.ok, false, 'the app must not send work to a server that cannot race');
		assert.match(r.engineError ?? '', /no engine/);
		const open = await fetch(`${url}/session`, { method: 'POST', body: '{}' });
		assert.equal(open.status, 503);
	} finally { stop(proc); }
});

test('engineVerdict drops a backend that cannot load and fails only when none can', () => {
	const ok = { ok: true, reason: '' };
	const bad = (reason: string) => ({ ok: false, reason });
	const native = engineVerdict(['native'], ok, bad('missing pkg'));
	assert.equal(native.ok, true, 'native alone needs no pkg');
	assert.deepEqual(native.rotation, ['native']);
	assert.equal(engineVerdict(['wasm'], ok, ok).ok, true);
	const none = engineVerdict(['wasm'], bad('no addon'), bad('missing pkg'));
	assert.equal(none.ok, false);
	assert.match(none.reason, /^no engine: missing pkg/);
	const both = engineVerdict(['native', 'wasm'], ok, bad('missing pkg'));
	assert.equal(both.ok, true, 'one working backend keeps the server usable');
	assert.deepEqual(both.rotation, ['native'], 'the broken backend leaves the rotation');
	assert.match(both.dropped[0].reason, /^wasm engine unavailable: missing pkg/);
	const badAddon = engineVerdict(['native', 'wasm', 'gpu'], bad('old'), ok);
	assert.deepEqual(badAddon.rotation, ['wasm', 'gpu'], 'gpu stays, native goes');
	assert.match(engineVerdict(['native'], bad('old'), ok).reason, /native addon is unavailable \(old\)/);
	assert.equal(engineVerdict(['gpu'], bad('no addon'), ok).ok, true, 'a gpu-only rotation races cpu sessions on wasm');
});

test('a server with a bad addon still opens wasm sessions', async () => {
	const missingAddon = path.join(REPO, 'globalsim-native', 'missing-native-addon.node');
	const { proc, url } = await spawnMaster([], { SIM_SERVER_BACKENDS: 'native,wasm', SIM_SERVER_NATIVE_ADDON: missingAddon });
	try {
		assert.equal((await pingSimServer(url)).ok, true, 'wasm still races');
		const def = await fetch(`${url}/session`, { method: 'POST', body: '{}' });
		assert.equal(def.status, 200);
		assert.equal(((await def.json()) as any).backend, 'wasm', 'the rotation skips the broken native backend');
		const pinned = await fetch(`${url}/session`, { method: 'POST', body: JSON.stringify({ engine: 'native' }) });
		assert.equal(pinned.status, 503, 'a session pinned to the broken backend is refused');
	} finally { stop(proc); }
});

test('compare through the sim server is bit-identical to the in-process bridge', async () => {
	const { proc, url } = await spawnMaster([]);
	try {
		const viaServer = await runGlobalsimCompare(baseInput(() => new SimWorker(url)));
		const viaBridge = await runGlobalsimCompare(baseInput(bridgeFactory()));
		const a = viaServer.globalsim, b = viaBridge.globalsim;
		assert.equal(a.jobErrors.length, 0, `server job errors: ${JSON.stringify(a.jobErrors)}`);
		assert.equal(a.seedErrors, 0);
		assert.equal(a.doneSeeds, b.doneSeeds);
		assert.ok(a.doneSeeds >= 12, 'paired seeds completed');
		// results is arrival-order by design (progressive rendering) — the
		// multiset must be bit-identical.
		const sortCopy = (xs: number[]) => [...xs].sort((x, y) => x - y);
		assert.deepEqual(sortCopy(viaServer.results), sortCopy(viaBridge.results));
		assert.deepEqual(a.methodCounts, b.methodCounts);
	} finally { stop(proc); }
});

const readBody = (req: http.IncomingMessage): Promise<string> =>
	new Promise<string>((r) => { let s = ''; req.on('data', (c) => s += c); req.on('end', () => r(s)); });

const waitFor = async (what: string, pred: () => boolean, ms = 5000): Promise<void> => {
	const until = Date.now() + ms;
	while (!pred()) {
		if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
		await new Promise((r) => setTimeout(r, 10));
	}
};

/**
 * A fake master whose mux socket and message POSTs can be broken on cue, the
 * way a lost keep-alive connection breaks them on a loaded machine. One
 * session per POST /session, replies queued until a poll arrives, and the same
 * message-sequence rule the real server applies.
 */
function fakeMaster() {
	let sessions = 0;
	let posts = 0;
	let polls = 0;
	let accepted = 0;     // message POSTs forwarded, i.e. replies queued
	let failPolls = 0;    // answer this many /multiplex with 500
	let dropPosts = 0;    // drop this many message POSTs before accepting them
	let dropResponses = 0; // accept and forward, then drop the response
	const lastSeq = new Map<string, number>();
	const queues = new Map<string, any[]>();
	const held: Array<{ ids: string[]; res: http.ServerResponse }> = [];

	/** Take the ids' queued messages, as the real server's ack window does. */
	const take = (ids: string[]): any[] => {
		const out: any[] = [];
		for (const id of ids) {
			for (const m of queues.get(id) ?? []) out.push({ s: id, m });
			queues.set(id, []);
		}
		return out;
	};
	const flushHeld = (): void => {
		for (let i = 0; i < held.length; i++) {
			const h = held[i];
			const out = take(h.ids);
			if (!out.length) continue;
			held.splice(i, 1); i--;
			h.res.end(JSON.stringify({ msgs: out }));
		}
	};
	const queue = (sid: string, m: any): void => {
		const q = queues.get(sid);
		if (!q) return;
		q.push(m);
		flushHeld();
	};
	const server = http.createServer(async (req, res) => {
		const p = (req.url ?? '').split('?')[0].replace(/\/+$/, '');
		if (p === '/session' && req.method === 'POST') {
			sessions++;
			queues.set(String(sessions), []);
			lastSeq.set(String(sessions), 0);
			res.end(JSON.stringify({ sessionId: String(sessions) })); return;
		}
		const msg = /^\/session\/(\d+)\/msg$/.exec(p);
		if (msg && req.method === 'POST') {
			posts++;
			if (dropPosts > 0) { dropPosts--; req.socket.destroy(); return; }
			const seq = Number(new URL(req.url ?? '/', 'http://x').searchParams.get('seq'));
			if (Number.isInteger(seq) && seq > 0) {
				if (isRepeatMsgSeq(lastSeq.get(msg[1]) ?? 0, seq)) { res.statusCode = 202; res.end('{"duplicate":true}'); return; }
				lastSeq.set(msg[1], seq);
			}
			const body = await readBody(req);
			const m = JSON.parse(body);
			accepted++;
			if (m.type === 'prepare') queue(msg[1], { type: 'prepared', id: m.id, setupKey: m.setupKey, ok: true });
			if (m.type === 'run') {
				queue(msg[1], {
					type: 'chunk', jobId: m.jobId, mode: m.mode, ok: true,
					records: m.seeds.map((seed: number) => ({ seed, finishTimeRaw: 10, finishOrder: 0 })),
				});
			}
			if (dropResponses > 0) { dropResponses--; req.socket.destroy(); return; }
			res.statusCode = 202; res.end('{}'); return;
		}
		if (p === '/multiplex') {
			polls++;
			if (failPolls > 0) { failPolls--; res.statusCode = 500; res.end('{}'); return; }
			const ids = new URL(req.url ?? '/', 'http://x').searchParams.get('ids')?.split(',').filter(Boolean) ?? [];
			const out = take(ids);
			if (out.length) { res.end(JSON.stringify({ msgs: out })); return; }
			held.push({ ids, res }); return;
		}
		if (/^\/session\/\d+$/.test(p) && req.method === 'DELETE') { res.statusCode = 202; res.end('{}'); return; }
		res.statusCode = 404; res.end('{}');
	});
	return {
		server,
		url: async (): Promise<string> => {
			await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
			return `http://127.0.0.1:${(server.address() as any).port}`;
		},
		queue,
		/** Break the socket of the poll the server is holding, as a server that
		 *  closes an idle connection does. */
		dropHeldPoll(): void { const h = held.shift(); if (h) h.res.destroy(); },
		setFailPolls(n: number): void { failPolls = n; },
		setDropPosts(n: number): void { dropPosts = n; },
		setDropResponses(n: number): void { dropResponses = n; },
		status: () => ({ sessions, posts, accepted, polls, held: held.length }),
		close: () => new Promise<void>((r) => { for (const h of held.splice(0)) h.res.destroy(); server.closeAllConnections(); server.close(() => r()); }),
	};
}

test('a retained session is handed to the next pool instead of a new one', async () => {
	const master = fakeMaster();
	const url = await master.url();
	try {
		const factory = simSessionFactory(url, '', 'wasm');
		const first = factory() as ReturnType<typeof factory> & { retain(): void; terminate(): void };
		let prepared = 0;
		first.addEventListener('message', (e: { data: any }) => { if (e.data?.type === 'prepared') prepared++; });
		first.postMessage({ type: 'prepare', id: 1, setupKey: 'k' });
		await waitFor('the prepared reply', () => prepared === 1);
		first.retain();
		const second = factory();
		assert.equal(second, first, 'the factory hands back the retained session');
		assert.equal(master.status().sessions, 1, 'and opens no second session');
		(second as typeof first).terminate();
		const third = factory();
		assert.notEqual(third, first, 'a terminated session is not handed out again');
		(third as typeof first).terminate();
	} finally { await master.close(); }
});

test('a dropped multiplex poll is retried, so the sessions stay alive', async () => {
	const master = fakeMaster();
	const url = await master.url();
	const w = new SimWorker(url);
	const errors: unknown[] = [];
	const got: any[] = [];
	w.addEventListener('error', (e) => errors.push(e));
	w.addEventListener('message', (e) => got.push(e.data));
	try {
		await w.ready;
		await waitFor('a held poll', () => master.status().held === 1);
		master.dropHeldPoll();
		master.queue('1', { type: 'chunk', jobId: 'j1', mode: 'compact', ok: true, records: [{ seed: 1 }] });
		await waitFor('the chunk after the retry', () => got.length === 1);
		assert.deepEqual(errors, [], 'a transport hiccup is not a dead session');
		assert.equal(got[0].jobId, 'j1');
		assert.ok(master.status().polls >= 2, 'the poll was re-established');
	} finally { w.terminate(); await master.close(); }
});

test('a poll that stays down reports the transport reason once', async () => {
	const master = fakeMaster();
	const url = await master.url();
	master.setFailPolls(Number.MAX_SAFE_INTEGER);
	const w = new SimWorker(url);
	const errors: unknown[] = [];
	w.addEventListener('error', (e) => errors.push(e));
	try {
		await w.ready;
		await waitFor('the poll to give up', () => errors.length > 0, 10_000);
		assert.equal(errors.length, 1, 'one error per worker');
		const reason = String(errors[0]);
		assert.match(reason, /multiplex poll failed/);
		assert.match(reason, /http 500/);
		assert.ok(master.status().polls >= 6, `expected the retries to be spent, saw ${master.status().polls} polls`);
	} finally { w.terminate(); await master.close(); }
});

test('a message POST whose socket drops is retried, not reported dead', async () => {
	const master = fakeMaster();
	const url = await master.url();
	const w = new SimWorker(url);
	const errors: unknown[] = [];
	const got: any[] = [];
	w.addEventListener('error', (e) => errors.push(e));
	w.addEventListener('message', (e) => got.push(e.data));
	try {
		await w.ready;
		master.setDropPosts(1);
		w.postMessage({ type: 'prepare', id: 'j1', setupKey: 's1', request: {} });
		await waitFor('the prepared reply', () => got.some((m) => m.type === 'prepared'));
		assert.deepEqual(errors, [], 'a lost message socket is not a dead session');
		assert.equal(master.status().sessions, 1, 'the session was not reopened');
		assert.equal(master.status().posts, 2, 'the message was sent twice');
	} finally { w.terminate(); await master.close(); }
});

test('a message POST whose response is lost is delivered once', async () => {
	const master = fakeMaster();
	const url = await master.url();
	const w = new SimWorker(url);
	const errors: unknown[] = [];
	const got: any[] = [];
	w.addEventListener('error', (e) => errors.push(e));
	w.addEventListener('message', (e) => got.push(e.data));
	try {
		await w.ready;
		// The prepare reaches the server and its reply is queued, then the
		// response socket dies: the client cannot tell whether it was accepted.
		master.setDropResponses(1);
		w.postMessage({ type: 'prepare', id: 'j1', setupKey: 's1', request: {} });
		w.postMessage({ type: 'run', jobId: 'j1', seeds: [1, 2, 3], mode: 'compact' });
		await waitFor('the chunk', () => got.some((m) => m.type === 'chunk'));
		await new Promise((r) => setTimeout(r, 250));   // room for a duplicate
		assert.deepEqual(errors, [], 'a lost response is not a dead session');
		assert.equal(master.status().posts, 3, 'the prepare was sent twice');
		assert.equal(master.status().accepted, 2, 'the repeat was dropped, not raced again');
		assert.equal(got.filter((m) => m.type === 'prepared').length, 1, 'one prepared reply');
		assert.equal(got.filter((m) => m.type === 'chunk').length, 1, 'one chunk reply');
	} finally { w.terminate(); await master.close(); }
});

test('the server drops a repeated message sequence', async () => {
	const { proc, url } = await spawnMaster([]);
	try {
		const open = await fetch(`${url}/session`, { method: 'POST', body: '{}' });
		const { sessionId } = await open.json() as any;
		const post = (seq: number) => fetch(`${url}/session/${sessionId}/msg?seq=${seq}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ type: 'skillData', skillData: mergedTable }),
		});
		const first = await (await post(1)).json() as any;
		const repeat = await (await post(1)).json() as any;
		const next = await (await post(2)).json() as any;
		assert.equal(first.duplicate, undefined, 'the first message is accepted');
		assert.equal(repeat.duplicate, true, 'the repeat is answered without forwarding');
		assert.equal(next.duplicate, undefined, 'the next message is accepted');
	} finally { stop(proc); }
});

// ── minimal fake master: one mux feed, echo prepared, __died after the run ──
test('dead server-side child surfaces as a worker error (fake transport)', async () => {
	const msgs: any[] = [];
	const server = http.createServer(async (req, res) => {
		const p = (req.url ?? '').split('?')[0].replace(/\/+$/, '');
		if (p === '/session' && req.method === 'POST') { res.end(JSON.stringify({ sessionId: '1' })); return; }
		if (p === '/session/1/msg') {
			const body = await new Promise<string>((r) => { let s = ''; req.on('data', (c) => s += c); req.on('end', () => r(s)); });
			const m = JSON.parse(body);
			if (m.type === 'prepare') msgs.push({ s: '1', m: { type: 'prepared', id: m.id, setupKey: m.setupKey, ok: true } });
			if (m.type === 'run') msgs.push({ s: '1', m: { type: '__died' } });   // the child died mid-run
			res.statusCode = 202; res.end('{}'); return;
		}
		if (p === '/multiplex') {
			const next = msgs.splice(0, msgs.length);
			res.end(JSON.stringify({ msgs: next })); return;
		}
		res.statusCode = 404; res.end('{}');
	});
	await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
	const url = `http://127.0.0.1:${(server.address() as any).port}`;
	try {
		const w = new SimWorker(url);
		const errors: unknown[] = [];
		w.addEventListener('error', (e) => errors.push(e));
		w.postMessage({ type: 'skillData', skillData: {} });
		w.postMessage({ type: 'prepare', id: 'j1', setupKey: 's1', request: {} });
		await new Promise(r => setTimeout(r, 200));
		w.postMessage({ type: 'run', jobId: 'j1', seeds: [1], mode: 'compact' });
		await new Promise(r => setTimeout(r, 400));
		assert.equal(errors.length, 1, `expected exactly one error event, got ${errors.length}`);
		w.terminate();
	} finally { server.close(); }
});
