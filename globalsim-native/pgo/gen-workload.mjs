// Generate the deterministic PGO workloads for the native addon.
// The training split covers the sim server's work, the holdout split uses other
// courses, conditions and builds. Regenerate with `npm run pgo:workload`.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const ENGINE = path.join(ROOT, 'vendor', 'GlobalSim');

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');

const PRESETS = readJson(path.join(ROOT, 'umalator-global', 'v2', 'engines', 'globalsim', 'mob-presets.json'));
const CM = readJson(path.join(ROOT, 'umalator-global', 'v2', 'cm-presets.generated.json'));
const COURSES = readJson(path.join(ENGINE, 'data', 'course_data.json'));
const PROFILE = readJson(path.join(ROOT, 'umalator-global', 'v2', 'engines', 'globalsim', 'profile-v77.json'));

function skillTable() {
  const app = path.join(ROOT, 'globalsim', 'skills.json');
  if (fs.existsSync(app)) return { path: rel(app), table: readJson(app) };
  const frozen = path.join(ENGINE, 'bench', 'parity', 'tables', 'skills-merged.json');
  if (fs.existsSync(frozen)) return { path: rel(frozen), table: readJson(frozen) };
  throw new Error('no skill table: run node tools/globalsim-coverage.mjs --out globalsim/skills.json');
}

const SKILLS = skillTable();

const GROUNDS = ['Good', 'Yielding', 'Soft', 'Heavy'];
const WEATHERS = ['Sunny', 'Cloudy', 'Rainy', 'Snowy'];
const SEASONS = ['Spring', 'Summer', 'Autumn', 'Winter', 'Sakura'];
const STRATEGIES = ['Nige', 'Senkou', 'Sasi', 'Oikomi', 'Oonige'];
const APTITUDES = ['S', 'A', 'B'];

// Preset skills are coherent real loadouts. A sparse spread of the table adds
// ids outside them without inventing any.
const PRESET_SKILLS = [...new Set(Object.values(PRESETS).flatMap((preset) => preset.runners.flatMap((runner) => runner.skills)))].sort();
const TABLE_SKILLS = Object.keys(SKILLS.table).filter((id, index) => index % 53 === 0 && SKILLS.table[id].raceInactive !== true);
const SKILL_POOL = [...new Set([...PRESET_SKILLS, ...TABLE_SKILLS])].sort();

function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function pick(random, items) {
  return items[Math.floor(random() * items.length)];
}

function playerSkills(random, count) {
  const chosen = new Set();
  while (chosen.size < count) chosen.add(pick(random, SKILL_POOL));
  return [...chosen].sort((a, b) => Number(a) - Number(b));
}

function runnerFromPreset(runner, gate, copy) {
  const shift = copy * 15;
  const bump = (value) => Math.max(1, Math.min(2000, value + shift));
  return {
    speed: bump(runner.speed),
    stamina: bump(runner.stamina),
    power: bump(runner.power),
    guts: bump(runner.guts),
    wisdom: bump(runner.wisdom),
    strategy: runner.strategy,
    distanceAptitude: runner.distanceAptitude,
    surfaceAptitude: runner.surfaceAptitude,
    strategyAptitude: runner.strategyAptitude,
    mood: runner.mood,
    gateIndex: gate,
    skills: runner.skills.map((id) => ({ skillId: id, level: 1, isUnique: false })),
    fans: 160000,
    careerWins: 25,
  };
}

function playerRunner(variant, random, count) {
  const stats = [
    [1650, 1100, 1250, 850, 1250],
    [1450, 1350, 1200, 950, 1200],
    [1750, 900, 1150, 800, 1350],
    [1500, 1200, 1400, 1000, 1100],
    [1600, 1000, 1300, 900, 1300],
  ][variant % 5];
  return {
    speed: stats[0],
    stamina: stats[1],
    power: stats[2],
    guts: stats[3],
    wisdom: stats[4],
    strategy: STRATEGIES[variant % STRATEGIES.length],
    distanceAptitude: APTITUDES[variant % APTITUDES.length],
    surfaceAptitude: 'A',
    strategyAptitude: 'A',
    mood: 2,
    gateIndex: 0,
    skills: playerSkills(random, count).map((id) => ({ skillId: id, level: 1, isUnique: false })),
    fans: 160000,
    careerWins: 25,
  };
}

function mobField(presetKey, total, variant, random) {
  const preset = PRESETS[presetKey];
  const horses = [playerRunner(variant, random, 12 + (variant % 5))];
  for (let index = 0; index < total - 1; index += 1) {
    const source = preset.runners[index % preset.runners.length];
    horses.push(runnerFromPreset(source, index + 1, Math.floor(index / preset.runners.length)));
  }
  return horses;
}

function retailField(total, variant, random) {
  const horses = [playerRunner(variant, random, 16 + (variant % 5))];
  for (let index = 0; index < total - 1; index += 1) {
    horses.push({
      speed: 1200 + (index * 37) % 500,
      stamina: 900 + (index * 53) % 600,
      power: 1000 + (index * 29) % 500,
      guts: 700 + (index * 41) % 500,
      wisdom: 900 + (index * 31) % 500,
      strategy: STRATEGIES[index % STRATEGIES.length],
      distanceAptitude: APTITUDES[index % APTITUDES.length],
      surfaceAptitude: APTITUDES[(index + 1) % APTITUDES.length],
      strategyAptitude: 'A',
      mood: (index % 5) - 2,
      gateIndex: index + 1,
      skills: playerSkills(random, 8 + (index % 7)).map((id) => ({ skillId: id, level: 1, isUnique: false })),
      fans: 160000,
      careerWins: 25,
    });
  }
  return horses;
}

function coursePlan() {
  const byDistance = new Map();
  for (const [id, course] of Object.entries(COURSES)) {
    if (!byDistance.has(course.distance)) byDistance.set(course.distance, []);
    byDistance.get(course.distance).push(id);
  }
  const plan = [];
  for (const distance of [...byDistance.keys()].sort((a, b) => a - b)) {
    const ids = byDistance.get(distance).sort();
    const surface = plan.length % 2 === 0 ? 1 : 2;
    plan.push(ids.find((id) => COURSES[id].surface === surface) ?? ids[0]);
  }
  return plan;
}

function conditions(index, salt = 0) {
  return {
    groundCondition: GROUNDS[(index + salt) % GROUNDS.length],
    weather: WEATHERS[(index * 2 + salt) % WEATHERS.length],
    season: SEASONS[(index * 3 + salt) % SEASONS.length],
    time: 'midday',
    grade: 'g1',
  };
}

function cmConditions(entry) {
  return {
    groundCondition: GROUNDS[entry.ground - 1],
    weather: WEATHERS[entry.weather - 1],
    season: SEASONS[entry.season - 1],
    time: entry.time === 0 ? 'none' : ['morning', 'midday', 'evening', 'night'][entry.time - 1] ?? 'midday',
    grade: 'g1',
  };
}

function baseRequest(field, courseId, where, paired) {
  const { skillData, ...profile } = PROFILE;
  const request = {
    ...profile,
    seed: 1,
    courseId: Number(courseId),
    groundCondition: where.groundCondition,
    weather: where.weather,
    season: where.season,
    time: where.time,
    grade: where.grade,
    playerHorseIndex: 0,
    horses: field,
  };
  if (paired) request.pairedRandomStreams = true;
  return request;
}

function addFork(request, variant) {
  const owned = new Set(request.horses[0].skills.map((entry) => entry.skillId));
  const ghosts = SKILL_POOL.filter((id) => !owned.has(id)).slice(0, 2);
  request.pairedRandomStreams = true;
  request.ghostSkills = ghosts.map((id) => ({ skillId: id, level: 1 }));
  const plans = [
    { id: 'add', skills: [...owned, ghosts[0]] },
    { id: 'drop', skills: [...owned].slice(0, -1) },
    { id: 'swap', skills: [...owned].slice(0, -1).concat(ghosts[0]) },
  ].filter((plan) => plan.skills.length > 0);
  return {
    variants: plans.map((plan) => ({
      id: plan.id,
      skills: plan.skills.map((id) => ({ skillId: id, level: 1 })),
    })),
    gate: variant % 5 === 0 ? 3 : -1,
  };
}

function config(id, courseId, fieldSize, horses, where, seeds, entries, extra = {}) {
  const course = COURSES[String(courseId)];
  if (!course) throw new Error(`course ${courseId} missing from course_data.json`);
  const item = {
    id,
    courseId: Number(courseId),
    distance: course.distance,
    surface: course.surface,
    fieldSize,
    seeds,
    entries,
    request: baseRequest(horses, courseId, where, extra.paired === true),
  };
  if (extra.forkVariant != null) item.fork = addFork(item.request, extra.forkVariant);
  if (extra.trackSkillId) item.trackSkillId = extra.trackSkillId;
  if (extra.secondPlayerIndex != null) item.secondPlayerIndex = extra.secondPlayerIndex;
  return item;
}

function training() {
  const random = rng(20261210);
  const plan = coursePlan();
  const usedCourses = new Set();
  const requests = [];
  plan.forEach((courseId, index) => {
    usedCourses.add(courseId);
    const variant = index % 5;
    const where = conditions(index);
    const horses = mobField('default', 9, variant, random);
    const entries = index === 5 ? ['fork'] : ['run_compact', 'run_compact_field', 'run_compact_gated'];
    if (index !== 5 && index % 4 === 0) entries.push('run');
    requests.push(config(`distance-${COURSES[courseId].distance}-${COURSES[courseId].surface === 1 ? 'turf' : 'dirt'}`,
      courseId, 9, horses, where,
      [1400000000 + index * 31, 1400000001 + index * 31, 1400000002 + index * 31,
        1400000003 + index * 31, 1400000004 + index * 31],
      entries,
      { paired: true, forkVariant: index === 5 ? variant : undefined,
        trackSkillId: index % 3 === 0 ? horses[0].skills[0].skillId : undefined,
        secondPlayerIndex: index % 5 === 0 ? 1 : undefined }));
  });

  const big = [
    ['field-12-1600', '10602', 12, 0, { groundCondition: 'Yielding', weather: 'Cloudy', season: 'Summer' }],
    ['field-18-2000', '10905', 18, 1, { groundCondition: 'Good', weather: 'Sunny', season: 'Spring' }],
    ['field-12-1200-dirt', '11101', 12, 2, { groundCondition: 'Heavy', weather: 'Snowy', season: 'Winter' }],
    ['field-18-2400-dirt', '10510', 18, 3, { groundCondition: 'Soft', weather: 'Rainy', season: 'Sakura' }],
  ];
  big.forEach(([id, courseId, total, variant, where], index) => {
    usedCourses.add(courseId);
    const horses = retailField(total, variant, random);
    const entries = ['run_compact', 'run_compact_field', 'run_compact_gated'];
    if (index % 2 === 1) entries.push('run');
    requests.push(config(id, courseId, total, horses, { ...where, time: 'midday', grade: 'g1' },
      [1400000200 + index * 17, 1400000201 + index * 17, 1400000202 + index * 17],
      entries, { paired: index % 2 === 0, secondPlayerIndex: 6 }));
  });

  const bare = mobField('bare', 9, 4, random);
  requests.push(config('mob-bare-2500', '10506', 9, bare,
    { groundCondition: 'Good', weather: 'Sunny', season: 'Spring', time: 'midday', grade: 'g1' },
    [1400000300, 1400000301, 1400000302, 1400000303, 1400000304],
    ['run_compact', 'run_compact_field', 'run_compact_gated'], { paired: true }));
  usedCourses.add('10506');

  const CM_IDS = [1, 7, 12, 17, 19, 24];
  CM_IDS.forEach((cmId, index) => {
    const entry = CM.find((item) => item.id === cmId);
    if (!entry) throw new Error(`CM preset ${cmId} missing`);
    usedCourses.add(String(entry.courseId));
    const variant = (index + 2) % 5;
    const horses = mobField(index % 2 === 0 ? 'default' : 'bare', 9, variant, random);
    const entries = index === 1 ? ['fork'] : ['run_compact', 'run_compact_field', 'run_compact_gated'];
    requests.push(config(`cm-${cmId}-${entry.courseId}`, entry.courseId, 9, horses, cmConditions(entry),
      [1400000400 + index * 13, 1400000401 + index * 13, 1400000402 + index * 13,
        1400000403 + index * 13, 1400000404 + index * 13],
      entries,
      { paired: true, forkVariant: index === 1 ? variant : undefined,
        trackSkillId: horses[0].skills[0].skillId,
        secondPlayerIndex: index === 2 ? 1 : undefined }));
  });
  return { requests, usedCourses };
}

function holdout(usedCourses) {
  const random = rng(20261211);
  const available = Object.keys(COURSES).sort().filter((id) => !usedCourses.has(id));
  const picks = [];
  for (let index = 0; index < available.length && picks.length < 8; index += 7) picks.push(available[index]);
  const requests = [];
  picks.forEach((courseId, index) => {
    const total = index === 2 ? 12 : index === 5 ? 18 : 9;
    const variant = (index + 3) % 5;
    const horses = total > 9 ? retailField(total, variant + 1, random) : mobField('default', total, variant, random);
    const where = conditions(index + 2, 1);
    const entries = index === 1 ? ['fork'] : ['run_compact', 'run_compact_field', 'run_compact_gated'];
    if (index === 0) entries.push('run');
    requests.push(config(`holdout-${index}-${COURSES[courseId].distance}-${COURSES[courseId].surface === 1 ? 'turf' : 'dirt'}`,
      courseId, total, horses, where,
      [1405000000 + index * 19, 1405000001 + index * 19, 1405000002 + index * 19],
      entries, { paired: true, forkVariant: index === 1 ? variant : undefined,
        secondPlayerIndex: index % 2 === 0 ? 1 : undefined }));
  });

  const CM_IDS = [2, 3, 4, 5, 6];
  CM_IDS.forEach((cmId, index) => {
    const entry = CM.find((item) => item.id === cmId);
    if (!entry) throw new Error(`CM preset ${cmId} missing`);
    const horses = mobField(index % 2 === 0 ? 'default' : 'bare', 9, (index + 1) % 5, random);
    const where = cmConditions(entry);
    const entries = index === 3 ? ['fork'] : ['run_compact', 'run_compact_field', 'run_compact_gated'];
    requests.push(config(`holdout-cm-${cmId}-${entry.courseId}`, entry.courseId, 9, horses, where,
      [1405000200 + index * 23, 1405000201 + index * 23, 1405000202 + index * 23],
      entries,
      { paired: true, forkVariant: index === 3 ? index : undefined }));
  });

  const bigHorses = retailField(18, 2, random);
  requests.push(config('holdout-field-18-2400', '11203', 18, bigHorses,
    { groundCondition: 'Soft', weather: 'Cloudy', season: 'Autumn', time: 'evening', grade: 'g2' },
    [1405000400, 1405000401, 1405000402],
    ['run_compact', 'run_compact_field', 'run_compact_gated', 'run'], { paired: true }));
  return requests;
}

function writeSplit(name, requests) {
  const body = {
    schema: 1,
    generator: 'globalsim-native/pgo/gen-workload.mjs',
    skillTable: SKILLS.path,
    split: name,
    requests,
  };
  const text = JSON.stringify(body, null, 2) + '\n';
  fs.writeFileSync(path.join(HERE, `workload.${name}.json`), text);
  const fields = [...new Set(requests.map((item) => item.fieldSize))].sort((a, b) => a - b);
  const distances = [...new Set(requests.map((item) => item.distance))].sort((a, b) => a - b);
  const forks = requests.filter((item) => item.fork).length;
  const races = requests.reduce((total, item) => total + item.seeds.length, 0);
  console.log(`${name}: ${requests.length} requests, ${races} seed-races, fields ${fields.join('/')}, ` +
    `${distances.length} distances, ${forks} fork cases, ${Buffer.byteLength(text)} bytes, ` +
    `sha256 ${crypto.createHash('sha256').update(text).digest('hex')}`);
}

const train = training();
writeSplit('train', train.requests);
writeSplit('holdout', holdout(train.usedCourses));
