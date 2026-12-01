#!/usr/bin/env node
/**
 * Bring the site's skill and uma data up to the live Global client.
 *
 * The game keeps its own master.mdb current on every patch. This copies it into
 * docs/master.mdb, merges the live skills' definitions into skill_data.json
 * (tools/skill-drift.ts --fix: JP-only entries and the 1.2 scenario patch are
 * kept), rebuilds the engine's skill supplement (tools/globalsim-supplement.mjs), and
 * runs umalator-global/build.mjs, which regenerates not-in-game.json,
 * the umas.json and skillnames.json names, the career files and the CM dates from
 * it. Then the data tests run.
 *
 *   node tools/update-game-data.mjs [--mdb <path>] [--force] [--commit]
 *
 *   --mdb     the game's master.mdb (default: env UMA_MASTER_MDB, else the Steam install)
 *   --force   run even when docs/master.mdb already matches the game's
 *   --commit  put the result on a branch data/game-<date>-<hash> made from master, and
 *             leave this checkout as it was. For the scheduled run: the checkout's data
 *             files must match master's, and an mdb that already has a branch is skipped.
 *
 * Never pushes. Exit code 0 when up to date or updated, 1 on a failed step.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS_MDB = path.join(ROOT, 'docs', 'master.mdb');
const STEAM_MDB = 'C:/Program Files (x86)/Steam/steamapps/common/UmamusumePrettyDerby/UmamusumePrettyDerby_Data/Persistent/master/master.mdb';
const BASE = 'master';

// Every tracked file this update may change.
const DATA_FILES = [
	'docs/master.mdb',
	'umalator-global/skill_data.json',
	'umalator-global/skillnames.json',
	'umalator-global/umas.json',
	'umalator-global/not-in-game.json',
	'umalator-global/career-unbuyable.json',
	'umalator-global/career-card-skills.json',
	'umalator-global/evolved-skills.json',
	'umalator-global/v2/cm-presets.generated.json',
	'globalsim/skills-supplement.json',
];

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const force = flag('--force');
const commit = flag('--commit');
const gameMdb = path.resolve(opt('--mdb') ?? process.env.UMA_MASTER_MDB ?? STEAM_MDB);

const log = msg => console.log(`[data:update] ${msg}`);
const fail = msg => { console.error(`[data:update] ${msg}`); process.exit(1); };

const git = (gitArgs, env) => execFileSync('git', ['-c', 'safe.directory=*', ...gitArgs], {
	cwd: ROOT, encoding: 'utf-8', env: env ? { ...process.env, ...env } : process.env,
}).trim();

const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function run(label, cmd, cmdArgs, cwd = ROOT) {
	log(label);
	// shell: npm and npx are .cmd files on Windows.
	const r = spawnSync(cmd, cmdArgs, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
	if (r.status !== 0) fail(`${label} failed (exit ${r.status})`);
}

if (!fs.existsSync(gameMdb)) fail(`game master.mdb not found at ${gameMdb}. Pass --mdb <path> or set UMA_MASTER_MDB.`);

const gameHash = sha256(gameMdb);
const branch = `data/game-${new Date(fs.statSync(gameMdb).mtime).toISOString().slice(0, 10)}-${gameHash.slice(0, 8)}`;

if (commit) {
	if (git(['branch', '--list', branch])) {
		log(`${branch} already holds this game DB, nothing to do`);
		process.exit(0);
	}
	const masterMdb = git(['rev-parse', `${BASE}:docs/master.mdb`]);
	if (git(['hash-object', gameMdb]) === masterMdb && !force) {
		log(`${BASE} already has this game DB, nothing to do`);
		process.exit(0);
	}
	// The update starts from the checkout's files, so they must be master's.
	const differing = DATA_FILES.filter(f => git(['hash-object', f]) !== git(['rev-parse', `${BASE}:${f}`]));
	if (differing.length) fail(`--commit needs these files to match ${BASE} first:\n  ${differing.join('\n  ')}`);
} else if (fs.existsSync(DOCS_MDB) && sha256(DOCS_MDB) === gameHash && !force) {
	log('docs/master.mdb already matches the game, nothing to do (--force to rebuild anyway)');
	process.exit(0);
}

log(`copying ${gameMdb} (${fs.statSync(gameMdb).mtime.toISOString()}) to docs/master.mdb`);
fs.copyFileSync(gameMdb, DOCS_MDB);

run('merging live skill definitions into skill_data.json', 'npm', ['run', '-s', 'check:skill-drift', '--', '--fix']);
run('rebuilding the engine skill supplement', 'node', ['tools/globalsim-supplement.mjs']);
// build.mjs resolves its entry points against its own folder.
run('regenerating the data files (umalator-global/build.mjs)', 'node', ['build.mjs'], path.join(ROOT, 'umalator-global'));
run('data tests', 'npm', ['run', '-s', 'test:skill-drift']);
run('career import tests', 'npm', ['run', '-s', 'test:career-import']);

const changed = DATA_FILES.filter(f => git(['status', '--porcelain', '--', f]));
if (!changed.length) {
	log('the data files did not change');
	process.exit(0);
}
log(`changed: ${changed.join(', ')}`);

if (!commit) {
	log('done. Review with git diff, then commit.');
	process.exit(0);
}

// Commit onto a new branch through a scratch index, so HEAD, the checkout's own
// index and its branch are never touched, then put the checkout's files back.
const index = path.join(os.tmpdir(), `uma-data-index-${process.pid}`);
try {
	const env = { GIT_INDEX_FILE: index };
	git(['read-tree', BASE], env);
	git(['add', '--', ...changed], env);
	const tree = git(['write-tree'], env);
	const message = `data: update to the Global client's master.mdb\n\n`
		+ `Game DB ${gameHash.slice(0, 12)}, modified ${fs.statSync(gameMdb).mtime.toISOString()}.\n`
		+ `Made by tools/update-game-data.mjs.`;
	const sha = git(['commit-tree', tree, '-p', BASE, '-m', message]);
	git(['branch', branch, sha]);
	log(`committed ${sha.slice(0, 10)} to ${branch} (not pushed). Merge it into ${BASE} to deploy.`);
} finally {
	fs.rmSync(index, { force: true });
}
// --worktree only, so the checkout's own index is left as it was.
git(['restore', '--worktree', `--source=${BASE}`, '--', ...changed]);
log('restored the checkout\'s data files to master\'s');
