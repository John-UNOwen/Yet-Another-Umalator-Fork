/**
 * Yet Another Umalator v2 - Modern Uma Musume Race Simulator
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 */

declare const CC_DEV: boolean;

import { h, render, Fragment } from "preact";
import { createPortal } from "preact/compat";
import {
  useState,
  useCallback,
  useEffect,
  useRef,
  useMemo,
} from "preact/hooks";
import { IntlProvider } from "preact-i18n";

// Simulation utilities
import {
  convertUmaStateForWorker,
} from "./simulation-utils";
import { Grade } from "../../uma-skill-tools/RaceParameters";

// Skill chart utilities
import {
  applyExclusions,
  getBaseSkillsToTest,
  partitionPool,
  type PoolExclusion,
  type PoolSplit,
  withHintLevel,
} from "./skill-chart-utils";

import { RaceTrack, RegionDisplayType } from "../../components/RaceTrack";
import { Language } from "../../components/Language";
import { BASE_PATH } from "../../components/base-path";
import {
  CustomSelect,
  Dropdown,
  Button,
  Tooltip,
  HelpTip,
  Input,
  NumberInput,
  SegmentedControl,
  Settings,
  Play,
  GitCompare,
  Zap,
  X,
  ArrowLeftRight,
  Link,
} from "./components";
import { NotificationBanner } from "./components/NotificationBanner";
import { UndoNoticeHost, showUndoNotice, UNDO_NOTICE_MS } from "./components/UndoNotice";
import { themePortalRoot } from "./components/portal-root";
import { useEscapeDismiss } from "./escape-dismiss";
import { ResetDismissedButton } from "./components/ResetDismissedButton";
import { ConfirmDialog, useConfirmPrompt } from "./components/ConfirmDialog";
import { dismissPrompt, isDismissed, subscribeDismissed } from "./dismissed-prompts";
import { UmaBrief } from "./uma-brief";
import { revealOnce } from "./run-view";
import {
  MessageSquare,
  Minus,
  Plus,
  LayoutGrid,
  Copy,
  Wand2,
  UserPen,
  Users,
  Square,
} from "lucide-react";
import { V2TrackSelect } from "./track-select";
import { CompactConditions, ConditionGroups, GlobalsimFieldControls } from "./conditions";
import { presets, visiblePresets, presetLabel, DEFAULT_PRESET, EventType } from "./presets";
import { V2UmaPanel, UmaState, defaultUmaState } from "./uma-panel";
import { TraineesTab } from "./trainees-tab";
import { UmasHub, UmasView } from "./umas-hub";
import { UmasTab, UmasTabState, initialUmasTabState } from "./roster/umas-tab";
import { V2ResultsPane, CompareResults, RaceSnapshot } from "./results-pane";
import { VelocityOverlay } from "./velocity-overlay";
import { SkillZoneOverlay, SkillTrackKey, CompareTrackKey } from "./skill-zone-view";
import { summarizeSpans } from "./skill-zone";
import { SkillChartPane } from "./skill-chart-pane";
import { mergeChartResults } from "./skill-chart-rows";
import type { SkillChartResult } from "./skill-chart-types";
import { OptimizerPane, OptimizerControl } from "./optimizer-pane";
import {
  clearCareerHints,
  editHintsFor,
  encodeHintSets,
  hintsFor,
  loadHintSets,
  loadOptimizerRecord,
  parseHintSets,
  saveHintSetsMerged,
  setCareerHints,
  type HintSets,
  type StoredCareer,
} from "./optimizer-store";
import { PoolExclusionList } from "./pool-exclusions";
import { mergeCareerUma, type CareerImport, type CourseAptitudeFix } from "./career-import";
import { CareerCourseFix } from "./career-course-fix";
import { leftOutSentence } from "./left-out";
import { FeedbackDrawer } from "./feedback-drawer";
import { SimulationSettings, SimCommonControls, SimAdvancedControls } from "./sim-settings";
import { loadGlobalsimSkillTable } from "./engines/globalsim/skills";
import { loadGlobalsimCourseIds } from "./engines/globalsim/courses";
import { runGlobalsimCompare } from "./engines/globalsim/compare";
import {
  CHART_DEFAULT_SEEDS,
  CHART_FAST_SEEDS,
  CHART_MAX_SEEDS,
  CHART_ROUND1_SEEDS,
  chartSamplePlan,
  resolveChartSeedCount,
  runGlobalsimSkillChart,
  withSkillSwappedIn,
} from "./engines/globalsim/chart";
import { isEvolvedSkill } from "./evolved-skills";
import { useUpdateCheck, UpdateBanner } from "./update-check";
import {
  applyCourseGradesToOpened,
  applyFastLearnerToOpened,
  compareResultsStale,
  compareRunKey,
  mobPresetKey,
  stripFastLearner,
  stripForcedSkillPositions,
  withCourseGrades,
  withFastLearner,
} from "./run-setup";

// Races behind one skill row's track view: enough for stable min/max/mean
// traces, few enough that a row click answers in about a second.
const SKILL_TRACK_SAMPLES = 50;
const INTRO_PROMPT_ID = 'welcome-intro';
type RunKind = 'optimizer' | 'compare' | 'skill' | 'team';
const RUN_KIND_META: Record<RunKind, { id: string; title: string; kept: string; label: string; stopped: string }> = {
  optimizer: { id: "stop-optimizer", title: "Stop the optimizer?", kept: "builds", label: "Optimizer", stopped: "Optimizer stopped" },
  compare: { id: "stop-compare", title: "Stop Compare?", kept: "results", label: "Compare", stopped: "Compare stopped" },
  skill: { id: "stop-skill-chart", title: "Stop the skill chart?", kept: "results", label: "Skill chart", stopped: "Skill chart stopped" },
  team: { id: "stop-team", title: "Stop the team run?", kept: "results", label: "Team", stopped: "Team run stopped" },
};
function runRevealSelector(kind: RunKind): string {
  if (kind === "compare") return ".v2-results-pane, .v2-results-empty";
  if (kind === "skill") return ".v2-skill-chart-wrapper, .v2-skill-chart-table, .v2-skill-chart-empty";
  if (kind === "team") return ".v2-team-results";
  return ".v2-opt-progress, .v2-opt-results, .v2-opt-empty .v2-results-placeholder, .v2-opt-empty";
}
function visibleElement(selector: string): Element | null {
  for (const el of Array.from(document.querySelectorAll(selector))) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }
  return null;
}

// Kept per browser, so a share link never carries a slow race count to whoever opens it.
const CHART_RACES_KEY = "umalator_v2_chart_races";
const CHART_RACE_PICKS: { value: number; label: string; title: string }[] = [
  { value: CHART_FAST_SEEDS, label: `Fast ${CHART_FAST_SEEDS}`, title: "Quickest, least precise" },
  { value: CHART_DEFAULT_SEEDS, label: `Default ${CHART_DEFAULT_SEEDS}`, title: "The default" },
  { value: 500, label: "Balanced 500", title: "More precise than Default, slower run" },
  { value: CHART_MAX_SEEDS, label: "Precise 1,000", title: "Most precise, slowest run" },
];
function loadChartRaces(): number {
  try {
    const raw = localStorage.getItem(CHART_RACES_KEY);
    if (raw === null || raw.trim() === "") return CHART_DEFAULT_SEEDS;
    const n = Number(raw);
    return Number.isFinite(n) ? resolveChartSeedCount(n) : CHART_DEFAULT_SEEDS;
  } catch {
    return CHART_DEFAULT_SEEDS;
  }
}
function saveChartRaces(races: number) {
  try {
    localStorage.setItem(CHART_RACES_KEY, String(races));
  } catch {
    /* storage disabled: the choice lasts for this session */
  }
}
function chartRacesHelp(races: number): string {
  if (races <= CHART_FAST_SEEDS) {
    return races === 1
      ? "Every skill gets 1 race."
      : `Every skill gets all ${races.toLocaleString("en-US")} races.`;
  }
  return `${CHART_ROUND1_SEEDS} races per skill, up to ${races.toLocaleString("en-US")} for promising ones.`;
}

// Full names for the position-keep labels drawn over the track.
const POS_KEEP_TITLES: Record<string, string> = {
  PU: "Pace Up",
  PDM: "Pace Down",
  SU: "Speed Up",
  O: "Overtake",
};
import {
  resolveThreadCount,
  serverAwareThreadCount,
  loadThreadsOption,
  saveThreadsOption,
  setGpuCostModel,
  type ThreadsOption,
  type WorkerFactory,
} from "./engines/globalsim/pool";
import {
  SimWorker,
  pingSimServer,
  simAccessState,
  needsGestureFor,
  loadSimServerUrl, SIMSERVER_DEFAULT_URL,
  loadSimServerToken,
  saveSimServerSettings,
  simGpuFactory,
  simSessionFactory,
  browserWorkerFactory,
} from "./engines/globalsim/simLink";
import type { SimAccess } from "./engines/globalsim/simLink";
import type { GpuVerdict, LastJob } from "./engines/globalsim/lanePlan";
import { HorseState } from "../../components/HorseDefTypes";
import { fromJS, Map as ImmMap } from "immutable";
import mobPresets from "./engines/globalsim/mob-presets.json";
import { TeamModal } from "./team-modal";
import { runGlobalsimLeague } from "./engines/globalsim/league-run";
import type { LeagueResults } from "./engines/globalsim/league-run";
import {
  TeamFormat, TeamRunRecord, TeamRunSetup, DEFAULT_TEAM_FORMAT, RACES_PER_LINEUP_DEFAULT,
  RACES_PER_LINEUP_MAX, RACES_PER_LINEUP_MIN, clampRacesPerLineup, setRunnersPerTeam,
  setTeamsPerRace, teamSizeProblem, tickLimitProblem, runProblem, teamRunChanges, teamResultsKey,
} from "./engines/globalsim/league";
import {
  LeagueTeam, loadLeagueTeams, saveLeagueTeams, makeLeagueTeam, padTeamTo, leagueTeamData,
  mergeSharedTeams, leagueTeamsFromField, planTeamsFromField, leagueFieldTeamNames,
  leagueTeamsFromTaggedField, leagueTeamNamesFor, migrateCompareTeamLayout, restoreImportTicks, tickedInOrder,
  LEAGUE_STORAGE_KEY,
} from "./league-teams";
import { TeamPane } from "./team-pane";
import { RaceImportModal, RaceTeamChoice } from "./race-import-modal";
import {
  TeamPreset, loadTeamPresets, saveTeamPresets, isTeamId, teamFieldId, teamToMobPreset,
  parseTeamData, sameField, newTeamId, uniqueName, isBuiltinField, fieldGate, TEAM_STORAGE_KEY,
  MAX_NAME, mobRunnerToUma,
} from "./team-presets";
import type { CompareRoster } from "./compare-details";
import { MobileNav, MobileView } from "./mobile-nav";
import {
  loadSession,
  saveSession,
  loadPreferences,
  savePreferences,
  copyShareableUrl,
  deserializeStateFromHash,
  canReadCompressedLinks,
  validateAndParseUmaJson,
  parseSessionValue,
  SESSION_KEY,
  COLOR_PALETTES,
  type ColorPalette,
  type ShareableState,
  type SessionState,
} from "./storage";
import {
  backupForLink,
  savePreviousSetup,
  loadPreviousSetup,
  clearPreviousSetup,
  rememberLinkLeft,
  setupEqual,
  isUntouchedDefault,
  type SetupSnapshot,
} from "./previous-setup";
import { mergeListsById, mergeSession, sameSession } from "./session-sync";
import { isShareText } from "./share-link-codec";
import courseData from "../course_data.json";
import skilldata from "../skill_data.json";
import notInGame from "../not-in-game.json";
import { skillDisplayName } from "./skill-name";
import skillmeta from "../../skill_meta.json";
import "./v2.css";

// Discord webhook for feedback submissions - configure via VITE_DISCORD_WEBHOOK environment variable
const DISCORD_FEEDBACK_WEBHOOK = import.meta.env.VITE_DISCORD_WEBHOOK || '';

// Feedback drawer feature flag. Defaults to enabled. Set VITE_ENABLE_FEEDBACK=false in
// .env.local (or the build environment) to hide the drawer + floating toggle entirely.
// Also auto-hides when no webhook URL is configured — submission would fail anyway.
const FEEDBACK_ENABLED =
  import.meta.env.VITE_ENABLE_FEEDBACK !== 'false' &&
  DISCORD_FEEDBACK_WEBHOOK !== '';

const KNOWN_SKILL_IDS = new Set(Object.keys(skillmeta));

/**
 * Detect if a glyph renders as a "tofu" missing glyph rectangle.
 * Compares the rendered character against a known missing codepoint.
 */
function hasGlyph(char: string): boolean {
  if (typeof document === "undefined") return true; // SSR fallback

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return true;

  canvas.width = 50;
  canvas.height = 50;
  ctx.font = "32px sans-serif";
  ctx.textBaseline = "middle";

  // Render the test character
  ctx.clearRect(0, 0, 50, 50);
  ctx.fillText(char, 0, 25);
  const testData = ctx.getImageData(0, 0, 50, 50).data;

  // Render a known missing glyph (private use area character)
  ctx.clearRect(0, 0, 50, 50);
  ctx.fillText("\uFFFF", 0, 25);
  const missingData = ctx.getImageData(0, 0, 50, 50).data;

  // Compare pixel data - if they match, the glyph is missing
  let matchCount = 0;
  let totalPixels = 0;
  for (let i = 0; i < testData.length; i += 4) {
    if (testData[i + 3] > 0 || missingData[i + 3] > 0) {
      totalPixels++;
      if (
        Math.abs(testData[i] - missingData[i]) < 10 &&
        Math.abs(testData[i + 1] - missingData[i + 1]) < 10 &&
        Math.abs(testData[i + 2] - missingData[i + 2]) < 10 &&
        Math.abs(testData[i + 3] - missingData[i + 3]) < 10
      ) {
        matchCount++;
      }
    }
  }

  // If >90% similar to missing glyph, consider it unsupported
  return totalPixels === 0 || matchCount / totalPixels < 0.9;
}

// Corner arrow with fallback: ⮌ (U+2B8C) -> ↩ (U+21A9)
const CORNER_ARROW = hasGlyph("⮌") ? "⮌" : "↩";

// Single source for the skill-table load-failure notice: the table effect
// raises it when its retries are exhausted, and both run handlers refuse to
// start a run with the same message. All GlobalSim failure messages (this one
// included) surface in the shared results-area error block (globalsimError).
const GLOBALSIM_TABLE_FAIL_MSG =
  "Skill data didn't load. Reload the page.";
// A local build without /globalsim/courses.json also lands here: run `node umalator-global/build.mjs`.
const COURSE_TABLE_FAIL_MSG = "Course data didn't load. Reload the page.";

// Minimal strings for RaceTrack
const STRINGS = {
  racetrack: {
    thresholds: "Stat thresholds: ",
    none: "​",
    inner: " (inner)",
    outer: " (outer)",
    outin: " (outer→inner)",
    orientation: ["", "(clockwise)", "(counterclockwise)", "", "(straight)"],
    turf: "Turf",
    dirt: "Dirt",
    straight: "Straight →",
    corner: `Corner ${CORNER_ARROW}{{n}}`,
    uphill: "Uphill ↗",
    downhill: "Downhill ↘",
    phase0: "Opening leg",
    phase1: "Middle leg",
    phase2: "Final leg",
    phase3: "Last spurt",
    short: {
      straight: "→",
      corner: `${CORNER_ARROW}{{n}}`,
      uphill: "↗",
      downhill: "↘",
    },
  },
  tracknames: {},
  coursedesc: {
    one: "{{distance}}m{{inout}}",
    many: "{{surface}} {{distance}}m{{inout}}",
  },
  ui: {
    stats: ["None", "Speed", "Stamina", "Power", "Guts", "Wit"],
    joiner: ", ",
  },
};

import tracknames from "../../uma-skill-tools/data/tracknames.json";
import { initAnalytics, setRunContext, track } from "./analytics";
Object.keys(tracknames).forEach(
  (k) => (STRINGS["tracknames"][k] = tracknames[k][1]),
);

const dateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });

// "sage-green" -> "Sage Green", for the accent swatches' names.
const paletteName = (palette: string) =>
  palette.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");

function MaintenanceTime() {
  const start = new Date('2026-03-03T07:00:00Z');
  const end = new Date('2026-03-03T09:00:00Z');
  return <>{timeFmt.format(start)} – {timeFmt.format(end)}, {dateFmt.format(start)}</>;
}

/** Map of groupId -> skillId for the skills a build already has. */
function ownedByGroupOf(skills: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const skillId of skills) {
    const groupId = (skillmeta as Record<string, { groupId?: string }>)[skillId]?.groupId;
    if (groupId) map.set(groupId, skillId);
  }
  return map;
}

/** A fresh generic runner for a new or padded Team mode team. */
const TEAM_STARTER_STYLES: UmaState["strategy"][] = ["Nige", "Senkou", "Sasi", "Oikomi", "Oonige"];
function starterTeamRunner(i: number): UmaState {
  return { ...defaultUmaState, strategy: TEAM_STARTER_STYLES[i % TEAM_STARTER_STYLES.length], forcedSkillPositions: {} };
}

/** Dragging a skill on the track only moves where it fires, so it stays the same build. */
function sameBuild(a: UmaState, b: UmaState): boolean {
  const key = (u: UmaState) => JSON.stringify({ ...u, forcedSkillPositions: null });
  return a === b || key(a) === key(b);
}

function sameHintMap(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, level] of a) if (b.get(id) !== level) return false;
  return true;
}

function sameHintSets(a: HintSets, b: HintSets): boolean {
  return sameHintMap(a.own, b.own)
    && (a.career?.outfitId ?? "") === (b.career?.outfitId ?? "")
    && sameHintMap(a.career?.hints ?? new Map(), b.career?.hints ?? new Map());
}

function hintSetsHaveHints(sets: HintSets): boolean {
  return sets.own.size > 0 || (sets.career?.hints.size ?? 0) > 0;
}

function App() {
  // Load saved state on mount. The lazy useState reads storage once: a
  // useRef(loadSession()) argument ran on every render, streamed paints too.
  const [savedSessionValue] = useState(loadSession);
  const [savedPrefsValue] = useState(loadPreferences);
  // Version 1 hint records need the saved career to tell career hints from own.
  const [savedOptimizerValue] = useState(() => loadOptimizerRecord(undefined, KNOWN_SKILL_IDS));
  const savedSession = useRef(savedSessionValue);
  const savedPrefs = useRef(savedPrefsValue);
  const savedField = savedSessionValue?.field ?? {};
  const { ask: askConfirm, dialog: confirmDialog } = useConfirmPrompt();

  // Course and conditions
  const [courseId, setCourseId] = useState(
    savedSession.current?.courseId ?? DEFAULT_PRESET.courseId,
  );
  // A saved null is Custom (no preset), kept as null: `??` turned it into the
  // current Champions Meeting, whose course was not the one loaded.
  const [selectedPresetId, setSelectedPresetId] = useState<number | null>(
    savedSession.current
      ? savedSession.current.selectedPresetId
      : DEFAULT_PRESET.id,
  );
  const [ground, setGround] = useState(
    savedSession.current?.ground ?? DEFAULT_PRESET.ground,
  );
  const [weather, setWeather] = useState(
    savedSession.current?.weather ?? DEFAULT_PRESET.weather,
  );
  const [season, setSeason] = useState(
    savedSession.current?.season ?? DEFAULT_PRESET.season,
  );
  const [time, setTime] = useState(
    savedSession.current?.time ?? DEFAULT_PRESET.time,
  );

  // Preferences (persisted separately)
  const [darkMode, setDarkMode] = useState(savedPrefs.current.darkMode);
  // Glassmorphic surfaces. Orthogonal to darkMode: composes with both modes and all 6 accents.
  const [glassMode, setGlassMode] = useState(savedPrefs.current.glassMode);
  const [colorPalette, setColorPalette] = useState<ColorPalette>(
    savedPrefs.current.colorPalette,
  );
  const [uiScale, setUiScale] = useState(savedPrefs.current.uiScale);

  // Easter egg: "STILL" triggers yandere mode (dev only)
  const [yandereMode, setYandereMode] = useState(false);

  // Simulation settings
  const [samples, setSamples] = useState(savedSession.current?.samples ?? 500);
  const [mode, setMode] = useState<"compare" | "skill" | "optimizer" | "team">(
    savedSession.current?.mode ?? "compare",
  );
  // Set on the first render in Optimizer mode and never cleared: from then on
  // the pane stays mounted (hidden in the other modes), so a mode switch keeps
  // its results, pool choices and settings.
  const optimizerVisited = useRef(false);
  if (mode === "optimizer") optimizerVisited.current = true;
  // The seed survives a reload with the rest of the session, so F5 repeats
  // the same races. A first visit draws one.
  const [seed, setSeed] = useState(() =>
    savedField.seed ?? Math.floor(Math.random() * 0xffffffff),
  );
  // Only a seed the user chose is part of the session. Auto-reroll draws stay local to this tab.
  const [sessionSeed, setSessionSeed] = useState(seed);
  const setSeedManual = useCallback((value: number) => {
    setSeed(value);
    setSessionSeed(value);
  }, []);
  const initialSeedRef = useRef(seed);
  // GlobalSim (wasm) is the only engine: compare AND the skill chart run the
  // full-field engine via engines/globalsim/pool.ts. The classic TS engine and
  // the v1/v2/GlobalSim selector were removed; the HP/stamina calculator that
  // only ever ran on classic was dropped with them.
  // Active GlobalSim skill table (keys of globalsim/skills.json, fetched once when
  // GlobalSim mode is enabled; null = classic behavior until it arrives).
  const [globalsimSkillIds, setGlobalsimSkillIds] = useState<Set<string> | null>(null);
  // Full merged table (engine skillData) — injected into workers once per run
  // so batch-1 supplement skills initialize in the engine (see skills.ts).
  const [globalsimSkillTable, setGlobalsimSkillTable] = useState<Record<string, unknown> | null>(null);
  const [globalsimUncoveredCount, setGlobalsimUncoveredCount] = useState<number | null>(null);
  // Skills removed from imported/loaded builds while in GlobalSim mode (inline note).
  const [globalsimDropped, setGlobalsimDropped] = useState(0);
  // True once the GlobalSim skill-table fetch failed even after its in-module
  // retries. Without the table every coverage gate is off (the adapter skips
  // its unknown-skill check and supplement-id jobs all fail), so runs are
  // refused and a persistent notice points at a reload.
  const [globalsimTableFailed, setGlobalsimTableFailed] = useState(false);
  // Visible surface for every GlobalSim runtime failure (failed asset fetch,
  // adapter buildErrors rejection, 'produced no results', wasm load) — set by
  // both run handlers' catches and by the skill-table effect, cleared when a
  // new run starts, on engine change, or on dismiss.
  const [globalsimError, setGlobalsimError] = useState<string | null>(null);
  // GlobalSim worker-pool size option (Phase 4 §4.1): persisted by pool.ts.
  const [globalsimThreads, setGlobalsimThreads] = useState<ThreadsOption>(() => loadThreadsOption());
  useEffect(() => { saveThreadsOption(globalsimThreads); }, [globalsimThreads]);

  // Local sim server (opt-in CPU offload, sim-server.ts): probed at startup,
  // re-checkable from Simulation settings. Online → workers become JSON pipes
  // to the local server (Auto = every core, no browser tab memory).
  const [simServerUrl, setSimServerUrl] = useState<string>(() => loadSimServerUrl());
  const [simServerToken, setSimServerToken] = useState<string>(() => loadSimServerToken());
  const [simServerOnline, setSimServerOnline] = useState(false);
  const [simServerCores, setSimServerCores] = useState<number | undefined>(undefined);
  // Chrome's Local Network Access gate for this origin. 'prompt' means the page
  // has never asked, and an ungestured request would be denied silently.
  const [simAccess, setSimAccess] = useState<SimAccess>("unknown");
  const [simServerTokenRejected, setSimServerTokenRejected] = useState(false);
  // The server answered but has no engine, so work stays in the browser.
  const [simServerEngineError, setSimServerEngineError] = useState<string | undefined>(undefined);
  // The server's gpu verdict: the extra lane opens only when /ping reports a
  // usable (exact and batch-capable) device.
  const [simServerGpu, setSimServerGpu] = useState(false);
  // Whether that lane answers per-seed gated chunks, which decides the
  // optimizer's foreground shape and where its gated jobs may run.
  const [simServerGated, setSimServerGated] = useState(false);
  const [simServerGpuPlan, setSimServerGpuPlan] = useState<GpuVerdict | null>(null);
  // The last finished GlobalSim run, shown under the lane plan in settings.
  const [lastSimJob, setLastSimJob] = useState<LastJob | null>(null);
  const gpuProbeRetryRef = useRef<number | null>(null);
  const checkSimServer = useCallback(async (opts?: { gesture?: boolean }) => {
    // A gesture can open Chrome's permission dialog, and the request stays
    // pending while it is up, so that path cannot use the 1.5 s probe budget.
    const r = await pingSimServer(simServerUrl, simServerToken, opts?.gesture ? { timeoutMs: 60_000 } : undefined);
    setSimServerOnline(r.ok);
    setSimServerCores(r.cores);
    setSimServerGpu(!!(r.gpu?.ok && r.gpu.batch));
    setSimServerGated(!!(r.gpu?.ok && r.gpu.batch && r.gpu.gated));
    setSimServerGpuPlan(r.gpu ?? null);
    setSimServerTokenRejected(r.tokenRequired === true && r.authed === false);
    setSimServerEngineError(r.engineError);
    if (opts?.gesture) setSimAccess(await simAccessState());
    saveSimServerSettings(simServerUrl, simServerToken);
    // The startup check measured this device's launch floor and slope, so the
    // pool sizes its lane on those. No eager session: an open device costs the
    // CPU pool a measured 27% of its throughput.
    const floor = typeof r.gpu?.floorMs === "number" ? r.gpu.floorMs : null;
    const slope = typeof r.gpu?.slopeMsPerRace === "number" ? r.gpu.slopeMsPerRace : null;
    if (r.gpu?.ok && r.gpu.batch && floor !== null && slope !== null) {
      setGpuCostModel({ floor, slope });
    } else {
      setGpuCostModel(null);
    }
    // The startup check runs off the server's request path, so ask again while it
    // is pending or the lane would stay closed for the whole session.
    if (gpuProbeRetryRef.current !== null) { window.clearTimeout(gpuProbeRetryRef.current); gpuProbeRetryRef.current = null; }
    if (r.ok && r.gpu?.pending) {
      gpuProbeRetryRef.current = window.setTimeout(() => { gpuProbeRetryRef.current = null; void checkSimServer(); }, 3000);
    }
  }, [simServerUrl, simServerToken]);
  useEffect(() => {
    // Probing on load is what broke this: Chrome denies an ungestured loopback
    // request without a prompt and keeps that denial, so the dialog could never
    // appear for the Check that came later. Only an existing grant, a local
    // origin, or a browser without Local Network Access may probe here.
    let live = true;
    void simAccessState().then((access) => {
      if (!live) return;
      setSimAccess(access);
      if (access === "granted" || access === "unknown" || !needsGestureFor(simServerUrl)) void checkSimServer();
    });
    return () => {
      live = false;
      if (gpuProbeRetryRef.current !== null) window.clearTimeout(gpuProbeRetryRef.current);
    };
  }, []);
  // GlobalSim field selection (integration plan Phase 3): mob preset + gate mode.
  // The same seed and preset give the same field; "Auto" draws the tested uma's
  // gate per seed, identically for both races of a compare pair.
  // The user's own fields (team-presets.ts), beside the built-in ones.
  const [teams, setTeams] = useState<TeamPreset[]>(loadTeamPresets);
  const teamsRef = useRef(teams);
  teamsRef.current = teams;
  const [globalsimFieldPreset, setGlobalsimFieldPreset] = useState(() => {
    const id = savedField.preset;
    if (!id) return "default";
    if (isTeamId(id)) return teams.some((t) => teamFieldId(t) === id) ? id : "default";
    return isBuiltinField(mobPresets, id) ? id : "default";
  });
  const [teamModalOpen, setTeamModalOpen] = useState(false);
  // Team mode: saved teams, the format, ticked teams and the last run.
  const [leagueTeams, setLeagueTeams] = useState<LeagueTeam[]>(loadLeagueTeams);
  const leagueTeamsRef = useRef(leagueTeams);
  leagueTeamsRef.current = leagueTeams;
  const [teamFormat, setTeamFormat] = useState<TeamFormat>(() => {
    const saved = savedSession.current?.team;
    return saved ? { runnersPerTeam: saved.runnersPerTeam, teamsPerRace: saved.teamsPerRace } : DEFAULT_TEAM_FORMAT;
  });
  const [teamRaces, setTeamRaces] = useState(() => savedSession.current?.team?.racesPerLineup ?? RACES_PER_LINEUP_DEFAULT);
  const [teamTicked, setTeamTicked] = useState<Set<string>>(() => {
    const valid = new Set(loadLeagueTeams().map((t) => t.id));
    return new Set((savedSession.current?.team?.ticked ?? []).filter((id) => valid.has(id)));
  });
  const [teamFormatNotice, setTeamFormatNotice] = useState<string | null>(null);
  const [leagueSaveError, setLeagueSaveError] = useState<string | null>(null);
  const [teamEditingId, setTeamEditingId] = useState<string | null>(null);
  const [teamDrawerTab, setTeamDrawerTab] = useState(0);
  const [teamDrawerUmas, setTeamDrawerUmas] = useState(false);
  const [teamClip, setTeamClip] = useState<UmaState | null>(null);
  const [teamNotice, setTeamNotice] = useState("");
  const [teamRunning, setTeamRunning] = useState(false);
  const teamAbortRef = useRef<AbortController | null>(null);
  const [teamResults, setTeamResults] = useState<LeagueResults | null>(null);
  const teamResultsRef = useRef<LeagueResults | null>(null);
  teamResultsRef.current = teamResults;
  const [teamRunKey, setTeamRunKey] = useState<string | null>(null);
  const [teamRunMeta, setTeamRunMeta] = useState<{ roster: LeagueTeam[]; baseline: TeamRunRecord | null; setup: TeamRunSetup } | null>(null);
  const lastTeamRunRef = useRef<TeamRunRecord | null>(null);
  const [raceImport, setRaceImport] = useState<null | { returnToTeam: boolean }>(null);
  // Remounts the Saved tab after a race import wrote to it.
  const [savedTabKey, setSavedTabKey] = useState(0);
  // Set while the browser refuses to store the fields; the Team dialog shows it.
  const [teamSaveError, setTeamSaveError] = useState<string | null>(null);
  const reportTeamSave = useCallback((ok: boolean) => {
    const msg = "Fields not saved: browser storage is full or blocked. They last until you reload.";
    setTeamSaveError(ok ? null : msg);
    if (!ok) setGlobalsimError(msg);
  }, []);
  const handleTeamsChange = useCallback((next: TeamPreset[]) => {
    setTeams(next);
    reportTeamSave(saveTeamPresets(next));
  }, [reportTeamSave]);
  // Another tab changed the fields: take its list, so this tab's next write
  // doesn't drop what that tab made.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === TEAM_STORAGE_KEY || e.key === null) setTeams(loadTeamPresets());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const activeTeam = isTeamId(globalsimFieldPreset)
    ? teams.find((t) => teamFieldId(t) === globalsimFieldPreset) ?? null
    : null;
  // The field every run races: a built-in preset as is, or the selected team
  // mapped like the tested uma. A deleted or broken team falls back to Default.
  const activeField = useMemo(() => {
    const fallback = (mobPresets as any)["default"];
    if (!activeTeam) {
      const own = isBuiltinField(mobPresets, globalsimFieldPreset) ? (mobPresets as any)[globalsimFieldPreset] : null;
      return { preset: own ?? fallback, dropped: 0, errors: [] as string[] };
    }
    const conv = teamToMobPreset(activeTeam, globalsimSkillIds);
    return conv.errors.length ? { ...conv, preset: fallback } : conv;
  }, [activeTeam, globalsimFieldPreset, globalsimSkillIds]);
  const activeMobPreset = activeField.preset;
  // Collapsible "Advanced" strip in the header (threads / sim server / notices).
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [chosenGate, setGlobalsimGate] = useState<number | "auto">(savedField.gate ?? "auto");
  // Racers in the field, the tested uma included. A fixed gate past a smaller
  // field's last one races from its last gate.
  const fieldSize = (activeTeam ?? activeMobPreset).runners.length + 1;
  const globalsimGate = chosenGate === "auto" ? chosenGate : Math.min(chosenGate, fieldSize - 1);
  // Compare field layout: 'mob' isolates each build against the field's mobs;
  // 'h2h' races both umas together against all but the last mob (mirrored gate
  // pairs). Compare only: the skill chart and the optimizer use the mob layout.
  const [globalsimLayout, setGlobalsimLayout] = useState<"mob" | "h2h">(savedField.layout === "h2h" ? "h2h" : "mob");
  // Who raced the Compare on screen, for the results' runner details.
  const [compareRoster, setCompareRoster] = useState<CompareRoster | null>(null);
  // Links and sessions still carry `paired`, so older versions of the app race
  // the same draws. Compare always runs paired.
  const fieldSettings = useMemo(
    () => ({ seed, paired: true, layout: globalsimLayout, gate: globalsimGate, preset: globalsimFieldPreset }),
    [seed, globalsimLayout, globalsimGate, globalsimFieldPreset],
  );
  const globalsimFieldConfig = {
    preset: globalsimFieldPreset,
    setPreset: setGlobalsimFieldPreset,
    gate: globalsimGate,
    setGate: setGlobalsimGate,
    presets: [
      ...Object.entries(mobPresets).map(([value, p]: [string, any]) => ({ value, label: `Field: ${p.name}` })),
      ...teams.map((t) => ({ value: teamFieldId(t), label: `Field: ${t.name}` })),
    ],
    fieldSize,
    onConfigureTeam: () => {
      // The phone settings sheet sits above dialogs: close it first.
      setMobileSettingsOpen(false);
      setMobileView((v) => (v === "settings" ? "track" : v));
      setTeamModalOpen(true);
    },
    hidden: mode === "team",
    layout: globalsimLayout,
    setLayout: setGlobalsimLayout,
    showLayout: mode === "compare",
  };
  const reportLeagueSave = useCallback((ok: boolean) => {
    const msg = "Teams not saved: browser storage is full or blocked. They last until you reload.";
    setLeagueSaveError(ok ? null : msg);
    if (!ok) setGlobalsimError(msg);
  }, []);
  const commitLeagueTeams = useCallback((next: LeagueTeam[]) => {
    setLeagueTeams(next);
    reportLeagueSave(saveLeagueTeams(next));
  }, [reportLeagueSave]);
  // Another tab changed the teams: take its list so this tab's next write keeps them.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === LEAGUE_STORAGE_KEY || e.key === null) setLeagueTeams(loadLeagueTeams());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const teamChosen = useMemo(() => leagueTeams.filter((t) => teamTicked.has(t.id)), [leagueTeams, teamTicked]);
  // What the Team run raced, without names or the seed, so those changes do not mark results stale.
  const teamSetupKey = useMemo(() => teamResultsKey({
    courseId, ground, weather, season, time,
    runnersPerTeam: teamFormat.runnersPerTeam, teamsPerRace: teamFormat.teamsPerRace, racesPerLineup: teamRaces,
    teams: teamChosen.map((t) => ({ id: t.id, runners: t.runners })),
  }), [courseId, ground, weather, season, time, teamFormat.runnersPerTeam, teamFormat.teamsPerRace, teamRaces, teamChosen]);
  const changeTeamFormat = useCallback((change: { runnersPerTeam?: number; teamsPerRace?: number }) => {
    if (change.runnersPerTeam === undefined && change.teamsPerRace === undefined) return;
    const res = change.runnersPerTeam !== undefined
      ? setRunnersPerTeam(teamFormat, change.runnersPerTeam)
      : setTeamsPerRace(teamFormat, change.teamsPerRace!);
    // A blur commit repeats the value already shown: keep the notice and layout.
    if (res.format.runnersPerTeam === teamFormat.runnersPerTeam && res.format.teamsPerRace === teamFormat.teamsPerRace) return;
    setTeamFormat(res.format);
    let pruned = 0;
    if (res.format.runnersPerTeam !== teamFormat.runnersPerTeam) {
      const kept = new Set(teamTicked);
      for (const id of [...kept]) {
        const team = leagueTeams.find((t) => t.id === id);
        if (!team || team.runners.length < res.format.runnersPerTeam) {
          kept.delete(id);
          pruned++;
        }
      }
      if (pruned > 0) setTeamTicked(kept);
    }
    const notes = [
      res.notice,
      pruned > 0 ? `${pruned} team${pruned === 1 ? "" : "s"} unticked: fewer than ${res.format.runnersPerTeam} umas.` : null,
    ].filter(Boolean);
    setTeamFormatNotice(notes.length ? notes.join(" ") : null);
  }, [teamFormat, teamTicked, leagueTeams]);
  const handleTeamRacesChange = useCallback((value: number) => {
    const next = clampRacesPerLineup(value);
    if (next === teamRaces) return;
    setTeamRaces(next);
    setTeamFormatNotice(next === value
      ? null
      : `Races per lineup is ${RACES_PER_LINEUP_MIN} to ${RACES_PER_LINEUP_MAX.toLocaleString("en-US")}, so it was set to ${next.toLocaleString("en-US")}.`);
  }, [teamRaces]);
  const handleToggleTeamTick = useCallback((teamId: string, tick: boolean) => {
    setTeamTicked((prev) => {
      const next = new Set(prev);
      if (!tick) {
        next.delete(teamId);
        return next;
      }
      const team = leagueTeams.find((t) => t.id === teamId);
      if (!team) return prev;
      const selected = leagueTeams.filter((t) => prev.has(t.id)).length;
      const problem = teamSizeProblem(team.runners.length, teamFormat.runnersPerTeam)
        ?? tickLimitProblem(selected + 1, teamFormat, teamRaces);
      if (problem) return prev;
      next.add(teamId);
      return next;
    });
  }, [leagueTeams, teamFormat, teamRaces]);
  const autoTickTeam = useCallback((team: LeagueTeam) => {
    setTeamTicked((prev) => {
      if (prev.size >= teamFormat.teamsPerRace) return prev;
      if (teamSizeProblem(team.runners.length, teamFormat.runnersPerTeam)) return prev;
      if (tickLimitProblem(prev.size + 1, teamFormat, teamRaces)) return prev;
      const next = new Set(prev);
      next.add(team.id);
      return next;
    });
  }, [teamFormat, teamRaces]);
  const openTeamEditor = useCallback((teamId: string, runnerIndex?: number) => {
    setTeamEditingId(teamId);
    setTeamDrawerTab(runnerIndex ?? 0);
    setTeamDrawerUmas(false);
    setTeamNotice("");
    setUmaDrawerOpen(true);
    setMobileView("uma");
  }, []);
  const handleTeamNew = useCallback(() => {
    const runners = Array.from({ length: teamFormat.runnersPerTeam }, (_, i) => starterTeamRunner(i));
    const team = makeLeagueTeam(leagueTeams, `Team ${leagueTeams.length + 1}`, runners);
    commitLeagueTeams([...leagueTeams, team]);
    autoTickTeam(team);
    openTeamEditor(team.id, 0);
  }, [leagueTeams, teamFormat.runnersPerTeam, commitLeagueTeams, autoTickTeam, openTeamEditor]);
  const handleTeamDuplicate = useCallback((team: LeagueTeam) => {
    const copy = makeLeagueTeam(leagueTeams, `${team.name} copy`, team.runners);
    commitLeagueTeams([...leagueTeams, copy]);
    autoTickTeam(copy);
    openTeamEditor(copy.id, 0);
  }, [leagueTeams, commitLeagueTeams, autoTickTeam, openTeamEditor]);
  const handleTeamDelete = useCallback((team: LeagueTeam) => {
    const index = leagueTeams.findIndex((t) => t.id === team.id);
    const wasTicked = teamTicked.has(team.id);
    const record = JSON.parse(JSON.stringify(team)) as LeagueTeam;
    askConfirm({
      promptId: 'delete-team',
      title: 'Delete team?',
      message: `"${team.name}" and its umas are deleted.`,
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: () => {
        commitLeagueTeams(mergeListsById(leagueTeamsRef.current, loadLeagueTeams()).filter((t) => t.id !== team.id));
        setTeamTicked((prev) => {
          const next = new Set(prev);
          next.delete(team.id);
          return next;
        });
        if (teamEditingId === team.id) setTeamEditingId(null);
        showUndoNotice({
          text: `Team "${team.name}" deleted.`,
          actionLabel: 'Undo',
          timeout: UNDO_NOTICE_MS,
          onAction: () => {
            const current = mergeListsById(leagueTeamsRef.current, loadLeagueTeams());
            if (!current.some((t) => t.id === record.id)) {
              current.splice(Math.min(Math.max(index, 0), current.length), 0, JSON.parse(JSON.stringify(record)) as LeagueTeam);
            }
            commitLeagueTeams(current);
            setTeamTicked((prev) => {
              const next = new Set(prev);
              if (wasTicked) next.add(record.id);
              else next.delete(record.id);
              return next;
            });
          },
        });
      },
    });
  }, [askConfirm, leagueTeams, teamTicked, commitLeagueTeams, teamEditingId]);
  const handleTeamPad = useCallback((team: LeagueTeam) => {
    const fill = Array.from({ length: teamFormat.runnersPerTeam }, (_, i) => starterTeamRunner(i));
    const padded = padTeamTo(team, teamFormat.runnersPerTeam, fill);
    if (padded === team) return;
    commitLeagueTeams(leagueTeams.map((t) => (t.id === team.id ? padded : t)));
  }, [leagueTeams, teamFormat.runnersPerTeam, commitLeagueTeams]);
  const handleTeamAddFromField = useCallback((value: string) => {
    let source: { name: string; runners: UmaState[] } | null = null;
    if (value.startsWith("builtin:")) {
      const key = value.slice("builtin:".length);
      const p = Object.prototype.hasOwnProperty.call(mobPresets, key) ? (mobPresets as any)[key] : null;
      if (p) source = { name: p.name, runners: p.runners.map(mobRunnerToUma) };
    } else if (value.startsWith("team:")) {
      const f = teams.find((x) => `team:${x.id}` === value);
      if (f) source = { name: f.name, runners: f.runners };
    }
    if (!source) return;
    const plan = planTeamsFromField(source.runners, teamFormat.runnersPerTeam);
    if (plan.problem || plan.teams.length === 0) {
      setGlobalsimError(`${source.name}: ${plan.problem ?? "No runners."}`);
      return;
    }
    const names = leagueFieldTeamNames(source.name, plan.teams.length, leagueTeams.map((t) => t.name));
    const next = leagueTeamsRef.current.slice();
    const added = plan.teams.map((team, i) => {
      const t = makeLeagueTeam(next, names[i], team.runners.map((r) => r.uma));
      next.push(t);
      return t;
    });
    const addedIds = new Set(added.map((t) => t.id));
    const previousTicked = new Set(teamTicked);
    commitLeagueTeams(next);
    setTeamTicked((prev) => {
      const ticked = new Set(prev);
      for (const t of added) {
        const selected = [...leagueTeams, ...added].filter((x) => ticked.has(x.id)).length;
        const problem = teamSizeProblem(t.runners.length, teamFormat.runnersPerTeam)
          ?? tickLimitProblem(selected + 1, teamFormat, teamRaces);
        if (!problem) ticked.add(t.id);
      }
      return ticked;
    });
    showUndoNotice({
      text: `Added ${added.length} team${added.length === 1 ? "" : "s"}.`,
      actionLabel: "Undo",
      timeout: UNDO_NOTICE_MS,
      onAction: () => {
        const remainingTeams = mergeListsById(leagueTeamsRef.current, loadLeagueTeams()).filter((t) => !addedIds.has(t.id));
        commitLeagueTeams(remainingTeams);
        setTeamTicked((prev) => {
          const ticked = new Set(prev);
          for (const id of addedIds) ticked.delete(id);
          const remaining = new Set(remainingTeams.map((t) => t.id));
          for (const id of previousTicked) if (remaining.has(id)) ticked.add(id);
          return ticked;
        });
      },
    });
  }, [teams, leagueTeams, teamTicked, teamFormat, teamRaces, commitLeagueTeams]);
  const updateLeagueTeam = useCallback((teamId: string, fn: (t: LeagueTeam) => LeagueTeam) => {
    commitLeagueTeams(leagueTeams.map((t) => (t.id === teamId ? fn(t) : t)));
  }, [leagueTeams, commitLeagueTeams]);
  const setTeamRunner = useCallback((teamId: string, index: number, uma: UmaState) => {
    updateLeagueTeam(teamId, (t) => ({
      ...t,
      runners: t.runners.map((r, i) => (i === index ? { ...uma, forcedSkillPositions: {} } : r)),
    }));
  }, [updateLeagueTeam]);
  useEffect(() => {
    if (globalsimSkillIds) return;
    let alive = true;
    loadGlobalsimSkillTable().then((table) => {
      if (!alive) return;
      if (!table) {
        // Retries inside skills.ts exhausted: record it so the run handlers
        // refuse to start a gated run without the table (engine toggling back
        // into globalsim re-runs this effect and retries the whole sequence),
        // and raise the notice in the shared results-area error surface.
        setGlobalsimTableFailed(true);
        setGlobalsimError(GLOBALSIM_TABLE_FAIL_MSG);
        return;
      }
      setGlobalsimTableFailed(false);
      // A late successful load (retry after an earlier failure) retires only
      // the table notice — an unrelated run error stays visible until cleared.
      setGlobalsimError((prev) => (prev === GLOBALSIM_TABLE_FAIL_MSG ? null : prev));
      const ids = new Set(Object.keys(table));
      setGlobalsimSkillIds(ids);
      setGlobalsimSkillTable(table);
      // Only skills in the Global game count: the data file also carries JP-only
      // skills, and their absence from the engine is no gap for a player.
      const unreleased = new Set<string>((notInGame as { skills: Array<string | number> }).skills.map(String));
      setGlobalsimUncoveredCount(
        Object.keys(skilldata).filter((id) => !ids.has(id) && !unreleased.has(id)).length,
      );
    });
    return () => {
      alive = false;
    };
  }, [globalsimSkillIds]);
  const [autoSeed, setAutoSeed] = useState(false);

  // Panel visibility
  const [umaDrawerOpen, setUmaDrawerOpen] = useState(false);
  const [activeUmaTab, setActiveUmaTab] = useState<1 | 2 | "umas">(1);
  // Inside the Umas tab: saved builds or the imported game roster.
  const [umasView, setUmasView] = useState<UmasView>("saved");
  // Lifted so the roster/filters/sort survive the tab unmount that Load triggers.
  const [umasState, setUmasState] = useState<UmasTabState>(initialUmasTabState);
  const [feedbackDrawerOpen, setFeedbackDrawerOpen] = useState(false);

  // Mobile navigation
  const [mobileView, setMobileView] = useState<MobileView>("track");
  const [mobileSettingsOpen, setMobileSettingsOpen] = useState(false);

  // Velocity overlay toggles
  const [showVelocityOverlay, setShowVelocityOverlay] = useState(true);
  const [showHpOverlay, setShowHpOverlay] = useState(true);
  // Skill mode only: off, so the selected skill's zone isn't buried under boxes.
  const [showRaceSkills, setShowRaceSkills] = useState(false);

  // Which run to display (mean/median/min/max)
  const [displayRun, setDisplayRun] = useState<
    "mean" | "median" | "min" | "max"
  >("median");


  // Simulation results. Compare and the skill chart each keep their own
  // running flag, so a run in one mode does not make the other claim a run.
  const [compareRunning, setCompareRunning] = useState(false);
  const [chartRunning, setChartRunning] = useState(false);
  const [compareStopped, setCompareStopped] = useState(false);
  const [chartStopped, setChartStopped] = useState(false);
  const [compareRunCourseId, setCompareRunCourseId] = useState<string | number | null>(null);
  const compareAbortRef = useRef<AbortController | null>(null);
  // The Optimizer tab runs from the same RUN button: the pane hands over its
  // run/stop here and reports whether a search is going.
  const optimizerControl = useRef<OptimizerControl | null>(null);
  const [optimizerRunning, setOptimizerRunning] = useState(false);
  const optimizerStartedAtRef = useRef<number | null>(null);
  const compareStartedAtRef = useRef<number | null>(null);
  const chartStartedAtRef = useRef<number | null>(null);
  const teamStartedAtRef = useRef<number | null>(null);
  // A new run waits here until the other mode's run has ended.
  const [pendingRun, setPendingRun] = useState<RunKind | null>(null);
  const [runPrompt, setRunPrompt] = useState<{ kind: RunKind; startMode: boolean; message: string } | null>(null);
  const [runNote, setRunNote] = useState<string | null>(null);
  const [errorRevealTick, setErrorRevealTick] = useState(0);
  const runNoteTimer = useRef<number | null>(null);
  const [comparePreviousRun, setComparePreviousRun] = useState(false);
  const [chartPreviousRun, setChartPreviousRun] = useState(false);
  const [teamPreviousRun, setTeamPreviousRun] = useState(false);
  const [teamLive, setTeamLive] = useState<any>(null);
  const [introDismissed, setIntroDismissed] = useState(() => isDismissed(INTRO_PROMPT_ID));
  const revealCancelRef = useRef<(() => void) | null>(null);
  const errorRevealCancelRef = useRef<(() => void) | null>(null);
  const activeRunKind: RunKind | null = optimizerRunning ? "optimizer"
    : compareRunning ? "compare"
    : chartRunning ? "skill"
    : teamRunning ? "team"
    : null;
  const ownRunActive = activeRunKind === mode;
  const pendingRunAtRef = useRef(0);
  const waitingRunLabel = pendingRun
    ? (optimizerRunning ? "Finishing optimizer..." : "Starting...")
    : null;
  const runLabel = waitingRunLabel ?? (ownRunActive ? "STOP" : "RUN");
  const runIsStop = runLabel === "STOP";
  const runIsWaiting = waitingRunLabel !== null;
  const otherRunKind = activeRunKind && activeRunKind !== mode && !pendingRun ? activeRunKind : null;
  const [results, setResults] = useState<CompareResults | null>(null);
  const resultsRef = useRef<CompareResults | null>(null);
  resultsRef.current = results;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  // Skill chart results
  const [skillChartResults, setSkillChartResults] = useState<Map<string, any>>(
    new Map(),
  );
  const skillChartResultsRef = useRef(skillChartResults);
  skillChartResultsRef.current = skillChartResults;
  const [skillChartProgress, setSkillChartProgress] = useState<{
    [workerId: number]: { round: number; total: number };
  }>({});
  const [completedWorkers, setCompletedWorkers] = useState(0);
  // Skill tab exclusion list (pool-exclusions.tsx): the master switch, the ids
  // put back by hand, and ids the awaited engine table dropped after the split.
  const [chartFocusOn, setChartFocusOn] = useState(true);
  const [chartIncluded, setChartIncluded] = useState<Set<string>>(() => new Set());
  const [skillChartLateOut, setSkillChartLateOut] = useState<PoolExclusion[]>([]);

  // Skill chart filters and state
  const [hideOwned, setHideOwned] = useState(false);
  const [hidePurple, setHidePurple] = useState(false);
  const [inheritedOnly, setInheritedOnly] = useState(false);
  const [showUmaIcons, setShowUmaIcons] = useState(false);
  const [chartRaces, setChartRaces] = useState(() => loadChartRaces());
  const chooseChartRaces = (value: number) => {
    const next = resolveChartSeedCount(value);
    setChartRaces(next);
    saveChartRaces(next);
  };
  const [hiddenSkills, setHiddenSkills] = useState<Set<string>>(new Set());
  const [hideNotInGame, setHideNotInGame] = useState(() => {
	try {
		const saved = localStorage.getItem('umalator_v2_hideNotInGame');
		return saved !== null ? saved === 'true' : true; // default: hidden
	} catch {
		return true;
	}
  });
  const [wideSkills, setWideSkills] = useState(() => {
	try {
		return localStorage.getItem('umalator_v2_wideSkills') !== 'false';
	} catch {
		return true;
	}
  });
  const [selectedSkillForChart, setSelectedSkillForChart] = useState("");
  const [chartRunType, setChartRunType] = useState("meanrun");

  // Simulation runs go through the GlobalSim wasm worker pool (see the run
  // handlers). The classic TS simulator.worker.ts and its lazy worker pools
  // were removed with the classic engine.

  // Uma 1 state
  const [uma1, setUma1] = useState<UmaState>(
    savedSession.current?.uma1 ?? defaultUmaState,
  );

  // Uma 2 state (for compare mode)
  const [uma2, setUma2] = useState<UmaState>(
    savedSession.current?.uma2 ?? defaultUmaState,
  );

  // Hints belong to a career while its outfit is in Uma 1, else to the user.
  // A link's hints show over the career outfit without changing its saved set.
  const [hintSets, setHintSets] = useState<HintSets>(() =>
    loadHintSets(undefined, KNOWN_SKILL_IDS, savedOptimizerValue?.settings.career?.outfitId ?? null),
  );
  const [linkHints, setLinkHints] = useState<{ outfitId: string; hints: Map<string, number> } | null>(null);
  const hintSetsRef = useRef(hintSets);
  hintSetsRef.current = hintSets;
  const hintSetsSyncedRef = useRef(hintSets);
  const activeOutfitId = String((uma1 as any)?.outfitId ?? "");
  const linkHintsActive = linkHints !== null && linkHints.outfitId === activeOutfitId;
  const skillHints = linkHintsActive ? linkHints.hints : hintsFor(hintSets, activeOutfitId);
  useEffect(() => {
    if (linkHints && linkHints.outfitId !== activeOutfitId) setLinkHints(null);
  }, [activeOutfitId, linkHints]);

  // Per-uma-slot stash of the skills the coverage-gate drop effect below strips
  // from a working build (id -> its former forced position). GlobalSim is the
  // only engine now, so nothing is restored on an engine switch; the stash just
  // records what the drop effect removed.
  const globalsimDroppedStash = useRef<Array<Map<string, string | undefined>>>([
    new Map(),
    new Map(),
  ]);

  // Coverage gate (D5): uncovered skills must never reach the engine, so skills outside
  // the active table are dropped from any build state entering the app — session/URL-hash
  // restore, saved slots, JSON/paste/OCR imports, roster and preset loads.
  useEffect(() => {
    if (!globalsimSkillIds) return;
    const dropUncovered = (
      uma: UmaState,
      stash: Map<string, string | undefined>,
    ) => {
      const skills = uma.skills.filter((id) => globalsimSkillIds.has(id));
      if (skills.length === uma.skills.length) return;
      const forcedSkillPositions = { ...uma.forcedSkillPositions };
      for (const id of uma.skills) {
        if (!globalsimSkillIds.has(id)) {
          // undefined when the skill had no forced position (restore must not add one).
          stash.set(id, forcedSkillPositions[id]);
          delete forcedSkillPositions[id];
        }
      }
      setGlobalsimDropped((n) => n + uma.skills.length - skills.length);
      return { ...uma, skills, forcedSkillPositions };
    };
    const next1 = dropUncovered(uma1, globalsimDroppedStash.current[0]);
    if (next1) setUma1(next1);
    const next2 = dropUncovered(uma2, globalsimDroppedStash.current[1]);
    if (next2) setUma2(next2);
  }, [globalsimSkillIds, uma1, uma2]);

  // Map of groupId -> skillId for owned skills (for "Hide owned" filter in skill chart)
  const hasSkills = useMemo(() => ownedByGroupOf(uma1.skills), [uma1.skills]);

  // An optimizer build opened in Compare takes Uma 1's place. The optimizer keeps
  // working from the uma it was made for, or its next run would count the build's
  // skills as learned and spend the same SP again.
  const [openedBuild, setOpenedBuild] = useState<{ base: UmaState; built: UmaState } | null>(null);
  const buildInUma1 = openedBuild !== null && sameBuild(uma1, openedBuild.built);
  const optimizerUma = buildInUma1 ? openedBuild.base : uma1;
  const optimizerOwned = useMemo(() => ownedByGroupOf(optimizerUma.skills), [optimizerUma.skills]);

  const [sessionSaveError, setSessionSaveError] = useState<string | null>(null);

  // ============================================
  // AUTO-SAVE EFFECTS
  // ============================================

  // The session and the setup it carries, kept in refs so the timers, the
  // storage listener and the pagehide flush all read the newest state.
  const sessionRef = useRef<SessionState | null>(null);
  const setupRef = useRef<SetupSnapshot | null>(null);
  const currentSetup: SetupSnapshot = {
    session: {
      courseId,
      selectedPresetId,
      ground,
      weather,
      season,
      time,
      samples,
      // All four modes persist as-is. loadSession normalizes unknown modes
      // back to "compare".
      mode: mode as SessionState["mode"],
      uma1,
      uma2,
      field: { seed: sessionSeed, paired: true, layout: globalsimLayout, gate: globalsimGate, preset: globalsimFieldPreset },
      team: {
        runnersPerTeam: teamFormat.runnersPerTeam,
        teamsPerRace: teamFormat.teamsPerRace,
        racesPerLineup: teamRaces,
        ticked: tickedInOrder(leagueTeams, teamTicked),
      },
    },
    hints: Object.fromEntries([...skillHints].filter(([, v]) => v > 0)),
    hintSets: encodeHintSets(hintSets),
  };
  sessionRef.current = currentSetup.session;
  setupRef.current = currentSetup;

  const syncedSessionRef = useRef<SessionState | null>(savedSessionValue ?? currentSetup.session);
  const sessionDirtyRef = useRef(false);
  const saveTimeoutRef = useRef<number | null>(null);
  // The hash of a share link (or ?preset=) applied but still in the URL, else null.
  const appliedLinkRef = useRef<string | null>(null);

  const applySession = useCallback((s: SessionState) => {
    setCourseId(s.courseId);
    setSelectedPresetId(s.selectedPresetId);
    setGround(s.ground);
    setWeather(s.weather);
    setSeason(s.season);
    setTime(s.time);
    setSamples(s.samples);
    setMode(s.mode);
    setUma1(s.uma1);
    setUma2(s.uma2);
    const f = s.field ?? {};
    if (f.seed !== undefined) {
      setSeed(f.seed);
      setSessionSeed(f.seed);
    }
    if (f.layout) setGlobalsimLayout(f.layout === "h2h" ? "h2h" : "mob");
    if (f.gate !== undefined) setGlobalsimGate(f.gate);
    if (f.preset !== undefined) {
      const known = isBuiltinField(mobPresets, f.preset)
        || (isTeamId(f.preset) && loadTeamPresets().some((t) => teamFieldId(t) === f.preset));
      setGlobalsimFieldPreset(known ? f.preset : "default");
    }
    const t = s.team;
    if (t) {
      const valid = new Set(loadLeagueTeams().map((x) => x.id));
      setTeamFormat({ runnersPerTeam: t.runnersPerTeam, teamsPerRace: t.teamsPerRace });
      setTeamRaces(t.racesPerLineup);
      setTeamTicked(new Set(t.ticked.filter((id) => valid.has(id))));
      setTeamFormatNotice(null);
    }
  }, []);

  const clearLinkFromUrl = useCallback((link: string) => {
    if (window.location.hash.slice(1) !== link) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("preset");
    history.replaceState(history.state, "", url.pathname + url.search);
  }, []);

  // Save now. Another tab's changes are merged into storage, never into this
  // tab's view. Base stays this tab's own last saved state so the next save
  // reports only this tab's edits.
  const flushSessionCore = useCallback((force = false): boolean => {
    if (saveTimeoutRef.current !== null) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }
    const current = sessionRef.current;
    if (!current) return false;
    const base = syncedSessionRef.current;
    const finishLink = () => {
      const link = appliedLinkRef.current;
      if (link === null) return;
      if (setupRef.current) rememberLinkLeft(setupRef.current);
      appliedLinkRef.current = null;
      clearLinkFromUrl(link);
    };
    if (!force && sameSession(current, base)) {
      sessionDirtyRef.current = false;
      finishLink();
      return true;
    }
    let stored: SessionState | null = null;
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      stored = raw ? parseSessionValue(JSON.parse(raw)) : null;
    } catch {
      stored = null;
    }
    let target = current;
    if (stored && base && !sameSession(stored, base)) {
      target = mergeSession(base, current, stored);
    }
    if (stored && sameSession(target, stored)) {
      syncedSessionRef.current = current;
      sessionDirtyRef.current = false;
      setSessionSaveError(null);
      finishLink();
      return true;
    }
    const ok = saveSession(target);
    if (!ok) {
      setSessionSaveError("Setup not saved: browser storage is full or blocked. It lasts until you reload.");
      return false;
    }
    setSessionSaveError(null);
    syncedSessionRef.current = current;
    sessionDirtyRef.current = false;
    finishLink();
    return true;
  }, [clearLinkFromUrl]);

  // Debounced saves take a Web Lock so two tabs that save at the same moment
  // cannot both read the old session and write over each other. Hides and
  // pagehide stay synchronous so the data leaves before the tab can freeze.
  const flushSession = useCallback((force = false, sync = false): boolean => {
    const locks = (navigator as Navigator & { locks?: { request(name: string, callback: () => void | Promise<void>): Promise<unknown> } }).locks;
    if (sync || !locks || typeof locks.request !== "function") {
      return flushSessionCore(force);
    }
    if (saveTimeoutRef.current !== null) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }
    void locks.request("umalator_v2_session_save", () => {
      flushSessionCore(force);
    }).catch(() => {
      flushSessionCore(force);
    });
    return true;
  }, [flushSessionCore]);

  useEffect(() => {
    const current = sessionRef.current;
    if (!current) return;
    if (sameSession(current, syncedSessionRef.current)) {
      sessionDirtyRef.current = false;
      if (saveTimeoutRef.current !== null) {
        clearTimeout(saveTimeoutRef.current);
        saveTimeoutRef.current = null;
      }
      return;
    }
    sessionDirtyRef.current = true;
    if (saveTimeoutRef.current !== null) {
      clearTimeout(saveTimeoutRef.current);
    }
    saveTimeoutRef.current = window.setTimeout(() => {
      saveTimeoutRef.current = null;
      // A hidden tab waits for visibility or pagehide.
      if (document.visibilityState === "hidden") return;
      flushSession();
    }, 500); // Debounce 500ms
    return () => {
      if (saveTimeoutRef.current !== null) {
        clearTimeout(saveTimeoutRef.current);
        saveTimeoutRef.current = null;
      }
    };
  }, [
    courseId,
    selectedPresetId,
    ground,
    weather,
    season,
    time,
    samples,
    mode,
    uma1,
    uma2,
    fieldSettings,
    sessionSeed,
    teamFormat,
    teamRaces,
    teamTicked,
    leagueTeams,
    flushSession,
  ]);

  // Save before the tab disappears or is hidden, so edits from the last
  // moment are not lost.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushSession(false, true);
      else if (sessionDirtyRef.current) flushSession(false, true);
    };
    const onPageHide = () => {
      flushSession(false, true);
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [flushSession]);

  // A first visit saves its drawn seed once. With two tabs the Web Lock lets the
  // first save win, and the other tab keeps its own screen.
  const firstVisitSavedRef = useRef(false);
  useEffect(() => {
    if (savedSessionValue || firstVisitSavedRef.current) return;
    firstVisitSavedRef.current = true;
    flushSession(true);
  }, [flushSession, savedSessionValue]);

  // Save preferences immediately
  useEffect(() => {
    savePreferences({ darkMode, glassMode, colorPalette, uiScale });
  }, [darkMode, glassMode, colorPalette, uiScale]);

  // Root backgrounds, scrollbars and native controls follow the app theme.
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("light", !darkMode);
    root.classList.toggle("glass", glassMode);
    for (const palette of COLOR_PALETTES) {
      root.classList.toggle(palette, palette !== "uma-green" && palette === colorPalette);
    }
  }, [darkMode, glassMode, colorPalette]);

  useEscapeDismiss(umaDrawerOpen, () => {
    setUmaDrawerOpen(false);
    setMobileView("track");
  });
  useEscapeDismiss(mobileSettingsOpen, () => {
    setMobileSettingsOpen(false);
    setMobileView("track");
  });

  const hintsSaveMountedRef = useRef(false);
  useEffect(() => {
    if (!hintsSaveMountedRef.current) {
      hintsSaveMountedRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      const sets = hintSetsRef.current;
      if (saveHintSetsMerged(hintSetsSyncedRef.current, sets)) hintSetsSyncedRef.current = sets;
    }, 400);
    return () => window.clearTimeout(timer);
  }, [hintSets]);

  useEffect(() => {
	try {
		localStorage.setItem('umalator_v2_hideNotInGame', String(hideNotInGame));
	} catch {
		/* blocked or full: the choice lasts for this session */
	}
  }, [hideNotInGame]);

  useEffect(() => {
	try {
		localStorage.setItem('umalator_v2_wideSkills', String(wideSkills));
	} catch {
		/* blocked or full: the choice lasts for this session */
	}
  }, [wideSkills]);

  // Easter egg: detect "STILL" typed outside input fields (dev only, stripped in prod)
  useEffect(() => {
    if (!CC_DEV) return;
    let buffer = '';
    const TARGET = 'STILL';

    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if typing in an input/textarea
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) {
        return;
      }

      // Only track letter keys
      if (e.key.length === 1 && /[a-zA-Z]/.test(e.key)) {
        buffer += e.key.toUpperCase();
        // Keep only last N characters
        if (buffer.length > TARGET.length) {
          buffer = buffer.slice(-TARGET.length);
        }
        // Check for match
        if (buffer === TARGET) {
          setYandereMode(prev => !prev);
          buffer = '';
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // A share link or ?preset= replaces the whole setup. Keep what was there
  // first, in its own key, so Restore mine can bring it back after a reload.
  const backupBeforeLink = useCallback((snapshot?: SetupSnapshot | null): boolean => {
    const previous = snapshot ?? setupRef.current;
    if (!previous) return false;
    const next = backupForLink(previous, loadPreviousSetup());
    if (!next) return false;
    savePreviousSetup(next);
    return true;
  }, []);

  const applySetupSnapshot = useCallback((snapshot: SetupSnapshot) => {
    applySession(snapshot.session);
    setLinkHints(null);
    if (snapshot.hintSets) {
      const restored = parseHintSets(snapshot.hintSets as unknown, KNOWN_SKILL_IDS);
      const currentCareer = hintSetsRef.current.career;
      const keepCareer = currentCareer && (!restored.career || restored.career.outfitId !== currentCareer.outfitId);
      setHintSets({ own: restored.own, career: keepCareer ? currentCareer : restored.career });
    } else {
      const outfit = String((snapshot.session.uma1 as any)?.outfitId ?? "");
      setHintSets((prev) => editHintsFor(prev, outfit, () => new Map(Object.entries(snapshot.hints))));
    }
    setOpenedBuild(null);
    const preset = snapshot.session.field?.preset;
    const known = preset !== undefined && (isBuiltinField(mobPresets, preset)
      || (isTeamId(preset) && loadTeamPresets().some((t) => teamFieldId(t) === preset)));
    setGlobalsimFieldPreset(known ? preset : "default");
  }, [applySession]);

  const restoreSharedBackup = useCallback((backup: SetupSnapshot) => {
    const url = new URL(window.location.href);
    if (window.location.hash || url.searchParams.has("preset")) {
      url.searchParams.delete("preset");
      history.replaceState(history.state, "", url.pathname + url.search);
    }
    appliedLinkRef.current = null;
    let stored: SessionState | null = null;
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      stored = raw ? parseSessionValue(JSON.parse(raw)) : null;
    } catch {
      stored = null;
    }
    // Keep units another tab saved since the link took over, and restore
    // our backup for the units it did not touch.
    const target = stored ? mergeSession(syncedSessionRef.current, stored, backup.session) : backup.session;
    if (saveSession(target)) {
      syncedSessionRef.current = backup.session;
      sessionDirtyRef.current = false;
      setSessionSaveError(null);
    } else {
      setSessionSaveError("Setup not saved: browser storage is full or blocked. It lasts until you reload.");
    }
    applySetupSnapshot(backup);
  }, [applySetupSnapshot]);

  const showSharedSetupNotice = useCallback(() => {
    const backup = loadPreviousSetup();
    if (!backup) return;
    const present = (snapshot: SetupSnapshot, earlierStep: boolean) => {
      const parent = snapshot.older ?? null;
      const earlier = earlierStep || snapshot.earlier === true;
      let promoted = false;
      showUndoNotice({
        noticeId: "shared-setup",
        text: earlier ? "An earlier setup is also saved." : "Loaded a shared setup.",
        actionLabel: earlier ? "Restore it" : "Restore mine",
        timeout: null,
        onAction: () => {
          if (parent) {
            savePreviousSetup({ ...parent, earlier: true });
            promoted = true;
          } else {
            clearPreviousSetup();
          }
          restoreSharedBackup(snapshot);
          if (parent) present(parent, true);
        },
        onClose: () => { if (!promoted) clearPreviousSetup(); },
      });
    };
    present(backup, backup.earlier === true);
  }, [restoreSharedBackup]);

  const verifyLinkNotice = useCallback((previous: SetupSnapshot | null, backupJustSaved: boolean) => {
    window.setTimeout(() => {
      flushSession(false, true);
      const next = setupRef.current;
      if (backupJustSaved && previous && next && setupEqual(previous, next)) {
        clearPreviousSetup();
        return;
      }
      if (next) rememberLinkLeft(next);
      showSharedSetupNotice();
    }, 0);
  }, [flushSession, showSharedSetupNotice]);

  // Load state from URL on mount (supports ?preset=X and hash-based state)
  useEffect(() => {
    let sessionMigrated = false;
    // An old Compare Team-layout session becomes Team mode with its three teams.
    const withMobLayout = (snapshot: SetupSnapshot): SetupSnapshot => ({
      ...snapshot,
      session: { ...snapshot.session, field: { ...(snapshot.session.field ?? {}), layout: "mob" } },
    });
    const migrateSession = (): SetupSnapshot | null => {
      if (sessionMigrated) return null;
      sessionMigrated = true;
      const saved = savedSession.current;
      if (!saved || saved.field?.layout !== "team") return null;
      const base = setupRef.current;
      const currentMode = saved.mode ?? "compare";
      if (currentMode !== "compare") {
        setGlobalsimLayout("mob");
        return base ? withMobLayout(base) : null;
      }
      const fixedGate = saved.field?.gate !== undefined && saved.field.gate !== "auto";
      const presetId = saved.field?.preset ?? "default";
      let field: { runners: UmaState[]; teams?: TeamPreset["teams"] } | null = null;
      if (isTeamId(presetId)) {
        const f = loadTeamPresets().find((t) => teamFieldId(t) === presetId);
        if (f) field = f;
      } else if (isBuiltinField(mobPresets, presetId)) {
        const p = (mobPresets as any)[presetId];
        field = { runners: p.runners.map(mobRunnerToUma) };
      }
      setGlobalsimLayout("mob");
      if (!field) return base ? withMobLayout(base) : null;
      const mig = migrateCompareTeamLayout(field, fixedGate, saved.uma1, loadLeagueTeams());
      if (!mig) return base ? withMobLayout(base) : null;
      commitLeagueTeams(mig.teams);
      setTeamFormat({ runnersPerTeam: 3, teamsPerRace: 3 });
      setTeamRaces(mig.format.racesPerLineup);
      setTeamTicked(new Set(mig.ticked));
      setTeamFormatNotice(null);
      setMode("team");
      if (!base) return null;
      return withMobLayout({
        ...base,
        session: {
          ...base.session,
          mode: "team",
          team: {
            runnersPerTeam: 3,
            teamsPerRace: 3,
            racesPerLineup: mig.format.racesPerLineup,
            ticked: mig.ticked,
          },
        },
      });
    };
    let migratedForFirstLoad = migrateSession();

    // The listener is added on every path, so a share link pasted after a
    // preset still opens.
    const handleHashChange = () => { void loadFromHash(); };
    window.addEventListener("hashchange", handleHashChange);
    const cleanupHashListener = () => window.removeEventListener("hashchange", handleHashChange);

    // Check for preset query parameter first
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.has("preset")) {
      const presetRaw = urlParams.get("preset") ?? "";
      const presetId = parseInt(presetRaw, 10);
      const preset = Number.isFinite(presetId) ? presets.find((p) => p.id === presetId) : undefined;
      if (!preset) {
        setGlobalsimError("Unknown preset, setup left unchanged.");
        return cleanupHashListener;
      }
      const previous = migratedForFirstLoad ?? setupRef.current;
      const backupJustSaved = backupBeforeLink(previous);
      setCourseId(preset.courseId);
      setGround(preset.ground);
      setWeather(preset.weather);
      setSeason(preset.season);
      setTime(preset.time);
      setSelectedPresetId(presetId);
      appliedLinkRef.current = window.location.hash.slice(1);
      verifyLinkNotice(previous, backupJustSaved);
      return cleanupHashListener;
    }

    // Otherwise, check for hash-based state
    async function loadFromHash(migrated: SetupSnapshot | null = null) {
      if (window.location.hash) {
        const hash = window.location.hash.slice(1);
        const state = await deserializeStateFromHash(hash);
        let rawHash = hash;
        try { rawHash = decodeURIComponent(hash); } catch { /* keep the raw text */ }
        const oldLink = rawHash.startsWith("~") || rawHash.startsWith("H4sI");
        if (!state && isShareText(hash)) {
          setGlobalsimError("Share link unreadable, setup kept.");
        } else if (!state && !rawHash.startsWith("~") && !canReadCompressedLinks()) {
          setGlobalsimError("Browser too old for this link, setup kept.");
        } else if (!state && oldLink) {
          setGlobalsimError("Old share link unreadable, setup kept.");
        }
        if (state) {
          const previous = migrated ?? setupRef.current;
          const backupJustSaved = backupBeforeLink(previous);
          setCourseId(state.courseId);
          setGround(state.ground);
          setWeather(state.weather);
          setSeason(state.season);
          setTime(state.time);
          setSamples(state.samples);
          setUma1(state.uma1);
          setUma2(state.uma2);
          // Newer links also carry the mode and the race settings, so the
          // receiver runs the same races. Older links keep the local values.
          if (state.mode) setMode(state.mode);
          const f = state.field ?? {};
          if (f.seed !== undefined) {
            setSeed(f.seed);
            setSessionSeed(f.seed);
          }
          if (f.layout) setGlobalsimLayout(f.layout === "h2h" ? "h2h" : "mob");
          if (f.gate !== undefined) setGlobalsimGate(f.gate);
          if (f.preset && isBuiltinField(mobPresets, f.preset)) setGlobalsimFieldPreset(f.preset);
          // A link to one of the sender's own fields carries the field itself:
          // reuse a saved one with the same runners and team picks, else add it
          // (a same-runners field with other picks would race other teams).
          const shared = f.preset && isTeamId(f.preset) ? parseTeamData(f.team) : null;
          if (f.preset && isTeamId(f.preset) && !shared) {
            setGlobalsimError("The link's field is unreadable, so yours is kept.");
          }
          if (shared) {
            const saved = loadTeamPresets();
            let team = saved.find((t) => sameField(t, shared));
            if (!team) {
              team = {
                id: newTeamId(saved.map((t) => t.id)),
                name: uniqueName(`${shared.name} (shared)`, saved.map((t) => t.name)),
                runners: shared.runners,
                ...(shared.teams ? { teams: shared.teams } : {}),
              };
              saved.push(team);
              reportTeamSave(saveTeamPresets(saved));
            }
            setTeams(saved);
            setGlobalsimFieldPreset(teamFieldId(team));
          }
          const linkMode = state.mode ?? "compare";
          if (linkMode === "team" && state.team) {
            const merged = mergeSharedTeams(loadLeagueTeams(), state.team.teams);
            if (merged.added > 0) commitLeagueTeams(merged.teams);
            else setLeagueTeams(merged.teams);
            setTeamFormat({ runnersPerTeam: state.team.runnersPerTeam, teamsPerRace: state.team.teamsPerRace });
            setTeamRaces(state.team.racesPerLineup);
            setTeamTicked(new Set(merged.ids));
            setTeamFormatNotice(null);
            setGlobalsimLayout("mob");
          } else if (linkMode === "compare" && f.layout === "team") {
            let field: { runners: UmaState[]; teams?: TeamPreset["teams"] } | null = shared
              ? { runners: shared.runners, teams: shared.teams }
              : null;
            if (!field && f.preset && isBuiltinField(mobPresets, f.preset)) {
              const p = (mobPresets as any)[f.preset];
              field = { runners: p.runners.map(mobRunnerToUma) };
            }
            if (!field && f.preset && isTeamId(f.preset)) {
              const savedField = loadTeamPresets().find((t) => teamFieldId(t) === f.preset);
              if (savedField) field = savedField;
            }
            setGlobalsimLayout("mob");
            if (field) {
              const mig = migrateCompareTeamLayout(field, f.gate !== undefined && f.gate !== "auto", state.uma1, loadLeagueTeams());
              if (mig) {
                commitLeagueTeams(mig.teams);
                setTeamFormat({ runnersPerTeam: 3, teamsPerRace: 3 });
                setTeamRaces(mig.format.racesPerLineup);
                setTeamTicked(new Set(mig.ticked));
                setTeamFormatNotice(null);
                setMode("team");
              }
            }
          }
          // Restore hint levels (older links omit this → empty map = all zero).
          const linkOutfit = String((state.uma1 as any)?.outfitId ?? "");
          const linkMap = state.skillHints ? new Map(Object.entries(state.skillHints)) : new Map();
          if (hintSetsRef.current.career && hintSetsRef.current.career.outfitId === linkOutfit) {
            // The link shows its hints over the career outfit while the saved career keeps its own.
            setLinkHints({ outfitId: linkOutfit, hints: linkMap });
          } else {
            setLinkHints(null);
            setHintSets((prev) => editHintsFor(prev, linkOutfit, () => new Map(linkMap)));
          }
          setSelectedPresetId(null);
          appliedLinkRef.current = hash;
          verifyLinkNotice(previous, backupJustSaved);
          return;
        }
      }
      // No link state applied: show any restore point left by an earlier link.
      showSharedSetupNotice();
    }
    const firstMigrated = migratedForFirstLoad;
    migratedForFirstLoad = null;
    void loadFromHash(firstMigrated);
    return cleanupHashListener;
  }, []);

  // ============================================
  // HANDLERS
  // ============================================

  type UmaChange = { slot: 1 | 2; next: UmaState };

  // One place for every Uma 1 or Uma 2 replacement: load, paste, import,
  // Reset, Swap, Reset both, Open in Compare and career import all pass here.
  const applyUmaChanges = useCallback((
    changes: UmaChange[],
    options?: {
      lost?: (previous: { 1: UmaState; 2: UmaState }, next: { 1: UmaState; 2: UmaState }) => boolean;
      extraUndo?: () => void;
      text?: string;
      /** Copying forced positions changes the build too. */
      exact?: boolean;
    },
  ) => {
    if (!changes.length) return;
    const previous = { 1: uma1, 2: uma2 } as { 1: UmaState; 2: UmaState };
    const next = { ...previous };
    for (const change of changes) next[change.slot] = change.next;
    for (const change of changes) {
      if (change.slot === 1) setUma1(change.next);
      else setUma2(change.next);
    }
    const changedSlots = changes
      .filter((change) => !(options?.exact
        ? JSON.stringify(previous[change.slot]) === JSON.stringify(next[change.slot])
        : sameBuild(previous[change.slot], next[change.slot]))
        && !sameBuild(previous[change.slot], defaultUmaState))
      .map((change) => change.slot);
    const lost = options?.lost ? options.lost(previous, next) : changedSlots.length > 0;
    if (!lost) return;
    const text = options?.text
      ?? (changedSlots.length === 2 ? "Uma 1 and Uma 2 replaced." : `Uma ${changedSlots[0] ?? changes[0].slot} replaced.`);
    showUndoNotice({
      text,
      actionLabel: "Undo",
      timeout: UNDO_NOTICE_MS,
      onAction: () => {
        for (const change of changes) {
          if (change.slot === 1) setUma1(previous[1]);
          else setUma2(previous[2]);
        }
        options?.extraUndo?.();
      },
    });
  }, [uma1, uma2]);

  // Import race, Use as team: a three-trainer race makes three Team mode teams,
  // otherwise the other runners become a field and the mob layout races it.
  const handleRaceAsTeam = useCallback((c: RaceTeamChoice) => {
    let loadedAs = "Race loaded as a field.";
    let addedFieldId: string | null = null;
    const addedLeagueIds: string[] = [];
    let importedTicked: Set<string> | null = null;
    const previousFormat = teamFormat;
    const previousRaces = teamRaces;
    const previousTicked = new Set(teamTicked);
    const previousMode = mode;
    const previousLayout = globalsimLayout;
    const previousGate = globalsimGate;
    const previousFieldPreset = globalsimFieldPreset;
    const previousCourse = courseId;
    const previousPreset = selectedPresetId;
    const previousGround = ground;
    const previousWeather = weather;
    const previousSeason = season;
    const previousTime = time;
    const previousUma1 = uma1;

    const restore = () => {
      if (addedFieldId) {
        handleTeamsChange(mergeListsById(teamsRef.current, loadTeamPresets()).filter((t) => t.id !== addedFieldId));
      }
      let remainingTeams: LeagueTeam[] | null = null;
      if (addedLeagueIds.length > 0 || importedTicked !== null) {
        const removed = new Set(addedLeagueIds);
        remainingTeams = mergeListsById(leagueTeamsRef.current, loadLeagueTeams()).filter((t) => !removed.has(t.id));
        commitLeagueTeams(remainingTeams);
      }
      setTeamFormat(previousFormat);
      setTeamRaces(previousRaces);
      if (importedTicked) {
        const ticked = importedTicked;
        const teams = remainingTeams ?? mergeListsById(leagueTeamsRef.current, loadLeagueTeams());
        setTeamTicked((prev) => restoreImportTicks(prev, previousTicked, ticked, addedLeagueIds, teams.map((t) => t.id)));
      }
      setTeamFormatNotice(null);
      setMode(previousMode);
      setGlobalsimLayout(previousLayout);
      setGlobalsimGate(previousGate);
      setGlobalsimFieldPreset(previousFieldPreset);
      setCourseId(previousCourse);
      setSelectedPresetId(previousPreset);
      setGround(previousGround);
      setWeather(previousWeather);
      setSeason(previousSeason);
      setTime(previousTime);
      setUma1(previousUma1);
    };

    const applyRaceConditions = () => {
      if (!c.useConditions) return;
      setSelectedPresetId(null);
      if (c.race.courseId !== null) setCourseId(c.race.courseId);
      const k = c.race.conditions;
      if (k.ground) setGround(k.ground);
      if (k.weather) setWeather(k.weather);
      if (k.season) setSeason(k.season);
      if (k.time) setTime(k.time);
    };
    let applied = false;
    if (c.asTeams && c.team.teams) {
      const existing = mergeListsById(leagueTeamsRef.current, loadLeagueTeams());
      const existingIds = new Set(existing.map((t) => t.id));
      const names = leagueTeamNamesFor(c.race.label, existing.map((t) => t.name));
      const merged = leagueTeamsFromTaggedField(c.team.runners, c.team.teams, c.me.uma, existing, names);
      if (merged) {
        for (const t of merged.teams) if (!existingIds.has(t.id)) addedLeagueIds.push(t.id);
        if (merged.added > 0) commitLeagueTeams(merged.teams);
        else setLeagueTeams(merged.teams);
        importedTicked = new Set(merged.ids);
        setTeamFormat({ runnersPerTeam: 3, teamsPerRace: 3 });
        setTeamTicked(new Set(merged.ids));
        setTeamFormatNotice(null);
        if (c.loadMe) setUma1(c.me.uma);
        applyRaceConditions();
        setGlobalsimLayout("mob");
        setMode("team");
        loadedAs = `Race loaded as ${merged.ids.length} team${merged.ids.length === 1 ? "" : "s"}.`;
        applied = true;
      }
    }
    if (!applied) {
      const saved = mergeListsById(teamsRef.current, loadTeamPresets());
      const team: TeamPreset = {
        id: newTeamId(saved.map((t) => t.id)),
        name: uniqueName(c.team.name, saved.map((t) => t.name)),
        runners: c.team.runners,
        ...(c.team.teams ? { teams: c.team.teams } : {}),
      };
      addedFieldId = team.id;
      handleTeamsChange([...saved, team]);
      setGlobalsimFieldPreset(teamFieldId(team));
      if (c.loadMe) setUma1(c.me.uma);
      // Head-to-head would put Uma 2 in a gate and sit the last runner out.
      setGlobalsimLayout("mob");
      const g = fieldGate(c.me.gate, team.runners.length + 1);
      if (c.useGates && g !== null) setGlobalsimGate(g);
      applyRaceConditions();
      setTeamModalOpen(true);
    }
    setRaceImport(null);
    showUndoNotice({
      text: c.leftOut.length ? `${loadedAs} ${leftOutSentence(c.leftOut)}.` : loadedAs,
      actionLabel: "Undo",
      timeout: UNDO_NOTICE_MS,
      onAction: restore,
    });
  }, [
    handleTeamsChange, commitLeagueTeams, uma1, courseId, selectedPresetId, ground, weather,
    season, time, globalsimLayout, globalsimGate, globalsimFieldPreset, mode, teamFormat,
    teamRaces, teamTicked,
  ]);

  // Handler to apply a preset
  const handlePresetSelect = useCallback((presetId: number | null) => {
    setSelectedPresetId(presetId);
    if (presetId !== null) {
      const preset = presets.find((p) => p.id === presetId);
      if (preset) {
        setCourseId(preset.courseId);
        setGround(preset.ground);
        setWeather(preset.weather);
        setSeason(preset.season);
        setTime(preset.time);
      }
    }
  }, []);

  const handleUma1Change = useCallback((updates: Partial<UmaState>) => {
    setUma1((prev) => ({ ...prev, ...updates }));
  }, []);

  const handleUma1Load = useCallback((state: UmaState) => {
    applyUmaChanges([{ slot: 1, next: state }]);
  }, [applyUmaChanges]);

  const handleUma1Reset = useCallback(() => {
    applyUmaChanges([{ slot: 1, next: defaultUmaState }]);
  }, [applyUmaChanges]);

  const handleUma2Change = useCallback((updates: Partial<UmaState>) => {
    setUma2((prev) => ({ ...prev, ...updates }));
  }, []);

  const handleUma2Load = useCallback((state: UmaState) => {
    applyUmaChanges([{ slot: 2, next: state }]);
  }, [applyUmaChanges]);

  const handleUma2Reset = useCallback(() => {
    applyUmaChanges([{ slot: 2, next: defaultUmaState }]);
  }, [applyUmaChanges]);

  const handleResetAll = useCallback(() => {
    applyUmaChanges([
      { slot: 1, next: defaultUmaState },
      { slot: 2, next: defaultUmaState },
    ]);
  }, [applyUmaChanges]);

  // Copy Link, from the header Share button and the phone settings sheet. A short
  // notice says it worked. When the clipboard refuses, the link is shown so
  // it can be copied by hand.
  // A newer deploy than this page: offered as a reload (update-check.tsx).
  const update = useUpdateCheck();
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const shareNoticeTimer = useRef<number | null>(null);
  const handleCopyLink = useCallback(async () => {
    track("copy-link");
    const state: ShareableState = {
      courseId,
      ground,
      weather,
      season,
      time,
      samples,
      uma1,
      uma2,
      // Only persist non-zero hint levels to keep the link compact.
      skillHints: Object.fromEntries([...skillHints].filter(([, v]) => v > 0)),
      mode,
      // A user field exists only in this browser, so the link carries it.
      field: activeTeam
        ? { ...fieldSettings, team: { name: activeTeam.name, runners: activeTeam.runners, ...(activeTeam.teams ? { teams: activeTeam.teams } : {}) } }
        : fieldSettings,
    };
    // Team links carry their format and ticked teams, and only Team links use u2.
    if (mode === "team") {
      state.team = {
        runnersPerTeam: teamFormat.runnersPerTeam,
        teamsPerRace: teamFormat.teamsPerRace,
        racesPerLineup: teamRaces,
        teams: leagueTeamData(teamChosen),
      };
    }
    const { copied, url } = await copyShareableUrl(state);
    if (!copied && url) window.prompt("Copy this link:", url);
    if (shareNoticeTimer.current !== null) window.clearTimeout(shareNoticeTimer.current);
    setShareNotice(copied ? "Link copied" : url ? null : "Could not make a link");
    shareNoticeTimer.current = window.setTimeout(() => setShareNotice(null), 2500);
  }, [courseId, ground, weather, season, time, samples, uma1, uma2, skillHints, mode, fieldSettings, activeTeam, teamFormat, teamRaces, teamChosen]);

  const handleSwapUmas = useCallback(() => {
    applyUmaChanges(
      [
        { slot: 1, next: uma2 },
        { slot: 2, next: uma1 },
      ],
      {
        lost: (previous) => JSON.stringify(previous[1]) !== JSON.stringify(previous[2]),
        text: "Uma 1 and Uma 2 swapped.",
      },
    );
  }, [uma1, uma2, applyUmaChanges]);

  // Copy the full build, forced skill positions included, with Undo.
  const handleCopyUma = useCallback((from: 1 | 2) => {
    const source = from === 1 ? uma1 : uma2;
    const target = from === 1 ? 2 : 1;
    const copy: UmaState = {
      ...source,
      skills: [...source.skills],
      forcedSkillPositions: { ...source.forcedSkillPositions },
    };
    applyUmaChanges([{ slot: target, next: copy }], { exact: true });
  }, [uma1, uma2, applyUmaChanges]);

  const handleHintChange = useCallback((id: string, hint: number) => {
    if (linkHintsActive) {
      setLinkHints((prev) => prev && { ...prev, hints: withHintLevel(prev.hints, id, hint) });
      return;
    }
    setHintSets((prev) => editHintsFor(prev, activeOutfitId, (map) => withHintLevel(map, id, hint)));
  }, [activeOutfitId, linkHintsActive]);
  const handleResetHints = useCallback(() => {
    if (linkHintsActive) {
      setLinkHints((prev) => prev && { ...prev, hints: new Map() });
      return;
    }
    setHintSets((prev) => editHintsFor(prev, activeOutfitId, () => new Map()));
  }, [activeOutfitId, linkHintsActive]);

  // Optimizer "Open in Compare": copy the uma the run optimized and apply the
  // build's added skills (group-exclusive, same rule as the chart
  // double-click) as Uma 1, the slot a career import fills, so Uma 2 stays free
  // for the uma to compare against.
  const handleOpenInCompare = useCallback((addedSkillIds: string[], baseUma?: UmaState) => {
    const base = baseUma ?? optimizerUma;
    let skills = [...base.skills];
    for (const skillId of addedSkillIds) {
      const groupId = (skillmeta as Record<string, { groupId?: string }>)[skillId]?.groupId;
      if (!groupId) continue;
      skills = skills.filter((id) => (skillmeta as Record<string, { groupId?: string }>)[id]?.groupId !== groupId);
      if (!skills.includes(skillId)) skills.push(skillId);
    }
    const built = { ...base, skills };
    const previousOpened = openedBuild;
    // The optimizer goes on from the uma it holds now, which a style change
    // after the run can have moved past the one this build was made for.
    setOpenedBuild({ base: buildInUma1 ? optimizerUma : base, built });
    setMode("compare");
    setActiveUmaTab(1);
    applyUmaChanges([{ slot: 1, next: built }], {
      extraUndo: () => setOpenedBuild(previousOpened),
      text: "Uma 1 replaced.",
    });
  }, [uma1, optimizerUma, buildInUma1, openedBuild, applyUmaChanges]);

  // The Uma 2 tab is drawn only in Compare mode. Leaving Compare with it
  // selected would leave the drawer empty, so fall back to Uma 1.
  useEffect(() => {
    if (mode !== "compare" && activeUmaTab === 2) setActiveUmaTab(1);
  }, [mode, activeUmaTab]);

  // Categories sent with each run event (course, distance, ground, style, preset).
  useEffect(() => {
    const course = courseData[courseId];
    const preset = selectedPresetId == null ? null : presets.find((p) => p.id === selectedPresetId);
    const kind = preset?.type === EventType.LOH ? "LOH" : "CM";
    setRunContext({
      courseId,
      trackName: course ? tracknames[course.raceTrackId]?.[1] : undefined,
      distance: course?.distance,
      distanceType: course?.distanceType,
      surface: course?.surface,
      ground,
      strategy: uma1.strategy,
      preset: preset ? { key: `${kind}-${preset.id}`, title: `${kind} ${preset.id} - ${preset.name}` } : null,
    });
  }, [courseId, ground, uma1.strategy, selectedPresetId]);

  // A career import replaces the fields it carries and swaps in the career's
  // hints, parking the user's own set. The merged build goes through the
  // validator, so a rejected file leaves the previous uma alone.
  const handleImportCareer = useCallback((imp: CareerImport, career: StoredCareer, previousCareer: StoredCareer | null) => {
    track("career-import");
    const previousHintSets = hintSets;
    const previousLinkHints = linkHints;
    const previousOpened = openedBuild;
    const nextUma = validateAndParseUmaJson(mergeCareerUma(uma1, imp)) ?? uma1;
    const nextHintSets = setCareerHints(hintSets, career.outfitId, imp.hints);
    const hintsChanged = !sameHintSets(previousHintSets, nextHintSets) || previousLinkHints !== null;
    // An import after buying the build can match it exactly, and is then the real uma.
    setOpenedBuild(null);
    setLinkHints(null);
    setHintSets(nextHintSets);
    applyUmaChanges([{ slot: 1, next: nextUma }], {
      extraUndo: () => {
        setHintSets(previousHintSets);
        setLinkHints(previousLinkHints);
        setOpenedBuild(previousOpened);
        optimizerControl.current?.restoreCareer(previousCareer);
      },
      lost: (previous, next) => {
        const umaLost = !sameBuild(previous[1], next[1]) && !sameBuild(previous[1], defaultUmaState);
        const hintsLost = hintsChanged && (hintSetsHaveHints(previousHintSets) || previousLinkHints !== null);
        return umaLost || hintsLost;
      },
      text: "Uma 1 replaced.",
    });
  }, [uma1, hintSets, linkHints, openedBuild, applyUmaChanges]);

  const handleClearCareer = useCallback((previousCareer: StoredCareer | null) => {
    const previousHintSets = hintSets;
    const previousLinkHints = linkHints;
    setLinkHints(null);
    setHintSets((prev) => clearCareerHints(prev));
    showUndoNotice({
      text: "Career cleared.",
      actionLabel: "Undo",
      timeout: UNDO_NOTICE_MS,
      onAction: () => {
        setHintSets(previousHintSets);
        setLinkHints(previousLinkHints);
        optimizerControl.current?.restoreCareer(previousCareer);
      },
    });
  }, [hintSets, linkHints]);

  const handleFastLearnerChange = useCallback((on: boolean) => {
    setUma1((prev) => withFastLearner(prev, on));
    if (buildInUma1) setOpenedBuild((prev) => applyFastLearnerToOpened(prev, on));
  }, [buildInUma1]);

  const handleRestoreOptimizerUma = useCallback((restoredUma: UmaState) => {
    const previousOpened = openedBuild;
    setOpenedBuild(null);
    applyUmaChanges([{ slot: 1, next: restoredUma }], {
      extraUndo: () => setOpenedBuild(previousOpened),
      text: "Uma 1 restored from that run.",
    });
  }, [openedBuild, applyUmaChanges]);

  const applyCareerCourseFix = useCallback((career: StoredCareer, fix: CourseAptitudeFix, setCareer?: (career: StoredCareer) => void) => {
    const applied = { label: fix.toLabel, surface: fix.surface, distance: fix.distance };
    const next: StoredCareer = {
      ...career,
      ...(career.aptitudes ? { aptitudes: { ...career.aptitudes, applied } } : {}),
      summary: `${career.summary.split(" · aptitudes for ")[0]} · aptitudes for ${fix.toLabel}`,
    };
    if (setCareer) setCareer(next);
    setUma1((prev) => withCourseGrades(prev, fix.surface, fix.distance));
    if (buildInUma1) setOpenedBuild((prev) => applyCourseGradesToOpened(prev, fix.surface, fix.distance));
  }, [buildInUma1]);

  const renderCareerCourseFix = (career: StoredCareer, setCareer?: (career: StoredCareer) => void) => (
    <CareerCourseFix
      career={career}
      outfitId={String(optimizerUma.outfitId ?? "")}
      course={courseData[courseId]}
      surface={optimizerUma.surfaceAptitude}
      distance={optimizerUma.distanceAptitude}
      onApply={(fix) => applyCareerCourseFix(career, fix, setCareer)}
    />
  );

  // Skill info popover state
  const [popoverSkillId, setPopoverSkillId] = useState<string | null>(null);

  // Add skill from chart table (double-click)
  const handleAddSkillFromChart = useCallback((skillId: string) => {
    const groupId = skillmeta[skillId]?.groupId;
    if (!groupId) return;

    setUma1((prev) => {
      // Remove any existing skill in the same group, then add the new skill
      const filteredSkills = prev.skills.filter(
        (id) => skillmeta[id]?.groupId !== groupId,
      );
      return { ...prev, skills: [...filteredSkills, skillId] };
    });
  }, []);

  // Show skill info popover (click on skill icon)
  const handleShowSkillInfo = useCallback((skillId: string) => {
    setPopoverSkillId(skillId);
  }, []);

  const handleHideSkillFromChart = useCallback((skillId: string) => {
    setHiddenSkills((prev) => {
      const next = new Set(prev);
      next.add(skillId);
      return next;
    });
  }, []);

  // Close skill info popover on outside click
  useEffect(() => {
    const handleClick = () => setPopoverSkillId(null);
    document.body.addEventListener("click", handleClick);
    return () => document.body.removeEventListener("click", handleClick);
  }, []);

  // Notification banner — set NOTIFICATION_ID to show, or '' to hide
  const NOTIFICATION_ID = '';

  const [showNotification, setShowNotification] = useState(
    () => NOTIFICATION_ID !== '' && savedPrefs.current.notificationDismissed !== NOTIFICATION_ID,
  );

  const dismissNotification = useCallback(() => {
    setShowNotification(false);
    savePreferences({ notificationDismissed: NOTIFICATION_ID });
  }, []);

  // Publish where the control bar (+ the open Advanced strip) ends on screen as
  // --header-bottom. Nothing static can match it: the bar wraps to two or three
  // bands by width, the strip toggles, a banner shifts the bar down, and below
  // 1920px the page scrolls the bar away. The fixed drawers hang from this var,
  // so a stale value buries their headers under the bar (it sits above them).
  useEffect(() => {
    const root = document.documentElement;
    let raf = 0;
    let last = -1;
    const measure = () => {
      raf = 0;
      const header = document.querySelector(".v2-header");
      if (!header) return;
      const strip = document.querySelector(".v2-advanced-strip");
      const bottom = Math.max(
        0,
        Math.round(
          Math.max(
            header.getBoundingClientRect().bottom,
            strip?.getBoundingClientRect().bottom ?? 0,
          ),
        ),
      );
      if (bottom === last) return;
      last = bottom;
      root.style.setProperty("--header-bottom", `${bottom}px`);
    };
    // Coalesce: a resize/zoom pass fires the observer many times per frame.
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    schedule();
    const ro = new ResizeObserver(schedule);
    for (const el of [
      document.querySelector(".v2-header"),
      document.querySelector(".v2-advanced-strip"),
    ]) {
      if (el) ro.observe(el);
    }
    window.addEventListener("resize", schedule);
    // Scrolling measures at once: deferred a frame, the drawers trail the bar.
    window.addEventListener("scroll", measure, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", measure);
    };
  }, [advancedOpen, showNotification]);

  // Mobile view change handler
  const handleMobileViewChange = useCallback((view: MobileView) => {
    setMobileView(view);
    // Close all drawers first
    setUmaDrawerOpen(false);
    setFeedbackDrawerOpen(false);
    setMobileSettingsOpen(false);

    // Open the appropriate drawer/panel
    switch (view) {
      case "uma":
        if (mode === "team") {
          const id = (teamEditingId && leagueTeams.some((t) => t.id === teamEditingId))
            ? teamEditingId
            : (teamChosen[0] ?? leagueTeams[0])?.id;
          if (id) {
            setTeamEditingId(id);
            setTeamDrawerTab(0);
            setTeamDrawerUmas(false);
            setTeamNotice("");
          }
        }
        setUmaDrawerOpen(true);
        break;
      case "settings":
        setMobileSettingsOpen(true);
        break;
      case "track":
      default:
        // Just close everything, show track
        break;
    }
  }, [mode, teamEditingId, leagueTeams, teamChosen]);

  // GlobalSim worker-pool entry (Phase 4): the same bundler URL pattern as the
  // classic simWorker, and idle sessions come back from the warm cache.
  // Declared before handleRunSkillChart and handleRunSimulation, which use it.
  const globalsimWorkerFactory: WorkerFactory = useMemo(
    () =>
      simServerOnline
        ? simSessionFactory(simServerUrl, simServerToken)
        : browserWorkerFactory(
            () =>
              new Worker(new URL("./engines/globalsim/globalsim.worker.ts", import.meta.url), {
                type: "module",
              }),
          ),
    [simServerOnline, simServerUrl, simServerToken],
  );

  // The extra gpu lane's factory: one pinned gpu session, offered only when the
  // server reported a usable GPU. Without it the pools stay all-CPU.
  const globalsimGpuFactory: (WorkerFactory & { prewarm?: () => void; gated?: boolean }) | undefined = useMemo(
    () =>
      simServerOnline && simServerGpu
        ? simGpuFactory(simServerUrl, simServerToken, simServerGated)
        : undefined,
    [simServerOnline, simServerGpu, simServerGated, simServerUrl, simServerToken],
  );

  // Candidate skills for the Skill tab and the Skill Optimizer: one split for
  // both, with every dropped skill and its reason (pool-exclusions.tsx).
  const poolFor = useCallback((uma: UmaState): PoolSplit => {
    const course = courseData[courseId];
    if (!course) return { kept: [], out: [] };
    const baseSkills = getBaseSkillsToTest(uma, hideNotInGame);
    return partitionPool(
      baseSkills,
      uma,
      course,
      { ground, weather, season, time },
      globalsimSkillIds,
    );
  }, [
    courseId,
    ground,
    weather,
    season,
    time,
    hideNotInGame,
    globalsimSkillIds,
  ]);
  const skillPool = useMemo(() => poolFor(uma1), [poolFor, uma1]);
  const optimizerPool = useMemo(
    () => (optimizerUma === uma1 ? skillPool : poolFor(optimizerUma)),
    [optimizerUma, uma1, skillPool, poolFor],
  );
  // The optimizer spends SP, and an evolution is never bought: the chart's
  // evolved rows stay out of its candidates.
  const optimizerCandidates = useMemo(
    () => optimizerPool.kept.filter((id) => !isEvolvedSkill(id)),
    [optimizerPool],
  );

  // Run skill chart via 4 workers
  // GlobalSim chart (Phase 5): AbortController per run — starting a new run
  // cancels the previous pool (terminate workers, drop queues, reject).
  const chartAbortRef = useRef<AbortController | null>(null);
  const chartInputRef = useRef<any>(null);
  // What the chart on screen measured. Once the build, course, conditions or
  // field change, the table is marked stale instead of passing for current.
  const chartSetupKey = JSON.stringify([stripFastLearner(stripForcedSkillPositions(uma1)), courseId, ground, weather, season, time, mobPresetKey(activeMobPreset), globalsimGate]);
  const [chartRunKey, setChartRunKey] = useState<string | null>(null);
  // The same for Compare: both umas, the layout and run settings matter there too.
  const compareSetupKey = compareRunKey({
    base: [stripFastLearner(stripForcedSkillPositions(uma1)), stripFastLearner(stripForcedSkillPositions(uma2)), courseId, ground, weather, season, time, mobPresetKey(activeMobPreset), globalsimGate, globalsimLayout],
    samples,
  });
  const [compareRunKeyValue, setCompareRunKey] = useState<string | null>(null);
  const [compareRunSeed, setCompareRunSeed] = useState<number | null>(null);
  const compareStale = compareResultsStale(compareRunKeyValue, compareSetupKey, compareRunSeed, autoSeed, seed);
  const handleRunSkillChart = useCallback((runSeed: number) => {
    chartAbortRef.current?.abort();
    chartAbortRef.current = null;
    setChartPreviousRun(skillChartResultsRef.current.size > 0);
    setChartRunning(true);
    chartStartedAtRef.current = Date.now();
    track("skill-chart-run");
    setCompletedWorkers(0);
    setSkillChartProgress({});
    setSelectedSkillForChart(""); // Clear selection when starting new run
    setGlobalsimError(null); // superseded by this run
    const newKey = chartSetupKey;
    let produced = false;
    let runInput: any = null;
    const finishRows = (rows: SkillChartResult[], useInput: boolean) => {
      produced = true;
      if (useInput) chartInputRef.current = runInput;
      setSkillChartResults((prev) => mergeChartResults(prev, rows));
      setChartRunKey(newKey);
      setChartPreviousRun(false);
      setChartStopped(false);
    };
    const markRows = (rows: SkillChartResult[]) => {
      if (!rows.length) return;
      finishRows(rows, true);
    };

    const course = courseData[courseId];
    if (!course) {
      console.error("[V2] Course not found:", courseId);
      setChartPreviousRun(false);
      setChartRunning(false);
      setGlobalsimError("Course unavailable. Pick another course.");
      return;
    }

    // The skills to test: the shared split, plus anything the user put back
    // from the exclusion list. Not-in-game skills were already left out of the
    // base list, so no sim time goes to rows the chart would hide anyway.
    setSkillChartLateOut([]);
    const activateableSkills = applyExclusions(
      skillPool.kept,
      skillPool.out,
      chartFocusOn,
      chartIncluded,
    );

    if (activateableSkills.length === 0) {
      console.warn("[V2] No activateable skills found for this course");
      setChartPreviousRun(false);
      setChartRunning(false);
      setGlobalsimError("No skill to test in this race.");
      return;
    }

    // GlobalSim chart: the chart runs through the wasm worker pool — a shared
    // per-seed baseline + one "+skill" variant per candidate, paired by seed.
    // Candidates are already activateable + coverage-filtered above.
    {
      const controller = new AbortController();
      chartAbortRef.current = controller;
      (async () => {
        // The skill table is mandatory in GlobalSim mode: without it the
        // coverage gate is off (unknown skills reach the engine, every
        // supplement-id job fails and the run ends with n=0). Never run
        // degraded — await the table, then fail visibly.
        if (globalsimTableFailed) {
          throw new Error(GLOBALSIM_TABLE_FAIL_MSG);
        }
        const skillTable = globalsimSkillTable ?? (await loadGlobalsimSkillTable());
        if (!skillTable) {
          setGlobalsimTableFailed(true);
          throw new Error(GLOBALSIM_TABLE_FAIL_MSG);
        }
        const knownSkillIds = globalsimSkillIds ?? new Set(Object.keys(skillTable));
        const courseIds = await loadGlobalsimCourseIds();
        if (!courseIds) {
          throw new Error(
            COURSE_TABLE_FAIL_MSG,
          );
        }
        // UmaState → HorseState, same conversion as the GlobalSim compare path.
        const toHorseState = (u: typeof uma1) => {
          const w: any = convertUmaStateForWorker(u);
          return new HorseState({
            ...w,
            starCount: (u as any).starCount,
            uniqueLv: (u as any).uniqueLv,
          })
            .set("skills", fromJS(w.skills))
            .set("forcedSkillPositions", ImmMap(w.forcedSkillPositions || {}));
        };
        const chartSkills = activateableSkills.filter((id) => knownSkillIds.has(id));
        // Listed like every other exclusion, so nothing leaves the chart unseen.
        const lateOut = activateableSkills.filter((id) => !knownSkillIds.has(id));
        if (lateOut.length) {
          setSkillChartLateOut(lateOut.map((id) => ({ id, kind: "engine" as const, reason: "can't be simulated yet" })));
        }
        if (chartSkills.length === 0) throw new Error("None of these skills can be simulated yet.");
        const chartPlan = chartSamplePlan(chartRaces);
        setSkillChartProgress({ 0: { round: 1, total: chartPlan.fastMode ? 1 : 2 } });
        // What the per-row track view replays: the chart's own build, course,
        // conditions, field and seed, so a row's curves match its numbers.
        runInput = {
          uma: toHorseState(uma1),
          courseId,
          distance: course.distance,
          ground,
          weather,
          season,
          time,
          knownSkillIds,
          skillData: skillTable,
          courseIds,
          mobPreset: activeMobPreset,
          fixedGate: globalsimGate === "auto" ? undefined : globalsimGate,
          seedBase: runSeed,
        };
        // Paired draws are the chart's default (chart.ts): baseline and every
        // variant share their (seed, position, skill) streams — no toggle.
        const rows = await runGlobalsimSkillChart({
          uma: toHorseState(uma1),
          // Coverage filter by the awaited table (the split's filter was a
          // no-op while the table was still in flight).
          skills: chartSkills,
          courseId,
          distance: course.distance,
          ground,
          weather,
          season,
          time,
          grade: Grade.G1,
          knownSkillIds,
          skillData: skillTable,
          courseIds,
          mobPreset: activeMobPreset,
          fixedGate: globalsimGate === "auto" ? undefined : globalsimGate,
          // The seed shown in the box, 0 included, so a chart can be re-run.
          seedBase: runSeed,
          // The chart's own race count, separate from Compare's Samples.
          sampleCount: chartPlan.sampleCount,
          fastMode: chartPlan.fastMode,
          threads: serverAwareThreadCount(globalsimThreads, simServerOnline),
          workerFactory: globalsimWorkerFactory,
          cpuFactory: globalsimWorkerFactory,
          gpuFactory: globalsimGpuFactory,
          // Streaming rows → the existing chart table (fills progressively).
          // Unchanged skills keep their row object, so only changed rows repaint.
          onProgress: markRows,
          // Reuses the classic per-worker round progress display (id 0).
          onRound: (round, total) =>
            setSkillChartProgress({ 0: { round, total } }),
          onStats: (s) => setLastSimJob({ label: "Skill chart", ...s }),
          signal: controller.signal,
        });
        if (rows.length) markRows(rows);
        else finishRows(rows, false);
        console.log("[GlobalSim] skill chart finished:", rows.length, "skills");
      })()
        .catch((e) => {
          if ((e as any)?.name === "AbortError") {
            if (chartAbortRef.current === controller && produced) setChartStopped(true);
            return; // stopped, or superseded by a new run
          }
          console.error("[GlobalSim] skill chart failed:", e);
          // Surface it: the chart pane otherwise just sits at its empty state.
          setGlobalsimError(e instanceof Error ? e.message : String(e));
        })
        .finally(() => {
          // A superseded run must not clear the newer run's state.
          if (chartAbortRef.current !== controller) return;
          chartAbortRef.current = null;
          setChartPreviousRun(false);
          setChartRunning(false);
        });
      return;
    }
  }, [
    courseId,
    ground,
    weather,
    season,
    time,
    uma1,
    chartRaces,
    globalsimSkillIds,
    globalsimSkillTable,
    globalsimTableFailed,
    activeMobPreset,
    globalsimGate,
    globalsimLayout,
    globalsimThreads,
    simServerOnline,
    globalsimWorkerFactory,
    globalsimGpuFactory,
    skillPool,
    chartFocusOn,
    chartIncluded,
    chartSetupKey,
  ]);

  const teamPreflight = useCallback((): string | null => {
    if (globalsimTableFailed) return GLOBALSIM_TABLE_FAIL_MSG;
    const chosen = teamChosen;
    let problem = runProblem(chosen.length, teamFormat, teamRaces);
    if (!problem) {
      for (const team of chosen) {
        const sizeProblem = teamSizeProblem(team.runners.length, teamFormat.runnersPerTeam);
        if (sizeProblem) {
          problem = `${team.name}: ${sizeProblem}`;
          break;
        }
      }
    }
    return problem;
  }, [globalsimTableFailed, teamChosen, teamFormat, teamRaces]);

  // Team mode races the current course and conditions on the Compare workers,
  // with the run's seed drawn like Compare's.
  const startTeamRun = useCallback(() => {
    const problem = teamPreflight();
    if (problem) {
      setGlobalsimError(problem);
      return;
    }
    const chosen = teamChosen;
    const runSeed = autoSeed ? Math.floor(Math.random() * 0xFFFFFFFF) : seed;
    if (autoSeed) setSeed(runSeed);
    setGlobalsimError(null);
    setTeamPreviousRun(teamResultsRef.current !== null);
    setTeamLive(null);
    const setup: TeamRunSetup = {
      courseId,
      ground,
      weather,
      season,
      time,
      seed: runSeed,
      runnersPerTeam: teamFormat.runnersPerTeam,
      teamsPerRace: teamFormat.teamsPerRace,
      racesPerLineup: teamRaces,
      teams: chosen.map((t) => ({ id: t.id, runners: t.runners.map((u) => ({ ...u })) })),
    };
    const runMeta = { roster: chosen, baseline: lastTeamRunRef.current, setup };
    const newKey = teamSetupKey;
    setTeamRunning(true);
    teamStartedAtRef.current = Date.now();
    const controller = new AbortController();
    teamAbortRef.current = controller;
    (async () => {
      try {
        if (globalsimTableFailed) throw new Error(GLOBALSIM_TABLE_FAIL_MSG);
        const skillTable = globalsimSkillTable ?? (await loadGlobalsimSkillTable());
        if (!skillTable) {
          setGlobalsimTableFailed(true);
          throw new Error(GLOBALSIM_TABLE_FAIL_MSG);
        }
        const courseIds = await loadGlobalsimCourseIds();
        if (!courseIds) throw new Error(COURSE_TABLE_FAIL_MSG);
        const res = await runGlobalsimLeague({
          teams: chosen,
          runnersPerTeam: teamFormat.runnersPerTeam,
          teamsPerRace: teamFormat.teamsPerRace,
          racesPerLineup: teamRaces,
          seedBase: runSeed,
          courseId,
          distance: (courseData as any)[courseId]?.distance ?? 2000,
          ground,
          weather,
          season,
          time,
          grade: Grade.G1,
          knownSkillIds: globalsimSkillIds ?? new Set(Object.keys(skillTable)),
          skillData: skillTable,
          courseIds,
          paired: false,
          threads: serverAwareThreadCount(globalsimThreads, simServerOnline),
          workerFactory: globalsimWorkerFactory,
          cpuFactory: globalsimWorkerFactory,
          gpuFactory: globalsimGpuFactory,
          signal: controller.signal,
          onProgress: (partial) => {
            if (teamAbortRef.current !== controller) return;
            setTeamLive(partial);
            setTeamResults(partial);
            setTeamRunMeta(runMeta);
            setTeamRunKey(newKey);
            setTeamPreviousRun(false);
          },
          onStats: (st) => setLastSimJob({ label: "Team", ...st }),
        });
        if (teamAbortRef.current !== controller) return;
        setTeamLive(null);
        setTeamResults(res);
        setTeamRunMeta(runMeta);
        setTeamRunKey(newKey);
        setTeamPreviousRun(false);
        const winRate: Record<string, number> = {};
        res.standings.forEach((row) => {
          const team = chosen[row.team];
          if (team) winRate[team.id] = row.winRate;
        });
        lastTeamRunRef.current = { ...setup, winRate };
      } catch (e) {
        if ((e as { name?: string } | null)?.name === "AbortError") return;
        console.error("[GlobalSim] team run failed:", e);
        setGlobalsimError(e instanceof Error ? e.message : String(e));
      } finally {
        if (teamAbortRef.current === controller) {
          teamAbortRef.current = null;
          setTeamLive(null);
          setTeamPreviousRun(false);
          setTeamRunning(false);
        }
      }
    })();
  }, [
    globalsimTableFailed, globalsimSkillTable, globalsimSkillIds, autoSeed, seed, courseId, ground, weather, season, time,
    globalsimThreads, simServerOnline, globalsimWorkerFactory, globalsimGpuFactory, teamChosen, teamFormat, teamRaces, teamSetupKey,
  ]);
  const teamCourseLabel = useMemo(() => {
    const course = (courseData as any)[courseId];
    const trackName = course ? tracknames[course.raceTrackId]?.[1] : undefined;
    return course ? `${trackName ?? "course " + courseId} ${course.distance}m` : `course ${courseId}`;
  }, [courseId]);

  const showRunNote = useCallback((text: string) => {
    setRunNote(text);
    if (runNoteTimer.current) window.clearTimeout(runNoteTimer.current);
    runNoteTimer.current = window.setTimeout(() => {
      setRunNote(null);
      runNoteTimer.current = null;
    }, 8000);
  }, []);

  const showRunError = useCallback((message: string) => {
    setGlobalsimError(message);
    setErrorRevealTick((n) => n + 1);
  }, []);

  const startedAtOf = useCallback((kind: RunKind): number | null => (
    kind === "optimizer" ? optimizerStartedAtRef.current
      : kind === "compare" ? compareStartedAtRef.current
      : kind === "skill" ? chartStartedAtRef.current
      : teamStartedAtRef.current
  ), []);

  const stopRunKind = useCallback((kind: RunKind) => {
    if (kind === "optimizer") optimizerControl.current?.stop();
    else if (kind === "compare") compareAbortRef.current?.abort();
    else if (kind === "skill") chartAbortRef.current?.abort();
    else teamAbortRef.current?.abort();
  }, []);

  const comparePreflight = useCallback((): string | null => {
    // Refuse a broken field instead of racing the Default field.
    if (activeTeam && activeField.errors.length) {
      return `The field "${activeTeam.name}" can't run: ${activeField.errors.join(" ")} Fix it in Edit field or pick another.`;
    }
    if (!(courseData as any)[courseId]) return "Course unavailable. Pick another course.";
    if (globalsimTableFailed) return GLOBALSIM_TABLE_FAIL_MSG;
    return null;
  }, [activeTeam, activeField, courseId, globalsimTableFailed]);

  const skillPreflight = useCallback((): string | null => {
    if (globalsimTableFailed) return GLOBALSIM_TABLE_FAIL_MSG;
    if (!(courseData as any)[courseId]) return "Course unavailable. Pick another course.";
    const activateableSkills = applyExclusions(skillPool.kept, skillPool.out, chartFocusOn, chartIncluded);
    if (!activateableSkills.length) return "No skill to test in this race.";
    if (globalsimSkillIds && !activateableSkills.some((id) => globalsimSkillIds.has(id))) {
      return "None of these skills can be simulated yet.";
    }
    return null;
  }, [globalsimTableFailed, courseId, skillPool, chartFocusOn, chartIncluded, globalsimSkillIds]);

  const preflightForMode = useCallback((target: RunKind): string | null => {
    if (target === "optimizer") {
      if (!optimizerControl.current) return "Optimizer still loading.";
      return optimizerControl.current.preflight();
    }
    if (target === "compare") return comparePreflight();
    if (target === "skill") return skillPreflight();
    return teamPreflight();
  }, [comparePreflight, skillPreflight, teamPreflight]);

  const closeUmaEditor = useCallback(() => {
    setUmaDrawerOpen(false);
    setMobileView((v) => (v === "uma" ? "track" : v));
  }, []);

  const startCompare = useCallback(() => {
    setGlobalsimError(null);
    const runSeed = autoSeed ? Math.floor(Math.random() * 0xFFFFFFFF) : seed;
    if (autoSeed) setSeed(runSeed);
    const newKey = compareRunKey({
      base: [stripFastLearner(stripForcedSkillPositions(uma1)), stripFastLearner(stripForcedSkillPositions(uma2)), courseId, ground, weather, season, time, mobPresetKey(activeMobPreset), globalsimGate, globalsimLayout],
      samples,
    });
    setCompareRunning(true);
    setComparePreviousRun(resultsRef.current !== null);
    compareStartedAtRef.current = Date.now();
    track("compare-run");
    // Runners as they raced, so results keep their names.
    const runRoster = {
      uma1,
      uma2,
      runners: activeTeam ? activeTeam.runners : (activeMobPreset.runners as any[]).map(mobRunnerToUma),
      layout: globalsimLayout,
    };
    const controller = new AbortController();
    compareAbortRef.current = controller;
    let produced = false;
    (async () => {
      try {
        // Missing skill table fails visibly instead of running degraded.
        if (globalsimTableFailed) {
          throw new Error(GLOBALSIM_TABLE_FAIL_MSG);
        }
        const skillTable = globalsimSkillTable ?? (await loadGlobalsimSkillTable());
        if (!skillTable) {
          setGlobalsimTableFailed(true);
          throw new Error(GLOBALSIM_TABLE_FAIL_MSG);
        }
        const knownSkillIds = globalsimSkillIds ?? new Set(Object.keys(skillTable));
        const courseIds = await loadGlobalsimCourseIds();
        if (!courseIds) {
          throw new Error(
            COURSE_TABLE_FAIL_MSG,
          );
        }
        // GlobalSim conversion, plus unique skill level.
        const toHorseState = (u: typeof uma1) => {
          const w: any = convertUmaStateForWorker(u);
          return new HorseState({
            ...w,
            starCount: (u as any).starCount,
            uniqueLv: (u as any).uniqueLv,
          })
            .set("skills", fromJS(w.skills))
            .set("forcedSkillPositions", ImmMap(w.forcedSkillPositions || {}));
        };
        const res = await runGlobalsimCompare({
          uma1: toHorseState(uma1),
          uma2: toHorseState(uma2),
          courseId,
          distance: (courseData as any)[courseId]?.distance ?? 2000,
          ground,
          weather,
          season,
          time,
          grade: Grade.G1,
          knownSkillIds,
          skillData: skillTable,
          courseIds,
          mobPreset: activeMobPreset,
          fixedGate: globalsimGate === "auto" ? undefined : globalsimGate,
          fieldLayout: globalsimLayout,
          fieldRecords: true,
          paired: true,
          seedBase: runSeed,
          sampleCount: samples,
          signal: controller.signal,
          threads: serverAwareThreadCount(globalsimThreads, simServerOnline),
          workerFactory: globalsimWorkerFactory,
          cpuFactory: globalsimWorkerFactory,
          gpuFactory: globalsimGpuFactory,
          // Partial results in the shape the pane expects.
          onProgress: (partial) => {
            produced = true;
            setResults(partial as any);
            setCompareRoster(runRoster);
            setCompareRunKey(newKey);
            setCompareRunSeed(runSeed);
            setCompareRunCourseId(courseId);
            setComparePreviousRun(false);
            setCompareStopped(false);
          },
          onStats: (s) => setLastSimJob({ label: "Compare", ...s }),
        });
        setCompareStopped(false);
        console.log("[GlobalSim] compare finished:", res.globalsim);
      } catch (e) {
        if ((e as any)?.name === "AbortError") {
          if (compareAbortRef.current === controller && produced) setCompareStopped(true);
          return; // stopped: keep what streamed in
        }
        console.error("[GlobalSim] compare failed:", e);
        // Show the failure, since the pane would sit empty.
        showRunError(e instanceof Error ? e.message : String(e));
      } finally {
        if (compareAbortRef.current === controller) {
          compareAbortRef.current = null;
          setComparePreviousRun(false);
          setCompareRunning(false);
        }
      }
    })();
  }, [
    autoSeed, seed, uma1, uma2, courseId, ground, weather, season, time, activeMobPreset,
    globalsimGate, globalsimLayout, samples, activeTeam, globalsimSkillIds,
    globalsimSkillTable, globalsimTableFailed, globalsimThreads, simServerOnline,
    globalsimWorkerFactory, globalsimGpuFactory, showRunError,
  ]);

  const startSkill = useCallback(() => {
    setGlobalsimError(null);
    const runSeed = autoSeed ? Math.floor(Math.random() * 0xFFFFFFFF) : seed;
    if (autoSeed) setSeed(runSeed);
    handleRunSkillChart(runSeed);
  }, [autoSeed, seed, handleRunSkillChart]);

  const startOptimizer = useCallback(() => {
    setGlobalsimError(null);
    // Auto-reroll sends the new seed directly, since state lands after run starts.
    optimizerStartedAtRef.current = Date.now();
    if (autoSeed) {
      const next = Math.floor(Math.random() * 0xFFFFFFFF);
      setSeed(next);
      optimizerControl.current?.run(next);
    } else optimizerControl.current?.run();
  }, [autoSeed]);

  const beginRun = useCallback((target: RunKind): boolean => {
    const pre = preflightForMode(target);
    if (pre) {
      if (target !== "optimizer" || !optimizerControl.current) showRunError(pre);
      return false;
    }
    closeUmaEditor();
    // A run is when an old page meets a newer engine, so look for a deploy now.
    update.check();
    revealCancelRef.current?.();
    revealCancelRef.current = revealOnce(() => visibleElement(runRevealSelector(target)));
    if (target === "optimizer") startOptimizer();
    else if (target === "team") startTeamRun();
    else if (target === "compare") startCompare();
    else startSkill();
    return true;
  }, [preflightForMode, showRunError, closeUmaEditor, update.check, startOptimizer, startTeamRun, startCompare, startSkill]);

  const executeStop = useCallback((kind: RunKind, opts: { startMode: boolean; showNote: boolean }) => {
    const meta = RUN_KIND_META[kind];
    stopRunKind(kind);
    if (opts.showNote || isDismissed(meta.id)) {
      showRunNote(`${meta.stopped}, ${meta.kept} so far kept.`);
    }
    if (opts.startMode) {
      pendingRunAtRef.current = Date.now();
      setPendingRun(modeRef.current);
    }
  }, [stopRunKind, showRunNote]);

  const requestStopOther = useCallback((kind: RunKind, startMode: boolean) => {
    const meta = RUN_KIND_META[kind];
    const started = startedAtOf(kind);
    const elapsed = started ? Math.max(0, Date.now() - started) : 0;
    const dismissed = isDismissed(meta.id);
    if (dismissed || elapsed < 5000) {
      executeStop(kind, { startMode, showNote: dismissed });
      return;
    }
    const minutes = Math.max(1, Math.floor(elapsed / 60000));
    const duration = elapsed < 60000 ? "less than a minute" : `${minutes} minute${minutes === 1 ? "" : "s"}`;
    setRunPrompt({
      kind,
      startMode,
      message: `It has run for ${duration}. You keep the ${meta.kept} so far.`,
    });
  }, [startedAtOf, executeStop]);

  // Queue starts after all runs end, with the settings on screen then.
  useEffect(() => {
    if (!pendingRun) return;
    if (optimizerRunning || compareRunning || chartRunning || teamRunning) return;
    const target = pendingRun;
    setPendingRun(null);
    beginRun(target);
  }, [pendingRun, optimizerRunning, compareRunning, chartRunning, teamRunning, beginRun]);

  // Another run ending on its own closes the open stop dialog.
  useEffect(() => {
    if (!runPrompt) return;
    const running = runPrompt.kind === "optimizer" ? optimizerRunning
      : runPrompt.kind === "compare" ? compareRunning
      : runPrompt.kind === "skill" ? chartRunning
      : teamRunning;
    if (!running) setRunPrompt(null);
  }, [runPrompt, optimizerRunning, compareRunning, chartRunning, teamRunning]);

  useEffect(() => {
    if (!globalsimError) return;
    errorRevealCancelRef.current?.();
    errorRevealCancelRef.current = revealOnce(() => document.querySelector(".v2-globalsim-error"));
    return () => {
      errorRevealCancelRef.current?.();
      errorRevealCancelRef.current = null;
    };
  }, [globalsimError, errorRevealTick]);

  useEffect(() => subscribeDismissed(() => setIntroDismissed(isDismissed(INTRO_PROMPT_ID))), []);
  useEffect(() => () => {
    if (runNoteTimer.current) window.clearTimeout(runNoteTimer.current);
    revealCancelRef.current?.();
    errorRevealCancelRef.current?.();
  }, []);

  // One RUN/STOP handler for every mode.
  const handleRunSimulation = useCallback(() => {
    // Waiting: the button cancels only the queued run, after the double-click window.
    if (pendingRun) {
      if (Date.now() - pendingRunAtRef.current < 500) return;
      setPendingRun(null);
      return;
    }
    const active = activeRunKind;
    if (active) {
      if (active === mode) {
        // Ignore own STOP for 500 ms so a RUN double click can't stop it.
        const started = startedAtOf(active);
        if (started && Date.now() - started < 500) return;
        stopRunKind(active);
        return;
      }
      // Ask to stop another run only after this mode passes preflight.
      const pre = preflightForMode(mode);
      if (pre) {
        if (mode !== "optimizer" || !optimizerControl.current) showRunError(pre);
        return;
      }
      requestStopOther(active, true);
      return;
    }
    beginRun(mode);
  }, [pendingRun, activeRunKind, mode, startedAtOf, stopRunKind, preflightForMode, showRunError, requestStopOther, beginRun]);

  // Get current snapshot based on displayRun selection
  const currentSnapshot = useMemo(() => {
    if (!results?.runData) return null;
    switch (displayRun) {
      case "min":
        return results.runData.minrun;
      case "max":
        return results.runData.maxrun;
      case "mean":
        return results.runData.meanrun;
      case "median":
        return results.runData.medianrun;
    }
  }, [results, displayRun]);

  // The chart measures margins only, so a row has no race traces of its own.
  // Selecting a row races the base build against the build with that skill
  // (the chart's swap) on the chart's first seeds, and the row keeps the
  // traces for the track view and its min/max/mean picker.
  useEffect(() => {
    if (mode !== "skill" || chartRunning || !selectedSkillForChart) return;
    const inp = chartInputRef.current;
    const row = skillChartResults.get(selectedSkillForChart);
    if (!inp || !row || row.runData) return;
    const skillId = selectedSkillForChart;
    const controller = new AbortController();
    runGlobalsimCompare({
      ...inp,
      uma1: inp.uma,
      uma2: withSkillSwappedIn(inp.uma, skillId),
      grade: Grade.G1,
      paired: true, // the chart's own draws
      sampleCount: SKILL_TRACK_SAMPLES,
      threads: serverAwareThreadCount(globalsimThreads, simServerOnline),
      workerFactory: globalsimWorkerFactory,
      cpuFactory: globalsimWorkerFactory,
      gpuFactory: globalsimGpuFactory,
      signal: controller.signal,
    })
      .then((res) => {
        setSkillChartResults((prev) => {
          const r = prev.get(skillId);
          if (!r) return prev;
          const next = new Map(prev);
          next.set(skillId, { ...r, runData: res.runData });
          return next;
        });
      })
      .catch((e) => {
        if ((e as any)?.name !== "AbortError") console.warn("[GlobalSim] skill track view failed:", e);
      });
    return () => controller.abort();
  }, [mode, chartRunning, selectedSkillForChart, skillChartResults, globalsimThreads, simServerOnline, globalsimWorkerFactory, globalsimGpuFactory]);

  // The selected chart row, while the track still shows the course it was measured on.
  const chartOnTrack = chartInputRef.current?.courseId === courseId;
  const trackRow = mode === "skill" && chartOnTrack
    ? skillChartResults.get(selectedSkillForChart) ?? null
    : null;
  const trackRowSpans = trackRow?.globalsim?.activationSpans;
  const trackRowRaces = trackRow?.globalsim?.n ?? 0;
  // The spans array grows in place during a run, so the race count marks a change.
  const skillZone = useMemo(
    () => summarizeSpans(trackRowSpans, courseData[courseId]?.distance),
    [trackRowSpans, trackRowRaces, courseId],
  );

  // Skill chart snapshot - selected skill's run data for visualization
  const skillChartSnapshot = useMemo(() => {
    const result = trackRow;
    if (!result?.runData) return null;

    // Get the selected run type (minrun, maxrun, meanrun)
    return result.runData[chartRunType as keyof typeof result.runData] || result.runData.meanrun;
  }, [trackRow, chartRunType]);

  // The race the track draws: the selected chart row in Skill, the Compare run
  // in Compare, and none in Optimizer, which has no race of its own to show.
  const compareOnRunCourse = compareRunCourseId !== null && compareRunCourseId === courseId;
  const trackSnapshot = mode === "skill" ? skillChartSnapshot : mode === "compare" && compareOnRunCourse ? currentSnapshot : null;

  // Extract skill activation regions from results for track visualization
  const skillRegions = useMemo(() => {
    const snapshot = trackSnapshot;
    if (!snapshot || (mode === "skill" && !showRaceSkills)) return [];

    const colors = [
      { stroke: "#2a77c5", fill: "rgba(42, 119, 197, 0.3)" }, // Uma 1 - blue
      { stroke: "#c52a2a", fill: "rgba(197, 42, 42, 0.3)" }, // Uma 2 - red
    ];

    const NO_SHOW = ["skill_empty", "skill_heal"]; // Icons to hide
    const regions: any[] = [];

    // Process skill activations for both umas
    [0, 1].forEach((umaIndex) => {
      const skillMap = snapshot.sk?.[umaIndex];
      if (!skillMap || !(skillMap instanceof Map)) return;

      skillMap.forEach((activations: number[][], skillId: string) => {
        if (!activations || activations.length === 0) return;

        // Skip unwanted skill icons
        const iconId = skillmeta[skillId]?.iconId;
        if (NO_SHOW.includes(iconId)) return;

        const name = skillDisplayName(skillId);

        activations.forEach((ar: number[]) => {
          if (!ar || ar.length < 2) return;
          regions.push({
            type: RegionDisplayType.Textbox,
            color: colors[umaIndex],
            text: name,
            skillId,
            umaIndex,
            regions: [
              { start: ar[0], end: ar[1] !== -1 ? ar[1] : ar[0] + 100 },
            ],
          });
        });
      });
    });

    return regions;
  }, [trackSnapshot, mode, showRaceSkills]);

  // Build position keep labels from simulation results
  const posKeepLabels = useMemo(() => {
    const currentSnapshot = trackSnapshot;
    if (!currentSnapshot) return [];

    const course = (courseData as any)[courseId];
    if (!course) return [];

    const posKeepColors = [
      { stroke: "rgb(42, 119, 197)", fill: "rgba(42, 119, 197, 0.6)" }, // Uma 1 - blue
      { stroke: "rgb(197, 42, 42)", fill: "rgba(197, 42, 42, 0.6)" }, // Uma 2 - red
    ];

    // Process posKeep data
    const posKeepData = (currentSnapshot.posKeep || [[], []]).flatMap(
      (posKeepArray: any[], umaIndex: number) => {
        if (!posKeepArray) return [];
        return posKeepArray.map((ar: number[]) => {
          const stateName =
            ar[2] === 1
              ? "PU"
              : ar[2] === 2
                ? "PDM"
                : ar[2] === 3
                  ? "SU"
                  : ar[2] === 4
                    ? "O"
                    : "Unknown";
          return {
            umaIndex,
            text: stateName,
            title: POS_KEEP_TITLES[stateName] ?? stateName,
            color: posKeepColors[umaIndex],
            start: ar[0],
            end: ar[1],
            duration: ar[1] - ar[0],
          };
        });
      },
    );

    // Process duel (compete fight) data
    const competeFightData: any[] = [];
    const competeFight = currentSnapshot.competeFight || [null, null];
    for (let umaIndex = 0; umaIndex < 2; umaIndex++) {
      const cf = competeFight[umaIndex];
      if (
        cf &&
        Array.isArray(cf) &&
        cf.length >= 2 &&
        (cf[0] !== 0 || cf[1] !== 0)
      ) {
        competeFightData.push({
          umaIndex,
          text: "Duel",
          title: "Dueling",
          color: posKeepColors[umaIndex],
          start: cf[0],
          end: cf[1],
          duration: cf[1] - cf[0],
        });
      }
    }

    // Process spot struggle (lead competition) data
    const leadCompetitionData: any[] = [];
    const leadComp = currentSnapshot.leadCompetition || [null, null];
    for (let umaIndex = 0; umaIndex < 2; umaIndex++) {
      const lc = leadComp[umaIndex];
      if (
        lc &&
        Array.isArray(lc) &&
        lc.length >= 2 &&
        (lc[0] !== 0 || lc[1] !== 0)
      ) {
        leadCompetitionData.push({
          umaIndex,
          text: "SS",
          title: "Spot Struggle",
          color: posKeepColors[umaIndex],
          start: lc[0],
          end: lc[1],
          duration: lc[1] - lc[0],
        });
      }
    }

    // Process downhill activations
    const downhillData = (
      currentSnapshot.downhillActivations || [[], []]
    ).flatMap((downhillArray: [number, number][], umaIndex: number) => {
      if (!downhillArray) return [];
      return downhillArray.map((ar: number[]) => ({
        umaIndex,
        text: "DH",
        title: "Downhill mode",
        color: posKeepColors[umaIndex],
        start: ar[0],
        end: ar[1],
        duration: ar[1] - ar[0],
      }));
    });

    // Combine all labels
    const allLabels = [
      ...posKeepData,
      ...competeFightData,
      ...leadCompetitionData,
      ...downhillData,
    ];

    // Convert to positioned labels
    const tempLabels = allLabels.map((label) => ({
      ...label,
      x: (label.start / course.distance) * 960,
      width: (label.duration / course.distance) * 960,
      yOffset: 0,
    }));

    // Sort by x position
    tempLabels.sort((a, b) => a.x - b.x);

    // Calculate vertical offsets to avoid overlaps
    const posKeepLabelsFinal: any[] = [];
    for (let i = 0; i < tempLabels.length; i++) {
      const currentLabel = tempLabels[i];
      let maxYOffset = 40;

      for (let j = 0; j < i; j++) {
        const prevLabel = tempLabels[j];
        const overlap = !(
          currentLabel.x + currentLabel.width < prevLabel.x ||
          currentLabel.x > prevLabel.x + prevLabel.width
        );
        if (overlap) {
          maxYOffset = Math.max(maxYOffset, prevLabel.yOffset + 15);
        }
      }

      currentLabel.yOffset = maxYOffset;
      posKeepLabelsFinal.push(currentLabel);
    }

    return posKeepLabelsFinal;
  }, [trackSnapshot, courseId]);

  // Binary search helper for finding index at position
  const binSearch = useCallback((arr: number[], target: number) => {
    let lo = 0,
      hi = arr.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(0, Math.min(lo, arr.length - 1));
  }, []);

  // Mouse move handler for velocity/HP readout
  const handleMouseMove = useCallback(
    (pct: number) => {
      const skillData = trackSnapshot;
      if (!skillData) return;

      const course = (courseData as any)[courseId];
      if (!course) return;

      const box = document.getElementById("rtMouseOverBox");
      if (box) box.style.display = "block";

      const x = pct * course.distance;
      const i0 = binSearch(skillData.p[0], x);
      const i1 = binSearch(skillData.p[1], x);

      const safeI0 = Math.max(0, Math.min(i0, skillData.v[0].length - 1));
      const safeI1 = Math.max(0, Math.min(i1, skillData.v[1].length - 1));

      const hp0 = skillData.hp?.[0]?.[safeI0]?.toFixed(0) ?? "N/A";
      const hp1 = skillData.hp?.[1]?.[safeI1]?.toFixed(0) ?? "N/A";

      const v1El = document.getElementById("rtV1");
      const v2El = document.getElementById("rtV2");
      if (v1El)
        v1El.textContent = `${skillData.v[0][safeI0].toFixed(2)} m/s  t=${skillData.t[0][safeI0].toFixed(2)}s  (${hp0} hp)`;
      if (v2El)
        v2El.textContent = `${skillData.v[1][safeI1].toFixed(2)} m/s  t=${skillData.t[1][safeI1].toFixed(2)}s  (${hp1} hp)`;
    },
    [trackSnapshot, courseId, binSearch],
  );

  const handleMouseLeave = useCallback(() => {
    const box = document.getElementById("rtMouseOverBox");
    if (box) box.style.display = "none";
  }, []);

  const teamChanges = useMemo(() => {
    if (!teamResults || !teamRunMeta) return null;
    const winRate: Record<string, number> = {};
    teamResults.standings.forEach((row) => {
      const team = teamRunMeta.roster[row.team];
      if (team) winRate[team.id] = row.winRate;
    });
    return teamRunChanges(teamRunMeta.baseline, { ...teamRunMeta.setup, winRate });
  }, [teamResults, teamRunMeta]);

  const editingTeam = mode === "team"
    ? leagueTeams.find((t) => t.id === teamEditingId)
      ?? leagueTeams.find((t) => teamTicked.has(t.id))
      ?? leagueTeams[0]
      ?? null
    : null;
  const teamTabIndex = editingTeam ? Math.min(Math.max(0, teamDrawerTab), editingTeam.runners.length - 1) : 0;
  const editingRunner = editingTeam ? editingTeam.runners[teamTabIndex] ?? null : null;
  const pickIntoTeam = (uma: UmaState) => {
    if (!editingTeam) return;
    setTeamRunner(editingTeam.id, teamTabIndex, uma);
    setTeamNotice(`Set Uma ${teamTabIndex + 1}.`);
  };
  const copyTeamRunner = () => {
    if (!editingRunner) return;
    setTeamClip(editingRunner);
    setTeamNotice(`Copied Uma ${teamTabIndex + 1}.`);
  };
  const pasteTeamRunner = () => {
    if (!editingTeam || !teamClip) return;
    setTeamRunner(editingTeam.id, teamTabIndex, teamClip);
    setTeamNotice(`Pasted into Uma ${teamTabIndex + 1}.`);
  };

  // The mode switch, drawn in the header, under the phone header and in the More sheet.
  const modeButtons = () => (
    <>
      <button
        type="button"
        class={mode === "compare" ? "active" : ""}
        aria-pressed={mode === "compare"}
        onClick={() => setMode("compare")}
      >
        <GitCompare size={14} />
        Compare
      </button>
      <button
        type="button"
        class={mode === "skill" ? "active" : ""}
        aria-pressed={mode === "skill"}
        onClick={() => setMode("skill")}
      >
        <Zap size={14} />
        Skill
      </button>
      <button
        type="button"
        class={mode === "optimizer" ? "active" : ""}
        aria-pressed={mode === "optimizer"}
        onClick={() => setMode("optimizer")}
      >
        <Wand2 size={14} />
        Optimizer
      </button>
      <button
        type="button"
        class={mode === "team" ? "active" : ""}
        aria-pressed={mode === "team"}
        onClick={() => setMode("team")}
      >
        <Users size={14} />
        Team
      </button>
    </>
  );

  const advancedChanged = (globalsimGate !== "auto" ? 1 : 0)
    + (seed !== initialSeedRef.current || autoSeed ? 1 : 0)
    + (globalsimThreads !== "auto" ? 1 : 0)
    + ((simServerUrl.trim() !== SIMSERVER_DEFAULT_URL || simServerToken.trim()) ? 1 : 0);
  const advancedName = `${advancedOpen ? "Hide advanced" : "Advanced"}${advancedChanged ? `, ${advancedChanged} changed` : ""}`;
  const showIntro = savedSessionValue === null && !introDismissed;

  return (
    <Language.Provider value="en-global">
      <IntlProvider definition={STRINGS}>
          <div
            id="app-v2"
            class={`${darkMode ? "" : "light"} ${glassMode ? "glass" : ""} ${CC_DEV && yandereMode ? "yandere" : (colorPalette !== 'uma-green' ? colorPalette : '')} ${showNotification ? "v2-has-notification" : ""} ${uiScale > 100 ? "v2-ui-large" : ""}`}
            style={{ "--ui-scale": uiScale / 100 } as any}
          >
            {showNotification && (
              <NotificationBanner onDismiss={dismissNotification}>
                Notice: Upcoming in-game maintenance period - <MaintenanceTime />.
              </NotificationBanner>
            )}

            {/* HEADER BAR - two rows via CSS grid: presets/track + mode/run/settings
                on top, race conditions and GlobalSim field controls below. */}
            <header class="v2-header">
              <h1 class="v2-sr-only">Yet Another Umalator</h1>
              <div class="v2-header-left">
                <CustomSelect
                  value={selectedPresetId}
                  onChange={(val) => handlePresetSelect(val as number | null)}
                  options={[
                    { value: null, label: "Custom" },
                    // Dropdown is windowed to the current CM ± 5; any other CM
                    // is still loadable via ?preset=. If the active selection is
                    // outside the window (e.g. loaded from a URL), surface it too.
                    ...(selectedPresetId != null &&
                    !visiblePresets.some((p) => p.id === selectedPresetId)
                      ? presets
                          .filter((p) => p.id === selectedPresetId)
                          .map((p) => ({
                            value: p.id,
                            label: presetLabel(p),
                          }))
                      : []),
                    ...visiblePresets.map((p) => ({
                      value: p.id,
                      label: presetLabel(p),
                    })),
                  ]}
                  className="v2-preset-select"
                  ariaLabel="Preset"
                />
                <V2TrackSelect
                  courseid={courseId}
                  setCourseid={(id) => {
                    setSelectedPresetId(null);
                    setCourseId(id);
                  }}
                />
                {/* Phones only: the header's own switch is hidden there. */}
                <div class="v2-mode-toggle v2-mobile-mode-toggle" role="group" aria-label="Mode">
                  {modeButtons()}
                </div>
              </div>

              <div class="v2-header-center">
                <div class="v2-conditions">
                  <ConditionGroups
                    ground={ground}
                    setGround={(v) => {
                      setSelectedPresetId(null);
                      setGround(v);
                    }}
                    weather={weather}
                    setWeather={(v) => {
                      setSelectedPresetId(null);
                      setWeather(v);
                    }}
                    season={season}
                    setSeason={(v) => {
                      setSelectedPresetId(null);
                      setSeason(v);
                    }}
                    time={time}
                    setTime={(v) => {
                      setSelectedPresetId(null);
                      setTime(v);
                    }}
                  />
                </div>
              </div>

              <div class="v2-header-right">
                {/* The edge tab alone was easy to miss. Hidden where the drawer is always open. */}
                <Button
                  variant="secondary"
                  className="v2-umas-btn"
                  icon={<UserPen size={14} />}
                  title={mode === "team" ? "Edit the selected team's umas" : "Edit stats, aptitudes and skills"}
                  onClick={() => {
                    if (mode === "team") {
                      const id = (teamEditingId && leagueTeams.some((t) => t.id === teamEditingId))
                        ? teamEditingId
                        : (teamChosen[0] ?? leagueTeams[0])?.id;
                      if (id) openTeamEditor(id);
                      else setUmaDrawerOpen(true);
                    } else {
                      setUmaDrawerOpen(true);
                    }
                  }}
                >
                  Edit umas
                </Button>
                <div class="v2-mode-toggle" role="group" aria-label="Mode">
                  {modeButtons()}
                </div>
                <Button
                  variant={runIsStop ? "danger" : runIsWaiting ? "secondary" : "primary"}
                  className={`v2-run-btn${runIsStop ? " stop" : ""}${runIsWaiting ? " waiting" : ""}`}
                  icon={runIsStop ? <Square size={14} /> : runIsWaiting ? <X size={14} /> : <Play size={14} />}
                  title={runIsWaiting ? "Cancel queued run" : undefined}
                  onClick={handleRunSimulation}
                >
                  {runLabel}
                </Button>
                <Button
                  variant="secondary"
                  className="v2-share-btn"
                  icon={<Link size={14} />}
                  title="Copy a link to this setup"
                  onClick={() => void handleCopyLink()}
                >
                  Share
                </Button>
                <Dropdown
                  trigger={
                    <Button variant="secondary" className="v2-settings-btn" ariaLabel="Settings">
                      <Settings size={16} />
                    </Button>
                  }
                  align="right"
                  items={[
                    {
                      id: "theme",
                      label: "",
                      custom: (
                        <div class="v2-theme-toggle">
                          <button
                            type="button"
                            class={`v2-theme-btn ${darkMode ? 'active' : ''}`}
                            aria-pressed={darkMode}
                            onClick={(e) => {
                              e.stopPropagation();
                              setDarkMode(true);
                            }}
                          >
                            Dark
                          </button>
                          <button
                            type="button"
                            class={`v2-theme-btn ${!darkMode ? 'active' : ''}`}
                            aria-pressed={!darkMode}
                            onClick={(e) => {
                              e.stopPropagation();
                              setDarkMode(false);
                            }}
                          >
                            Light
                          </button>
                          {/* Glass is a separate axis, not a third mode: it layers on top of
                              whichever of Dark/Light is active, and on any accent. */}
                          <button
                            type="button"
                            class={`v2-theme-btn v2-theme-btn-glass ${glassMode ? 'active' : ''}`}
                            aria-pressed={glassMode}
                            onClick={(e) => {
                              e.stopPropagation();
                              setGlassMode(!glassMode);
                            }}
                            title="Glassmorphic surfaces (works with Dark or Light)"
                          >
                            Glass
                          </button>
                        </div>
                      ),
                    },
                    {
                      id: "accent",
                      label: "",
                      custom: (
                        <div class="v2-color-toggle">
                          {COLOR_PALETTES.map((palette) => (
                            <button
                              key={palette}
                              type="button"
                              class={`v2-color-swatch ${palette} ${colorPalette === palette ? 'active' : ''}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setColorPalette(palette);
                              }}
                              title={paletteName(palette)}
                              aria-label={`${paletteName(palette)} accent`}
                              aria-pressed={colorPalette === palette}
                            />
                          ))}
                        </div>
                      ),
                    },
                    { id: "divider-scale", label: "", divider: true },
                    {
                      id: "zoom-control",
                      label: "",
                      custom: (
                        <div class="v2-zoom-control">
                          <button
                            type="button"
                            class="v2-zoom-btn"
                            aria-label="Smaller text"
                            onClick={(e) => {
                              e.stopPropagation();
                              setUiScale(Math.max(80, uiScale - 5));
                            }}
                            disabled={uiScale <= 80}
                          >
                            <Minus size={14} />
                          </button>
                          <span class="v2-zoom-value">{uiScale}%</span>
                          <button
                            type="button"
                            class="v2-zoom-btn"
                            aria-label="Larger text"
                            onClick={(e) => {
                              e.stopPropagation();
                              setUiScale(Math.min(120, uiScale + 5));
                            }}
                            disabled={uiScale >= 120}
                          >
                            <Plus size={14} />
                          </button>
                        </div>
                      ),
                    },
                    { id: "divider-dismissed", label: "", divider: true },
                    {
                      id: "reset-dismissed",
                      label: "",
                      custom: <ResetDismissedButton className="v2-settings-reset" />,
                    },
                  ]}
                />
              </div>

              {/* Second header row: GlobalSim field + common sim params, with the
                  Advanced toggle on the right (threads / sim server / notices). */}
              <div class="v2-header-sub">
                <div class="v2-header-sub-left">
                  <GlobalsimFieldControls globalsimField={globalsimFieldConfig} />
                  <SimCommonControls
                    samples={samples}
                    setSamples={setSamples}
                    hideNotInGame={hideNotInGame}
                    setHideNotInGame={setHideNotInGame}
                    showSamples={mode === "compare"}
                  />
                </div>
                {(runNote || otherRunKind) && (
                  runNote ? (
                    <div class="v2-run-note" role="status">{runNote}</div>
                  ) : (
                    <button
                      type="button"
                      class="v2-run-chip"
                      onClick={() => requestStopOther(otherRunKind!, false)}
                      title={`Stop ${RUN_KIND_META[otherRunKind!].label.toLowerCase()}`}
                    >
                      {`${RUN_KIND_META[otherRunKind!].label} running · Stop`}
                    </button>
                  )
                )}
                <button
                  type="button"
                  class={`v2-advanced-toggle ${advancedOpen ? "open" : ""}${advancedChanged ? " changed" : ""}`}
                  onClick={() => setAdvancedOpen(!advancedOpen)}
                  aria-expanded={advancedOpen}
                  aria-label={advancedChanged ? advancedName : undefined}
                >
                  {advancedOpen ? "Hide advanced" : "Advanced"}
                  {advancedChanged > 0 && <span class="v2-advanced-badge" aria-hidden="true">{advancedChanged}</span>}
                </button>
              </div>
            </header>

            {/* ADVANCED strip (collapsible) */}
            {advancedOpen && (
              <div class="v2-advanced-strip">
                <SimAdvancedControls
                  globalsimUncoveredCount={globalsimUncoveredCount}
                  threads={globalsimThreads}
                  setThreads={setGlobalsimThreads}
                  seed={seed}
                  setSeed={setSeedManual}
                  autoSeed={autoSeed}
                  setAutoSeed={setAutoSeed}
                  gate={globalsimGate}
                  setGate={setGlobalsimGate}
                  fieldSize={fieldSize}
                  simServer={{
                    url: simServerUrl, setUrl: setSimServerUrl,
                    token: simServerToken, setToken: setSimServerToken,
                    online: simServerOnline, cores: simServerCores,
                    tokenRejected: simServerTokenRejected, access: simAccess,
                    engineError: simServerEngineError,
                    check: () => { void checkSimServer({ gesture: true }); },
                    gpu: simServerGpuPlan,
                  }}
                  lastJob={lastSimJob}
                />
              </div>
            )}

            {/* Content area wrapper for widescreen layout */}
            <div class="v2-content-area">
              {/* MAIN CONTENT - RaceTrack takes center stage */}
              <main class="v2-main">
                {showIntro && (
                  <div class="v2-intro-line" role="note">
                    <span>Pick a mode, set up your uma, then press RUN.</span>
                    <button
                      type="button"
                      class="v2-intro-dismiss"
                      aria-label="Dismiss welcome note"
                      onClick={() => {
                        dismissPrompt(INTRO_PROMPT_ID);
                        setIntroDismissed(true);
                      }}
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}
                {/* RaceTrack - Always visible (like v1) */}
                <div class="v2-track-container">
                  <RaceTrack
                    courseid={courseId}
                    width={960}
                    height={250}
                    xOffset={20}
                    yOffset={10}
                    yExtra={15}
                    mouseMove={handleMouseMove}
                    mouseLeave={handleMouseLeave}
                    regions={skillRegions}
                    posKeepLabels={posKeepLabels}
                  >
                    {skillZone && (
                      <SkillZoneOverlay
                        zone={skillZone}
                        courseDistance={courseData[courseId].distance}
                        width={960}
                        height={250}
                        xOffset={20}
                        yOffset={10}
                      />
                    )}

                    {/* Velocity overlay - use appropriate snapshot based on mode */}
                    {((mode === "compare" && trackSnapshot) || (mode === "skill" && skillChartSnapshot)) && (
                      <VelocityOverlay
                        data={mode === "skill" ? skillChartSnapshot : trackSnapshot}
                        courseDistance={
                          (courseData as any)[courseId]?.distance ?? 2000
                        }
                        width={960}
                        height={250}
                        xOffset={20}
                        showVelocity={showVelocityOverlay}
                        showHp={showHpOverlay}
                      />
                    )}

                    {/* Mouse-over readout box (same as v1) */}
                    <g id="rtMouseOverBox" class="v2-track-readout" style="display:none">
                      <text
                        id="rtV1"
                        x="25"
                        y="10"
                        fill="#4a9eff"
                        font-size="10px"
                      ></text>
                      <text
                        id="rtV2"
                        x="25"
                        y="20"
                        fill="#ff6b6b"
                        font-size="10px"
                      ></text>
                    </g>
                  </RaceTrack>

                  {mode === "compare" && results && <CompareTrackKey />}
                  {mode === "skill" && skillChartResults.size > 0 && (
                    <SkillTrackKey
                      skillId={trackRow ? selectedSkillForChart : ""}
                      otherCourse={!chartOnTrack}
                      zone={skillZone}
                      passive={(skilldata as Record<string, any>)[selectedSkillForChart]?.alternatives?.[0]?.baseDuration === -1}
                      rate={trackRow?.globalsim?.activationRate}
                      lineRun={skillChartSnapshot ? chartRunType : null}
                      lineRaces={SKILL_TRACK_SAMPLES}
                    />
                  )}

                  {/* Velocity toggle controls below track - show when there's data to display */}
                  {((mode === "compare" && results) || (mode === "skill" && skillChartResults.size > 0)) && (
                    <div class="v2-velocity-toggles">
                      <label class="v2-switch">
                        <input
                          type="checkbox"
                          checked={showVelocityOverlay}
                          onChange={(e) =>
                            setShowVelocityOverlay(
                              (e.target as HTMLInputElement).checked,
                            )
                          }
                        />
                        <span class="v2-switch-slider" />
                        <span class="v2-switch-label">Velocity</span>
                      </label>
                      <label class="v2-switch">
                        <input
                          type="checkbox"
                          checked={showHpOverlay}
                          onChange={(e) =>
                            setShowHpOverlay(
                              (e.target as HTMLInputElement).checked,
                            )
                          }
                        />
                        <span class="v2-switch-slider" />
                        <span class="v2-switch-label">HP</span>
                      </label>
                      {mode === "skill" && (
                        <label class="v2-switch" title="Name every skill both builds used in the race the lines show">
                          <input
                            type="checkbox"
                            checked={showRaceSkills}
                            onChange={(e) =>
                              setShowRaceSkills(
                                (e.target as HTMLInputElement).checked,
                              )
                            }
                          />
                          <span class="v2-switch-slider" />
                          <span class="v2-switch-label">Race skills</span>
                        </label>
                      )}
                    </div>
                  )}
                </div>

                {/* Shared GlobalSim error surface: any runtime failure
                    (skills.json/courses.json/geometry/wasm fetch, adapter
                    buildErrors rejection, 'produced no results') lands here —
                    the compare/chart results pane would otherwise just sit at
                    its empty state with the error in the console only.
                    Dismissible; cleared by the next run or an engine switch. */}
                {/* Portaled: inside the header they would draw under the page. */}
                {createPortal(<TeamModal
                  isOpen={teamModalOpen}
                  onClose={() => setTeamModalOpen(false)}
                  builtins={mobPresets as any}
                  teams={teams}
                  onTeamsChange={handleTeamsChange}
                  fieldId={activeTeam || !isTeamId(globalsimFieldPreset) ? globalsimFieldPreset : "default"}
                  onFieldChange={setGlobalsimFieldPreset}
                  gate={globalsimGate}
                  setGate={setGlobalsimGate}
                  layout={globalsimLayout}
                  setLayout={setGlobalsimLayout}
                  uma1={uma1}
                  uma2={uma2}
                  onImportRace={() => {
                    setTeamModalOpen(false);
                    setRaceImport({ returnToTeam: true });
                  }}
                  droppedSkills={activeTeam ? activeField.dropped : 0}
                  teamErrors={activeTeam ? activeField.errors : []}
                  saveError={teamSaveError}
                  course={courseData[courseId]}
                  courseDistance={(courseData as Record<string, { distance: number }>)[courseId]?.distance}
                  hideNotInGame={hideNotInGame}
                  globalsimSkillIds={globalsimSkillIds}
                  umasState={umasState}
                  setUmasState={setUmasState}
                />, themePortalRoot())}
                {createPortal(<RaceImportModal
                  isOpen={raceImport !== null}
                  onClose={() => {
                    const back = raceImport?.returnToTeam;
                    setRaceImport(null);
                    if (back) setTeamModalOpen(true);
                  }}
                  fallbackCourseId={courseId}
                  onSaved={() => { setSavedTabKey((k) => k + 1); setUmasView("saved"); }}
                  onUseAsTeam={handleRaceAsTeam}
                />, themePortalRoot())}
                <UpdateBanner
                  visible={update.visible}
                  busy={compareRunning || chartRunning || optimizerRunning || teamRunning}
                  onDismiss={update.dismiss}
                />
                <UndoNoticeHost shareNotice={shareNotice} />
                {confirmDialog}
            {runPrompt && createPortal(
              <ConfirmDialog
                promptId={RUN_KIND_META[runPrompt.kind].id}
                title={RUN_KIND_META[runPrompt.kind].title}
                message={runPrompt.message}
                confirmLabel={runPrompt.startMode ? "Stop and run" : "Stop it"}
                cancelLabel="Keep running"
                onConfirm={() => {
                  const { kind, startMode } = runPrompt;
                  setRunPrompt(null);
                  executeStop(kind, { startMode, showNote: isDismissed(RUN_KIND_META[kind].id) });
                }}
                onCancel={() => setRunPrompt(null)}
              />,
              themePortalRoot(),
            )}
                {globalsimError && (
                  <div
                    class="v2-globalsim-fail v2-globalsim-error"
                    role="alert"
                  >
                    <span>{globalsimError}</span>
                    <button
                      type="button"
                      class="v2-globalsim-error-dismiss"
                      aria-label="Dismiss error"
                      onClick={() => setGlobalsimError(null)}
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}
                {sessionSaveError && (
                  <div class="v2-globalsim-fail v2-globalsim-error" role="alert">
                    <span>{sessionSaveError}</span>
                  </div>
                )}

                {/* Mode-specific content below track */}
                {mode === "skill" ? (
                  <div class="v2-skill-chart-container">
                    <UmaBrief
                      uma={uma1}
                      onEdit={() => {
                        setUmaDrawerOpen(true);
                        setActiveUmaTab(1);
                        if (window.innerWidth <= 768) setMobileView("uma");
                      }}
                    />
                    {/* Filter controls */}
                    <div class="v2-skill-chart-controls">
                      <div class="v2-skill-chart-filters">
                        <span class="v2-skill-chart-help">
                          <HelpTip ariaLabel="How to use the skill chart">
                            <h4>Using the skill chart</h4>
                            <ul>
                              <li>Click a skill to see it on the track.</li>
                              <li>Double-click a skill to add it to Uma 1, or click its icon and choose Add to Uma 1.</li>
                            </ul>
                          </HelpTip>
                        </span>
                        <label class="v2-switch">
                          <input
                            type="checkbox"
                            checked={hideOwned}
                            onChange={(e) =>
                              setHideOwned(
                                (e.target as HTMLInputElement).checked,
                              )
                            }
                          />
                          <span class="v2-switch-slider" />
                          <span class="v2-switch-label">Hide owned</span>
                        </label>
                        <label
                          class="v2-switch"
                          title="Hide purple (×) skills, which make the uma worse"
                        >
                          <input
                            type="checkbox"
                            checked={hidePurple}
                            onChange={(e) =>
                              setHidePurple(
                                (e.target as HTMLInputElement).checked,
                              )
                            }
                          />
                          <span class="v2-switch-slider" />
                          <span class="v2-switch-label">Hide purple</span>
                        </label>
                        <label
                          class="v2-switch"
                          title="Show only unique skills inherited from other umas"
                        >
                          <input
                            type="checkbox"
                            checked={inheritedOnly}
                            onChange={(e) =>
                              setInheritedOnly(
                                (e.target as HTMLInputElement).checked,
                              )
                            }
                          />
                          <span class="v2-switch-slider" />
                          <span class="v2-switch-label">Inherited only</span>
                        </label>
                        <label class="v2-switch">
                          <input
                            type="checkbox"
                            checked={showUmaIcons}
                            onChange={(e) =>
                              setShowUmaIcons(
                                (e.target as HTMLInputElement).checked,
                              )
                            }
                          />
                          <span class="v2-switch-slider" />
                          <span class="v2-switch-label">Uma icons</span>
                        </label>
                        <div class="v2-skill-chart-races">
                          <label
                            class="v2-skill-chart-races-label"
                            for="v2-skill-chart-races"
                          >
                            Races per skill
                          </label>
                          <NumberInput
                            id="v2-skill-chart-races"
                            className="v2-skill-chart-races-input"
                            stepper
                            value={chartRaces}
                            min={1}
                            max={CHART_MAX_SEEDS}
                            step={50}
                            disabled={chartRunning}
                            onChange={(v) =>
                              chooseChartRaces(v ?? CHART_DEFAULT_SEEDS)
                            }
                          />
                          <SegmentedControl<number>
                            value={chartRaces}
                            size="sm"
                            className="v2-skill-chart-race-picks"
                            ariaLabel="Races per skill quick picks"
                            options={CHART_RACE_PICKS.map((p) => ({
                              ...p,
                              disabled: chartRunning,
                            }))}
                            onChange={chooseChartRaces}
                          />
                          <div class="v2-input-helper v2-skill-chart-races-help">
                            {chartRacesHelp(chartRaces)}
                          </div>
                        </div>
                      </div>
                      <div class="v2-skill-chart-actions">
                        {skillHints.size > 0 && (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={handleResetHints}
                          >
                            Reset hints
                          </Button>
                        )}
                        {hiddenSkills.size > 0 && (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setHiddenSkills(new Set())}
                          >
                            Show hidden ({hiddenSkills.size})
                          </Button>
                        )}
                      </div>
                      {/* Progress indicator */}
                      {chartRunning &&
                        Object.keys(skillChartProgress).length > 0 && (
                          <div class="v2-skill-chart-progress">
                            {Object.entries(skillChartProgress).map(
                              ([workerId, progress]) => (
                                <div key={workerId} class="v2-worker-progress" role="status">
                                  Round {progress.round} of {progress.total}
                                </div>
                              ),
                            )}
                          </div>
                        )}
                    </div>

                    <PoolExclusionList
                      excluded={skillChartLateOut.length ? [...skillPool.out, ...skillChartLateOut] : skillPool.out}
                      included={chartIncluded}
                      onToggle={(id) =>
                        setChartIncluded((prev) => {
                          const next = new Set(prev);
                          if (next.has(id)) next.delete(id); else next.add(id);
                          return next;
                        })
                      }
                      summary={(n) => `${n} skill${n === 1 ? "" : "s"} not tested: ${n === 1 ? "it" : "they"} can't work in this race`}
                      focusOn={chartFocusOn}
                      onFocusChange={setChartFocusOn}
                      disabled={chartRunning}
                      note="Changes apply on the next run."
                    />

                    {/* Skill chart table */}
                    {skillChartResults.size > 0 ? (
                      <SkillChartPane
                        data={Array.from(skillChartResults.values())}
                        courseDistance={
                          (courseData as any)[courseId]?.distance ?? 2000
                        }
                        hints={skillHints}
                        hasSkills={hasSkills}
                        fastLearner={uma1.fastLearner === true}
                        updateHint={handleHintChange}
                        onRunTypeChange={setChartRunType}
                        onSelectionChange={setSelectedSkillForChart}
                        onInfoClick={handleShowSkillInfo}
                        onDblClickRow={handleAddSkillFromChart}
                        showUmaIcons={showUmaIcons}
                        hideOwned={hideOwned}
                        hidePurple={hidePurple}
                        inheritedOnly={inheritedOnly}
                        hideNotInGame={hideNotInGame}
                        globalsimSkillIds={globalsimSkillIds}
                        dirty={!chartRunning && chartRunKey !== null && chartRunKey !== chartSetupKey}
                        stopped={chartStopped && !chartRunning}
                        previous={chartPreviousRun && chartRunning}
                        selectedSkillId={selectedSkillForChart}
                        hiddenSkills={hiddenSkills}
                        onHideSkill={handleHideSkillFromChart}
                      />
                    ) : (
                      <div class="v2-skill-chart-empty">
                        {chartRunning ? (
                          <div>
                            <Zap size={48} />
                            <h2>Running skill chart...</h2>
                            <p>Testing each skill on your uma. Press STOP to end early.</p>
                          </div>
                        ) : (
                          <div>
                            <Zap size={48} />
                            <h2>Skill chart</h2>
                            <p>
                              Press RUN to test all skills on this course
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : mode === "team" ? (
                  <TeamPane
                    teams={leagueTeams}
                    format={teamFormat}
                    formatNotice={teamFormatNotice}
                    racesPerLineup={teamRaces}
                    ticked={teamTicked}
                    results={teamResults}
                    live={teamLive}
                    previous={teamPreviousRun && teamRunning}
                    roster={teamRunMeta?.roster ?? null}
                    changes={teamRunning ? null : teamChanges}
                    running={teamRunning}
                    dirty={teamRunKey !== null && teamRunKey !== teamSetupKey}
                    saveError={leagueSaveError}
                    courseLabel={teamCourseLabel}
                    fields={teams}
                    builtins={mobPresets as any}
                    onFormatChange={changeTeamFormat}
                    onRacesChange={handleTeamRacesChange}
                    onTickToggle={handleToggleTeamTick}
                    onNewTeam={handleTeamNew}
                    onDuplicateTeam={handleTeamDuplicate}
                    onDeleteTeam={handleTeamDelete}
                    onPadTeam={handleTeamPad}
                    onAddFromField={handleTeamAddFromField}
                    onEditTeam={openTeamEditor}
                  />
                ) : mode !== "optimizer" ? (
                  /* RESULTS - Compare mode */
                  <V2ResultsPane
                    results={results}
                    isRunning={compareRunning}
                    courseId={courseId}
                    onRunSimulation={handleRunSimulation}
                    displayRun={displayRun}
                    onDisplayRunChange={setDisplayRun}
                    roster={compareRoster}
                    dirty={compareStale}
                    stopped={compareStopped && !compareRunning}
                    previous={comparePreviousRun && compareRunning}
                    sameUmas={results && compareRoster
                      ? JSON.stringify(stripForcedSkillPositions(compareRoster.uma1)) === JSON.stringify(stripForcedSkillPositions(compareRoster.uma2))
                      : JSON.stringify(stripForcedSkillPositions(uma1)) === JSON.stringify(stripForcedSkillPositions(uma2))}
                    onEditUmas={() => { handleMobileViewChange("uma"); setActiveUmaTab(2); }}
                  />
                ) : null}

                {/* RESULTS - Skill Optimizer mode (GlobalSim engine). Mounted
                    from the first visit on and only hidden in the other modes:
                    its results and pool settings live in its own state, so
                    "Open in Compare" (a mode switch) must not unmount it. */}
                {optimizerVisited.current && (
                  <div style={{ display: mode === "optimizer" ? "contents" : "none" }}>
                  <OptimizerPane
                    workerFactory={globalsimWorkerFactory}
                    cpuFactory={globalsimWorkerFactory}
                    gpuBranchFactory={globalsimGpuFactory}
                    uma={optimizerUma}
                    buildInUma1={buildInUma1}
                    candidates={optimizerCandidates}
                    excluded={optimizerPool.out}
                    skillData={globalsimSkillTable}
                    course={courseData[courseId]}
                    courseId={courseId}
                    conditions={{ ground, weather, season, time }}
                    onStrategyChange={(style) => {
                      const strategy = style as UmaState["strategy"];
                      if (buildInUma1) setOpenedBuild((prev) => prev && { ...prev, base: { ...prev.base, strategy } });
                      else handleUma1Change({ strategy });
                    }}
                    onFastLearnerChange={handleFastLearnerChange}
                    mobPreset={activeMobPreset}
                    fixedGate={globalsimGate === "auto" ? undefined : globalsimGate}
                    ownedByGroup={optimizerOwned}
                    hints={skillHints}
                    seed={seed}
                    onSeedChange={setSeedManual}
                    onOpenInCompare={handleOpenInCompare}
                    onRestoreUma={handleRestoreOptimizerUma}
                    onEditUma={() => {
                      setUmaDrawerOpen(true);
                      setActiveUmaTab(1);
                      if (window.innerWidth <= 768) setMobileView("uma");
                    }}
                    onImportCareer={handleImportCareer}
                    onClearCareer={handleClearCareer}
                    onRenderCareerFix={renderCareerCourseFix}
                    onHintChange={handleHintChange}
                    onResetHints={handleResetHints}
                    controlRef={optimizerControl}
                    onRunningChange={setOptimizerRunning}
                  />
                  </div>
                )}
              </main>

              {/* UMA DRAWER - Slides in from left */}
              <aside class={`v2-uma-drawer ${umaDrawerOpen ? "open" : ""}`}>
                {/* Toggle tab attached to drawer edge */}
                <button
                  class="v2-uma-toggle"
                  onClick={() => setUmaDrawerOpen(!umaDrawerOpen)}
                >
                  ▶ Uma
                </button>

                <div class="v2-drawer-header">
                  <h2>{mode === "team" ? (editingTeam ? editingTeam.name : "Team umas") : "Edit umas"}</h2>
                  <button
                    aria-label="Close Edit umas"
                    onClick={() => {
                      setUmaDrawerOpen(false);
                      setMobileView("track");
                    }}
                  >
                    <X size={16} />
                  </button>
                </div>

                {mode === "team" ? (
                  editingTeam && (
                    <div class="v2-uma-tabs v2-team-uma-tabs">
                      {editingTeam.runners.map((u, i) => (
                        <button
                          type="button"
                          key={i}
                          class={!teamDrawerUmas && teamTabIndex === i ? "active" : ""}
                          aria-pressed={!teamDrawerUmas && teamTabIndex === i}
                          onClick={() => {
                            setTeamDrawerTab(i);
                            setTeamDrawerUmas(false);
                            setTeamNotice("");
                          }}
                        >
                          Uma {i + 1}
                        </button>
                      ))}
                      <button
                        type="button"
                        class={`v2-uma-tab-umas ${teamDrawerUmas ? "active" : ""}`}
                        aria-pressed={teamDrawerUmas}
                        onClick={() => {
                          setTeamDrawerUmas(true);
                          setTeamNotice("");
                        }}
                      >
                        <LayoutGrid size={14} />
                        My umas
                      </button>
                    </div>
                  )
                ) : (
                  <div class="v2-uma-tabs">
                    <button
                      type="button"
                      class={activeUmaTab === 1 ? "active" : ""}
                      onClick={() => setActiveUmaTab(1)}
                    >
                      Uma 1
                    </button>
                    {mode === "compare" && (
                      <>
                        <Tooltip content="Swap Uma 1 and Uma 2" position="bottom">
                          <button
                            type="button"
                            class="v2-uma-swap"
                            aria-label="Swap Uma 1 and Uma 2"
                            onClick={handleSwapUmas}
                          >
                            <ArrowLeftRight size={14} />
                          </button>
                        </Tooltip>
                        <button
                          type="button"
                          class={activeUmaTab === 2 ? "active" : ""}
                          onClick={() => setActiveUmaTab(2)}
                        >
                          Uma 2
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      class={`v2-uma-tab-umas ${activeUmaTab === "umas" ? "active" : ""}`}
                      onClick={() => setActiveUmaTab("umas")}
                    >
                      <LayoutGrid size={14} />
                      My umas
                    </button>
                  </div>
                )}

                <div class="v2-drawer-content">
                  {globalsimDropped > 0 && (
                    <div class="v2-globalsim-note v2-globalsim-note-dismissible">
                      <span>
                        {globalsimDropped} skill
                        {globalsimDropped === 1 ? "" : "s"} left out: can't be simulated yet.
                      </span>
                      <button
                        type="button"
                        class="v2-globalsim-error-dismiss"
                        aria-label="Dismiss note"
                        onClick={() => setGlobalsimDropped(0)}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  )}
                  {mode === "team" ? (
                    !editingTeam ? (
                      <p class="v2-team-hint">No team selected. Make or pick one first.</p>
                    ) : (
                      <>
                        <div class="v2-team-name v2-drawer-team-name">
                          <Input
                            label="Team name"
                            value={editingTeam.name}
                            onInput={(v) => updateLeagueTeam(editingTeam.id, (t) => ({ ...t, name: v.slice(0, MAX_NAME) }))}
                            onBlur={() => {
                              if (!editingTeam.name.trim()) updateLeagueTeam(editingTeam.id, (t) => ({ ...t, name: "Team" }));
                            }}
                          />
                        </div>
                        {teamDrawerUmas ? (
                          <UmasHub
                            view={umasView}
                            onViewChange={setUmasView}
                            saved={() => (
                              <TraineesTab
                                key={savedTabKey}
                                onImportRace={() => setRaceImport({ returnToTeam: false })}
                                onLoadToUma1={pickIntoTeam}
                                onLoadToUma2={pickIntoTeam}
                                currentMode="team"
                                currentUma1={uma1}
                                currentUma2={uma2}
                                pickLabel={`Use for Uma ${teamTabIndex + 1}`}
                              />
                            )}
                            roster={() => (
                              <UmasTab
                                state={umasState}
                                onStateChange={setUmasState}
                                onLoadToUma1={pickIntoTeam}
                                onLoadToUma2={pickIntoTeam}
                                currentMode="team"
                                course={courseData[courseId]}
                                pickLabel={`Use for Uma ${teamTabIndex + 1}`}
                              />
                            )}
                          />
                        ) : editingRunner ? (
                          <>
                            <div class="v2-team-uma-panel">
                              {teamNotice && <div class="v2-team-notice" role="status">{teamNotice}</div>}
                              <V2UmaPanel
                                key={`${editingTeam.id}-${teamTabIndex}`}
                                course={courseData[courseId]}
                                state={editingRunner}
                                onChange={(upd) => setTeamRunner(editingTeam.id, teamTabIndex, { ...editingRunner, ...upd })}
                                onLoad={(s) => setTeamRunner(editingTeam.id, teamTabIndex, s)}
                                title={`Umamusume ${teamTabIndex + 1}`}
                                headerActions={
                                  <>
                                    <Button variant="secondary" size="sm" onClick={copyTeamRunner}>Copy</Button>
                                    <Button variant="secondary" size="sm" disabled={!teamClip} onClick={pasteTeamRunner}>Paste</Button>
                                    <Button variant="secondary" size="sm" onClick={() => pickIntoTeam(uma1)}>Use Compare's Uma 1</Button>
                                    <Button variant="secondary" size="sm" onClick={() => pickIntoTeam(uma2)}>Use Compare's Uma 2</Button>
                                  </>
                                }
                                courseDistance={
                                  (courseData as Record<string, { distance: number }>)[
                                    courseId
                                  ]?.distance
                                }
                                hideNotInGame={hideNotInGame}
                                wideSkills={wideSkills}
                                setWideSkills={setWideSkills}
                                globalsimSkillIds={globalsimSkillIds}
                                onOpenAllSaved={() => { setTeamDrawerUmas(true); setUmasView("saved"); }}
                              />
                            </div>
                          </>
                        ) : (
                          <p class="v2-team-hint">This team has no uma in this slot.</p>
                        )}
                      </>
                    )
                  ) : (
                    <>
                      {activeUmaTab === 1 && (
                        <V2UmaPanel
                          course={courseData[courseId]}
                          state={uma1}
                          onChange={handleUma1Change}
                          onLoad={handleUma1Load}
                          onReset={handleUma1Reset}
                          onResetAll={mode === "compare" ? handleResetAll : undefined}
                          title="Umamusume 1"
                          headerActions={mode === "compare" ? (
                            <Tooltip content="Copy to Uma 2" position="bottom">
                              <button
                                type="button"
                                class="v2-uma-action-btn v2-uma-copy-btn"
                                aria-label="Copy to Uma 2"
                                onClick={() => handleCopyUma(1)}
                              >
                                <Copy size={14} />
                                <span class="v2-uma-copy-label">Copy to Uma 2</span>
                              </button>
                            </Tooltip>
                          ) : undefined}
                          courseDistance={
                            (courseData as Record<string, { distance: number }>)[
                              courseId
                            ]?.distance
                          }
                          hideNotInGame={hideNotInGame}
                          wideSkills={wideSkills}
                          setWideSkills={setWideSkills}
                          globalsimSkillIds={globalsimSkillIds}
                          onOpenAllSaved={() => { setActiveUmaTab("umas"); setUmasView("saved"); }}
                        />
                      )}
                      {mode === "compare" && activeUmaTab === 2 && (
                        <V2UmaPanel
                          course={courseData[courseId]}
                          state={uma2}
                          onChange={handleUma2Change}
                          onLoad={handleUma2Load}
                          onReset={handleUma2Reset}
                          onResetAll={mode === "compare" ? handleResetAll : undefined}
                          title="Umamusume 2"
                          headerActions={
                            <Tooltip content="Copy to Uma 1" position="bottom">
                              <button
                                type="button"
                                class="v2-uma-action-btn v2-uma-copy-btn"
                                aria-label="Copy to Uma 1"
                                onClick={() => handleCopyUma(2)}
                              >
                                <Copy size={14} />
                                <span class="v2-uma-copy-label">Copy to Uma 1</span>
                              </button>
                            </Tooltip>
                          }
                          courseDistance={
                            (courseData as Record<string, { distance: number }>)[
                              courseId
                            ]?.distance
                          }
                          hideNotInGame={hideNotInGame}
                          wideSkills={wideSkills}
                          setWideSkills={setWideSkills}
                          globalsimSkillIds={globalsimSkillIds}
                          onOpenAllSaved={() => { setActiveUmaTab("umas"); setUmasView("saved"); }}
                        />
                      )}
                      {activeUmaTab === "umas" && (
                        <UmasHub
                          view={umasView}
                          onViewChange={setUmasView}
                          saved={() => (
                            <TraineesTab
                              key={savedTabKey}
                              onImportRace={() => setRaceImport({ returnToTeam: false })}
                              onLoadToUma1={handleUma1Load}
                              onLoadToUma2={handleUma2Load}
                              currentMode={mode as "compare" | "skill" | "optimizer"}
                              currentUma1={uma1}
                              currentUma2={uma2}
                            />
                          )}
                          roster={() => (
                            <UmasTab
                              state={umasState}
                              onStateChange={setUmasState}
                              onLoadToUma1={(s) => { handleUma1Load(s); setActiveUmaTab(1); }}
                              onLoadToUma2={(s) => { handleUma2Load(s); setActiveUmaTab(2); }}
                              currentMode={mode as "compare" | "skill" | "optimizer"}
                              course={courseData[courseId]}
                            />
                          )}
                        />
                      )}
                    </>
                  )}
                </div>
              </aside>
            </div>
            {/* End v2-content-area */}

            {/* FOOTER */}
            <footer class="v2-footer">
              <details>
                <summary>About and credits</summary>
                <p>
                  Yet Another Umalator is licensed under{" "}
                <a
                  href="https://www.gnu.org/licenses/gpl-3.0.html"
                  target="_blank"
                  rel="noopener"
                >
                  GPL-3.0
                </a>
                .&nbsp; Credit to the original authors:&nbsp;
                <a
                  href="https://github.com/alpha123/uma-tools"
                  target="_blank"
                  rel="noopener"
                >
                  pecan (alpha123)
                </a>
                ,&nbsp;
                <a
                  href="https://github.com/kachi-dev/uma-tools"
                  target="_blank"
                  rel="noopener"
                >
                  the VFalator team (esp. kachi and Jecht)
                </a>
                ,&nbsp;and special thanks to the community at &nbsp;
                <a
                  href="https://discord.gg/moomoocows"
                  target="_blank"
                  rel="noopener"
                >
                  MooMooCord
                </a>
                .
              </p>
              <p>
                Skill data from&nbsp;
                <a href="https://gametora.com/umamusume" target="_blank" rel="noopener">
                  GameTora
                </a>
                . Uma Musume: Pretty Derby and its game art are &copy; Cygames, Inc.
                This site is a fan project, not affiliated with Cygames.
              </p>
              <div class="v2-footer-links">
                <a
                  href="https://github.com/John-UNOwen/Yet-Another-Umalator-Fork"
                  target="_blank"
                  rel="noopener"
                >
                  GitHub
                </a>
                &nbsp;|&nbsp;
                <a
                  href="https://github.com/John-UNOwen/Yet-Another-Umalator-Fork/issues"
                  target="_blank"
                  rel="noopener"
                >
                  Feedback
                </a>
                &nbsp;|&nbsp;
                {/* The build the site ships: this fork's paired-draws branch of
                    the engine, which is based on daftuyda's upstream. */}
                <a
                  href="https://github.com/John-UNOwen/GlobalSim/tree/paired-draws"
                  target="_blank"
                  rel="noopener"
                >
                  GlobalSim engine
                </a>
                &nbsp;(
                <a
                  href="https://github.com/daftuyda/GlobalSim"
                  target="_blank"
                  rel="noopener"
                >
                  upstream
                </a>
                )
              </div>
              </details>
            </footer>

            {/* Backdrop when drawer is open */}
            {umaDrawerOpen && (
              <div
                class="v2-backdrop"
                onClick={() => {
                  setUmaDrawerOpen(false);
                  setMobileView("track");
                }}
              />
            )}

            {/* Skill info popover */}
            {popoverSkillId && skillChartResults.has(popoverSkillId) && (
              <div
                class="v2-skill-popover"
                onClick={(e) => e.stopPropagation()}
              >
                <div class="v2-skill-popover-header">
                  <img
                    src={`${BASE_PATH}/icons/${skillmeta[popoverSkillId]?.iconId || popoverSkillId}.png`}
                    alt=""
                    class="v2-skill-popover-icon"
                  />
                  <span class="v2-skill-popover-name">
                    {skillDisplayName(popoverSkillId)}
                  </span>
                  <button
                    type="button"
                    class="v2-skill-popover-close"
                    aria-label="Close"
                    onClick={() => setPopoverSkillId(null)}
                  >
                    <X size={16} />
                  </button>
                </div>
                <div class="v2-skill-popover-stats">
                  <span>
                    Mean:{" "}
                    {skillChartResults.get(popoverSkillId)?.mean.toFixed(2)}L
                  </span>
                  <span>
                    Range:{" "}
                    {skillChartResults.get(popoverSkillId)?.min.toFixed(2)} to{" "}
                    {skillChartResults.get(popoverSkillId)?.max.toFixed(2)}L
                  </span>
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    handleAddSkillFromChart(popoverSkillId);
                    setPopoverSkillId(null);
                  }}
                >
                  Add to Uma 1
                </Button>
              </div>
            )}

            {/* Feedback drawer (gated by VITE_ENABLE_FEEDBACK + webhook presence) */}
            {FEEDBACK_ENABLED && (
              <Fragment>
                <FeedbackDrawer
                  isOpen={feedbackDrawerOpen}
                  onClose={() => {
                    setFeedbackDrawerOpen(false);
                    setMobileView("track");
                  }}
                  webhookUrl={DISCORD_FEEDBACK_WEBHOOK}
                />
                {!feedbackDrawerOpen && (
                  <button
                    type="button"
                    class="v2-feedback-toggle"
                    onClick={() => setFeedbackDrawerOpen(true)}
                    aria-label="Send feedback"
                  >
                    <MessageSquare size={18} />
                    <span>Feedback</span>
                  </button>
                )}
              </Fragment>
            )}

            {/* Phone chip and note */}
            {(runNote || otherRunKind) && (
              <div class="v2-mobile-run-banner">
                {runNote ? (
                  <div class="v2-run-note" role="status">{runNote}</div>
                ) : (
                  <button
                    type="button"
                    class="v2-run-chip"
                    onClick={() => requestStopOther(otherRunKind!, false)}
                    title={`Stop ${RUN_KIND_META[otherRunKind!].label.toLowerCase()}`}
                  >
                    {`${RUN_KIND_META[otherRunKind!].label} running · Stop`}
                  </button>
                )}
              </div>
            )}

            {/* Mobile bottom navigation */}
            <MobileNav
              activeView={mobileView}
              onViewChange={handleMobileViewChange}
              onRun={handleRunSimulation}
              runLabel={runLabel}
              isStopping={runIsStop}
              isWaiting={runIsWaiting}
            />

            {/* Mobile settings panel */}
            {mobileSettingsOpen && (
              <>
                <div
                  class="v2-backdrop v2-mobile-backdrop"
                  onClick={() => {
                    setMobileSettingsOpen(false);
                    setMobileView("track");
                  }}
                />
                <div class="v2-mobile-settings open">
                  <div class="v2-mobile-settings-header">
                    <h3>Settings</h3>
                    <button
                      type="button"
                      aria-label="Close settings"
                      onClick={() => {
                        setMobileSettingsOpen(false);
                        setMobileView("track");
                      }}
                    >
                      <X size={16} />
                    </button>
                  </div>
                  <div class="v2-mobile-settings-content">
                    <div class="v2-mobile-settings-section">
                      <h4>Race conditions</h4>
                      <CompactConditions
                        ground={ground}
                        setGround={(v) => {
                          setSelectedPresetId(null);
                          setGround(v);
                        }}
                        weather={weather}
                        setWeather={(v) => {
                          setSelectedPresetId(null);
                          setWeather(v);
                        }}
                        season={season}
                        setSeason={(v) => {
                          setSelectedPresetId(null);
                          setSeason(v);
                        }}
                        time={time}
                        setTime={(v) => {
                          setSelectedPresetId(null);
                          setTime(v);
                        }}
                        globalsimField={globalsimFieldConfig}
                      />
                    </div>
                    <div class="v2-mobile-settings-section">
                      <h4>Simulation</h4>
                      <SimulationSettings
                        samples={samples}
                        setSamples={setSamples}
                        seed={seed}
                        setSeed={setSeedManual}
                        autoSeed={autoSeed}
                        setAutoSeed={setAutoSeed}
                        hideNotInGame={hideNotInGame}
                        setHideNotInGame={setHideNotInGame}
                        showSamples={mode === "compare"}
                        globalsimUncoveredCount={globalsimUncoveredCount}
                        threads={globalsimThreads}
                        setThreads={setGlobalsimThreads}
                        gate={globalsimGate}
                        setGate={setGlobalsimGate}
                        fieldSize={fieldSize}
                        advancedChanged={advancedChanged}
                        simServer={{
                          url: simServerUrl, setUrl: setSimServerUrl,
                          token: simServerToken, setToken: setSimServerToken,
                          online: simServerOnline, cores: simServerCores,
                          tokenRejected: simServerTokenRejected, access: simAccess,
                          engineError: simServerEngineError,
                          check: () => { void checkSimServer({ gesture: true }); },
                          gpu: simServerGpuPlan,
                        }}
                        lastJob={lastSimJob}
                      />
                    </div>
                    <div class="v2-mobile-settings-section">
                      <h4>Appearance</h4>
                      <div class="v2-mobile-settings-row">
                        <label>Dark mode</label>
                        <label class="v2-switch">
                          <input
                            type="checkbox"
                            aria-label="Dark mode"
                            checked={darkMode}
                            onChange={() => setDarkMode(!darkMode)}
                          />
                          <span class="v2-switch-slider" />
                        </label>
                      </div>
                      <div class="v2-mobile-settings-row">
                        <label>Glass</label>
                        <label class="v2-switch">
                          <input
                            type="checkbox"
                            aria-label="Glass"
                            checked={glassMode}
                            onChange={() => setGlassMode(!glassMode)}
                          />
                          <span class="v2-switch-slider" />
                        </label>
                      </div>
                      <div class="v2-mobile-settings-row v2-mobile-color-row">
                        <label>Color</label>
                        <div class="v2-color-toggle">
                          {COLOR_PALETTES.map((palette) => (
                            <button
                              key={palette}
                              type="button"
                              class={`v2-color-swatch ${palette} ${colorPalette === palette ? 'active' : ''}`}
                              onClick={() => setColorPalette(palette)}
                              title={paletteName(palette)}
                              aria-label={`${paletteName(palette)} accent`}
                              aria-pressed={colorPalette === palette}
                            />
                          ))}
                        </div>
                      </div>
                    </div>
                    <div class="v2-mobile-settings-section">
                      <h4>Messages</h4>
                      <ResetDismissedButton className="v2-mobile-settings-btn" />
                    </div>
                    <div class="v2-mobile-settings-section">
                      <h4>Share</h4>
                      <Button
                        variant="secondary"
                        className="v2-mobile-settings-btn"
                        onClick={() => void handleCopyLink()}
                        icon={<Link size={14} />}
                      >
                        Copy link
                      </Button>
                    </div>
                    {FEEDBACK_ENABLED && (
                      <div class="v2-mobile-settings-section">
                        <h4>Actions</h4>
                        <Button
                          variant="secondary"
                          className="v2-mobile-settings-btn"
                          onClick={() => setFeedbackDrawerOpen(true)}
                          icon={<MessageSquare size={14} />}
                        >
                          Send feedback
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </IntlProvider>
    </Language.Provider>
  );
}

render(<App />, document.getElementById("app")!);
initAnalytics();

