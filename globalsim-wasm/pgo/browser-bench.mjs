// Serves the two pkgs to a headless Chrome or Edge, runs pgo/bench-worker.mjs
// in a Web Worker, and prints the ABBA result the page posts back.
//
// Usage: node pgo/browser-bench.mjs --plain <pkg-dir> --pgo <pkg-dir>
//   [--rounds 10] [--seeds 16] [--browser chrome|edge] [--out file.json]

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const options = {
  plain: null,
  pgo: null,
  rounds: 10,
  seeds: 16,
  browser: 'chrome',
  out: path.join(ROOT, 'target', 'pgo', 'browser-bench.json'),
  timeoutMinutes: 20,
};
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index];
  if (arg === '--plain') options.plain = path.resolve(argv[++index]);
  else if (arg === '--pgo') options.pgo = path.resolve(argv[++index]);
  else if (arg === '--rounds') options.rounds = Number(argv[++index]);
  else if (arg === '--seeds') options.seeds = Number(argv[++index]);
  else if (arg === '--browser') options.browser = argv[++index];
  else if (arg === '--out') options.out = path.resolve(argv[++index]);
  else throw new Error(`unknown option ${arg}`);
}
for (const key of ['plain', 'pgo']) if (!options[key]) throw new Error(`--${key} <pkg-dir> is required`);

const chrome = options.browser === 'edge'
  ? ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe']
    .find((file) => fs.existsSync(file))
  : ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe']
    .find((file) => fs.existsSync(file));
if (!chrome) throw new Error(`no ${options.browser} executable found`);

const geometryDir = path.join(ROOT, '..', 'vendor', 'GlobalSim', 'data', 'course_geometry');
const skills = path.join(ROOT, '..', 'globalsim', 'skills.json');
const train = path.join(ROOT, '..', 'globalsim-native', 'pgo', 'workload.train.json');
const holdout = path.join(ROOT, '..', 'globalsim-native', 'pgo', 'workload.holdout.json');
for (const file of [skills, train, holdout]) if (!fs.existsSync(file)) throw new Error(`missing ${file}`);

const page = `<!doctype html>
<meta charset="utf-8">
<title>wasm pgo bench</title>
<script type="module">
const worker = new Worker('/worker.mjs?rounds=${options.rounds}&seeds=${options.seeds}', { type: 'module' });
worker.onmessage = async (event) => {
  if (event.data.type === 'progress') console.log(event.data.text);
  else if (event.data.type === 'done') await fetch('/result', { method: 'POST', body: JSON.stringify(event.data.report) });
  else if (event.data.type === 'error') await fetch('/result', { method: 'POST', body: JSON.stringify({ error: event.data.error }) });
};
</script>`;

const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };
function sendFile(res, file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

let resolveResult;
const result = new Promise((resolve) => { resolveResult = resolve; });
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'POST' && url.pathname === '/result') {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      res.writeHead(200).end('ok');
      resolveResult(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    });
    return;
  }
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(page);
    return;
  }
  if (url.pathname === '/worker.mjs') return sendFile(res, path.join(HERE, 'bench-worker.mjs'));
  if (url.pathname === '/skills.json') return sendFile(res, skills);
  if (url.pathname === '/workload-train.json') return sendFile(res, train);
  if (url.pathname === '/workload-holdout.json') return sendFile(res, holdout);
  if (url.pathname.startsWith('/geometry/')) return sendFile(res, path.join(geometryDir, path.basename(url.pathname)));
  for (const [prefix, dir] of [['/pkg/plain/', options.plain], ['/pkg/pgo/', options.pgo]]) {
    if (url.pathname.startsWith(prefix)) {
      const file = path.resolve(dir, url.pathname.slice(prefix.length));
      if (file.startsWith(path.resolve(dir) + path.sep)) return sendFile(res, file);
    }
  }
  res.writeHead(404).end('not found');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wasm-pgo-browser-'));
const browser = spawn(chrome, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-sync',
  '--metrics-recording-only',
  '--mute-audio',
  `--user-data-dir=${profileDir}`,
  `http://127.0.0.1:${port}/`,
], { stdio: 'ignore' });

const timeout = new Promise((resolve) => setTimeout(() => resolve({ error: 'browser benchmark timed out' }), options.timeoutMinutes * 60 * 1000));
const report = await Promise.race([result, timeout]);
spawnSync('taskkill', ['/T', '/F', '/PID', String(browser.pid)], { stdio: 'ignore' });
server.close();

if (report.error) {
  console.error(`browser-bench: ${report.error}`);
  process.exit(1);
}
fs.mkdirSync(path.dirname(options.out), { recursive: true });
fs.writeFileSync(options.out, JSON.stringify({ browser: options.browser, plain: options.plain, pgo: options.pgo, ...report }, null, 2) + '\n');
await new Promise((resolve) => setTimeout(resolve, 1500));
try {
  fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
} catch (error) {
  console.warn(`browser profile dir left behind: ${profileDir} (${error.code})`);
}
console.log('case'.padEnd(24) + 'field'.padStart(6) + 'entry'.padStart(14) + 'plain ms'.padStart(10) + 'pgo ms'.padStart(9) + 'delta'.padStart(8) + 'noise'.padStart(7));
for (const row of report.cases) {
  console.log(row.case.padEnd(24) + String(row.fieldSize).padStart(6) + row.entry.padStart(14)
    + row.plainMs.toFixed(3).padStart(10) + row.pgoMs.toFixed(3).padStart(9)
    + `${row.deltaPct >= 0 ? '+' : ''}${row.deltaPct.toFixed(1)}%`.padStart(8)
    + `${row.noisePct >= 0 ? '+' : ''}${row.noisePct.toFixed(1)}%`.padStart(7));
}
console.log(`summary: trained ${report.summary.trainedDeltaPct}% (noise ${report.summary.trainedNoisePct}%), ` +
  `held-out ${report.summary.heldoutDeltaPct}% (noise ${report.summary.heldoutNoisePct}%), all ${report.summary.allDeltaPct}%`);
console.log(`report ${options.out}`);
process.exit(0);
