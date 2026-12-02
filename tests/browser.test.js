"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function createClassList() {
  const values = new Set(["hidden"]);
  return {
    add: (...names) => names.forEach((name) => values.add(name)),
    remove: (...names) => names.forEach((name) => values.delete(name)),
    contains: (name) => values.has(name),
    toggle: (name, force) => {
      if (force === true) values.add(name);
      else if (force === false) values.delete(name);
      else if (values.has(name)) values.delete(name);
      else values.add(name);
    },
  };
}

function createElement(id) {
  return {
    id,
    value: "0",
    textContent: "",
    innerHTML: "",
    classList: createClassList(),
    addEventListener() {},
    setAttribute() {},
    focus() {},
  };
}

let now = 1000, frame, reducedMotion = false;
const arcs = [], fills = [], outlines = [], lines = [];
let strokeColor, fillColor, fillAlpha = 1;
const alphaStack = [];
const context2d = {
  clearRect() {},
  fillRect(...args) { fills.push([fillColor, ...args, fillAlpha]); },
  strokeRect(...args) { outlines.push([strokeColor, ...args]); },
  beginPath() {},
  arc(...args) { arcs.push([strokeColor, ...args]); },
  moveTo() {},
  lineTo(...args) { lines.push([strokeColor, ...args]); },
  stroke() {},
  save() { alphaStack.push(fillAlpha); },
  restore() { fillAlpha = alphaStack.pop(); },
  set fillStyle(value) { fillColor = value; },
  set strokeStyle(value) { strokeColor = value; },
  set shadowColor(value) {},
  set shadowBlur(value) {},
  set globalAlpha(value) { fillAlpha = value; },
};

const ids = [
  "game", "turns", "best", "stage", "difficulty", "seed", "mode", "focus", "hud",
  "overlay", "final-turns", "death-cause", "final-seed", "final-mode", "stage-banner", "status",
  "settings", "settings-back", "settings-save", "settings-reset", "settings-profile",
  "set-wallCount", "set-wallCountNum", "set-initialEnemies", "set-initialEnemiesNum",
  "set-initialSpawn", "set-initialSpawnNum", "set-rampSpeed", "set-rampSpeedNum",
  "set-escapePenalty", "set-escapePenaltyNum", "set-gapFill", "set-gapFillNum",
];
const elements = new Map(ids.map((id) => [id, createElement(id)]));
elements.get("game").width = 600;
elements.get("game").height = 600;
elements.get("game").getContext = () => context2d;

const storage = new Map();
const windowObject = {
  localStorage: {
    getItem: (key) => storage.get(key) || null,
    setItem: (key, value) => storage.set(key, value),
  },
  addEventListener() {},
  requestAnimationFrame(callback) { frame = callback; },
  matchMedia() { return { get matches() { return reducedMotion; } }; },
  prompt() { return null; },
  alert() {},
};
const documentObject = {
  getElementById: (id) => elements.get(id) || null,
};

const context = {
  window: windowObject,
  document: documentObject,
  crypto: {
    getRandomValues(values) {
      values[0] = 1234;
      return values;
    },
  },
  performance: { now: () => now },
  console,
  Date,
  Math,
  Promise,
  Set,
  Map,
  Object,
  Array,
  Number,
  String,
  Boolean,
  Uint32Array,
  setTimeout,
  clearTimeout,
};

vm.createContext(context);
const gridSource = fs.readFileSync(require.resolve("../app/grid.js"), "utf8");
const aiSource = fs.readFileSync(require.resolve("../app/ai.js"), "utf8");
const configSource = fs.readFileSync(require.resolve("../app/config.js"), "utf8");
const generationSource = fs.readFileSync(require.resolve("../app/generation.js"), "utf8");
const movementSource = fs.readFileSync(require.resolve("../app/movement.js"), "utf8");
const progressionSource = fs.readFileSync(require.resolve("../app/progression.js"), "utf8");
const stateSource = fs.readFileSync(require.resolve("../app/state.js"), "utf8");
const storageSource = fs.readFileSync(require.resolve("../app/storage.js"), "utf8");
const presentationSource = fs.readFileSync(require.resolve("../app/presentation.js"), "utf8");
vm.runInContext(gridSource, context);
vm.runInContext(aiSource, context);
vm.runInContext(configSource, context);
vm.runInContext(generationSource, context);
vm.runInContext(movementSource, context);
vm.runInContext(progressionSource, context);
vm.runInContext(stateSource, context);
vm.runInContext(storageSource, context);
vm.runInContext(presentationSource, context);
vm.runInContext(fs.readFileSync(require.resolve("../app/game.js"), "utf8"), context);

assert.equal(typeof windowObject.__ommGetState, "function", "browser boot must expose state access");
assert.equal(typeof windowObject.__ommMove, "function", "browser boot must expose movement");
assert.equal(typeof windowObject.__ommCommand, "function", "browser boot must expose commands");
assert.equal(windowObject.__ommGetState().seed, 1234, "browser boot must create the initial run");

// Isolate each boot to verify recovery without leaking globals between runs.
const source = fs.readFileSync(require.resolve("../app/game.js"), "utf8");
function bootWithStorage(raw, inaccessible = false, audio = {}) {
  const backing = new Map([["one-more-move-memory-v2", raw]]);
  const browser = {
    ...windowObject,
    ...audio,
    localStorage: {
      getItem(key) { if (inaccessible) throw new Error("Storage blocked"); return backing.get(key) ?? null; },
      setItem(key, value) { if (inaccessible) throw new Error("Storage blocked"); backing.set(key, value); },
    },
  };
  const sandbox = vm.createContext({ ...context, window: browser });
  vm.runInContext(gridSource, sandbox);
  vm.runInContext(aiSource, sandbox);
  vm.runInContext(configSource, sandbox);
  vm.runInContext(generationSource, sandbox);
  vm.runInContext(movementSource, sandbox);
  vm.runInContext(progressionSource, sandbox);
  vm.runInContext(stateSource, sandbox);
  vm.runInContext(storageSource, sandbox);
  vm.runInContext(presentationSource, sandbox);
  vm.runInContext(source, sandbox);
  return { api: browser, state: browser.__ommGetState(), backing };
}
{
  const { api, state } = bootWithStorage(JSON.stringify({
    difficulty: "constructor", settings: [], bestScores: { "standard:RUN": "not-a-score" }, muted: "false"
  }));
  assert.equal(state.difficulty, "standard", "inherited object names are not difficulty profiles");
  assert.equal(state.best, 0, "corrupt best score must fall back to zero");
  assert.equal(api.__ommCommand("difficulty", "toString"), false, "invalid difficulty command rejected");
}
{
  const { state } = bootWithStorage(JSON.stringify({
    difficulty: "hard", settings: {}, bestScores: { "hard:RUN": "42", "hard:NEW": -5 }
  }));
  assert.equal(state.difficulty, "hard");
  assert.equal(state.best, 42, "valid legacy numeric score is preserved");
}
for (const raw of ["{invalid", "null", "[]"]) {
  const { state } = bootWithStorage(raw);
  assert.equal(state.difficulty, "standard");
  assert.equal(state.best, 0);
}
{
  const { state } = bootWithStorage(null, true);
  assert.equal(state.difficulty, "standard", "blocked localStorage must not prevent boot");
}

{
  const { api, state, backing } = bootWithStorage(JSON.stringify({
    difficulty: "standard", bestScores: { "standard:RUN": 42, "hard:RUN": 17 }
  }));
  assert.equal(api.__ommCommand("difficulty", "hard"), true);
  const next = api.__ommGetState();
  assert.notEqual(next, state);
  assert.equal(next.difficulty, "hard");
  assert.equal(next.seed, state.seed);
  assert.equal(next.seedMode, state.seedMode);
  assert.equal(next.turns, 0);
  assert.equal(next.best, 17);
  assert.equal(api.__ommCommand("difficulty", "hard"), true);
  assert.equal(api.__ommGetState(), next);
  assert.equal(api.__ommCommand("difficulty-next"), true);
  assert.equal(api.__ommGetState().difficulty, "hardcore");
  assert.equal(api.__ommCommand("difficulty-next"), true);
  assert.equal(api.__ommGetState().difficulty, "standard");
  assert.equal(api.__ommGetState().best, 42);
  const saved = backing.get("one-more-move-memory-v2");
  assert.equal(bootWithStorage(saved).state.difficulty, "standard");
}

// Every effective gameplay tuning field independently makes a stored run custom.
const defaults = { version: 2, walls: 10, initialEnemies: 2, initialSpawn: 10,
  rampSpeed: 15, escapePenalty: 1.5, gapFillBonus: 3 };
for (const difficulty of ["standard", "hard", "hardcore"]) {
  for (const [field, value] of Object.entries({ walls: 0, initialEnemies: 1,
    initialSpawn: 30, rampSpeed: 60, escapePenalty: 0.5, gapFillBonus: 0 })) {
    const { api, state } = bootWithStorage(JSON.stringify({
      difficulty, settings: { "one-more-move-tuning-v2": { ...defaults, [field]: value } },
      bestScores: { [difficulty + ":RUN"]: 42 },
    }));
    assert.equal(state.difficulty, difficulty, "AI profile remains unchanged");
    assert.equal(elements.get("difficulty").textContent, "CUSTOM", field);
    assert.equal(elements.get("best").textContent, "—", field);
    assert.equal(state.best, 0, "custom runs must not read official scores");
    api.__ommCommand("difficulty-next");
    assert.equal(elements.get("difficulty").textContent, "CUSTOM", "profile cycling cannot hide custom");
    api.__ommCommand("daily");
    assert.equal(elements.get("difficulty").textContent, "CUSTOM", "daily remains unranked");
    api.__ommCommand("restart");
    assert.equal(elements.get("difficulty").textContent, "CUSTOM", "replay remains unranked");
  }
  const { state } = bootWithStorage(JSON.stringify({
    difficulty, settings: { "one-more-move-tuning-v2": defaults },
    bestScores: { [difficulty + ":RUN"]: 42 },
  }));
  assert.equal(elements.get("difficulty").textContent, difficulty.toUpperCase());
  assert.equal(state.best, 42, "default tuning retains existing scores");
}

// Exercise the actual browser command -> canvas pipeline with a controlled visual clock.
function drawFrame() {
  arcs.length = fills.length = outlines.length = lines.length = 0;
  frame();
}
function effectFixture(audio = {}, raw = null) {
  now += 1000;
  const fixture = bootWithStorage(raw, false, audio);
  const { state } = fixture;
  state.walls.clear();
  state.player = { x: 5, y: 5 };
  state.enemies = [{ id: 0, x: 0, y: 0, phase: 0, stunned: 0, intent: null, intentLock: 0 }];
  state.portal = null;
  state.nextPortalAtTurn = 999;
  state.nextSpawnTurn = 999;
  // Freeze the next enemy turn in these fixtures to avoid real timers.
  state.freezeNext = true;
  return fixture;
}
{
  const { api, state } = effectFixture();
  assert.equal(api.__ommCommand("phase"), true);
  assert.equal(api.__ommMove(1, 1), false, "invalid phase emits no afterimage");
  drawFrame();
  assert.equal(fills.some(([color]) => color === "#76baff"), false);
  assert.equal(api.__ommMove(1, 0), true);
  drawFrame();
  assert.equal(fills.filter(([color]) => color === "#76baff").length, 2);
  assert.equal(state.turns, 1);
  assert.equal(state.inputLocked, false, "visual duration does not lock input");
  now += 420;
  drawFrame();
  assert.equal(fills.some(([color]) => color === "#76baff"), false);
  assert.equal(outlines.some(([color]) => color === "#8cecff"), true, "freeze lasts independently");
  now += 30;
  drawFrame();
  assert.equal(outlines.some(([color]) => color === "#8cecff"), false);
}
{
  const { api, state } = effectFixture();
  state.enemies[0].x = 6;
  state.enemies[0].y = 5;
  state.enemies.push({ id: 1, x: 0, y: 1, phase: 0, stunned: 0, intent: null, intentLock: 0 });
  assert.equal(api.__ommCommand("phase"), true);
  assert.equal(api.__ommMove(1, 0), true);
  assert.equal(state.enemies[0].stunned, 1);
  now += 210;
  drawFrame();
  const affected = fills.find(([color, x, y]) => color === "#6aaeff" && x === 364 && y === 304);
  const unaffected = fills.find(([color, x, y]) => color === "#c43636" && x === 4 && y === 64);
  assert.ok(affected && affected[5] >= 0.47 && affected[5] <= 0.50, "phased enemy has bounded transparency");
  assert.equal(unaffected[5], 1, "unaffected enemy stays fully visible");
  assert.equal(state.inputLocked, false);
  reducedMotion = true;
  drawFrame();
  const reducedAlpha = fills.find(([color, x]) => color === "#6aaeff" && x === 364)[5];
  now += 40;
  drawFrame();
  assert.equal(fills.find(([color, x]) => color === "#6aaeff" && x === 364)[5], reducedAlpha);
  assert.equal(reducedAlpha, 0.72);
  reducedMotion = false;
  now += 170;
  drawFrame();
  assert.equal(fills.find(([color, x]) => color === "#6aaeff" && x === 364)[5], 0.55, "returns to normal stunned rendering");
}
{
  const { api, state } = effectFixture();
  state.tokens.wall = 1;
  state.walls.add("6,5");
  assert.equal(api.__ommCommand("wall"), true);
  drawFrame();
  assert.equal(arcs.length, 0, "arming is not traversal");
  assert.equal(api.__ommMove(1, 0), true);
  drawFrame();
  assert.equal(arcs.filter(([color]) => color === "#76baff").length, 2);
  now += 190;
  drawFrame();
  const wall = fills.find(([color, x, y]) => color === "#5a5a5a" && x === 364 && y === 304);
  assert.ok(wall && wall[5] >= 0.47 && wall[5] <= 0.50, "wall fades without disappearing");
  assert.ok(fills.some(([color, x, y, width]) => color === "#3a7bd5" && x === 371 && y === 311 && width === 38), "player remains solid with a visible phased wall rim");
  now += 190;
  drawFrame();
  assert.equal(arcs.length, 0);
  assert.equal(fills.find(([color, x, y]) => color === "#5a5a5a" && x === 364 && y === 304)[5], 1, "wall opacity restored");
  assert.ok(fills.some(([color, x, y, width]) => color === "#3a7bd5" && x === 364 && y === 304 && width === 52), "player silhouette restored");
}
{
  const { api, state } = effectFixture();
  state.tokens.diag = 1;
  assert.equal(api.__ommMove(1, 1), true);
  drawFrame();
  assert.equal(lines.some(([color]) => color === "#76baff"), true);
  now += 240;
  drawFrame();
  assert.equal(lines.length, 0);
}
{
  const { api, state } = effectFixture();
  state.tokens.timeFreeze = 1;
  assert.equal(api.__ommCommand("time-start"), true);
  drawFrame();
  assert.equal(outlines.some(([color]) => color === "#8cecff"), true);
  assert.equal(fills.some(([color]) => color === "#a45a5a"), true);
  assert.equal(api.__ommCommand("time-end"), true);
  drawFrame();
  assert.equal(outlines.some(([color]) => color === "#8cecff"), false);
}
{
  const { api, state } = effectFixture();
  state.stage = 14;
  state.portal = { x: 6, y: 5 };
  assert.equal(api.__ommMove(1, 0), true);
  assert.equal(state.stage, 15);
  assert.equal(state.turns, 0, "portal remains zero-turn");
  assert.equal(state.hasExtraLife, true);
  assert.equal(elements.get("status").textContent, "EXTRA LIFE EARNED");
  drawFrame();
  assert.equal(arcs.some(([color]) => color === "#ffffff"), true);
  assert.equal(arcs.some(([color]) => color === "#ffd36c"), true);
  reducedMotion = true;
  drawFrame();
  const staticRadii = arcs.map(arc => arc[3]);
  now += 100;
  drawFrame();
  assert.deepEqual(arcs.map(arc => arc[3]), staticRadii, "reduced motion has static geometry");
  reducedMotion = false;
  now += 350;
  drawFrame();
  assert.equal(arcs.some(([color]) => color === "#ffffff"), false);
  assert.equal(arcs.some(([color]) => color === "#ffd36c"), true);
  now += 350;
  drawFrame();
  assert.equal(arcs.length, 0);
  assert.equal(elements.get("status").classList.contains("hidden"), false, "legacy status expires after its deadline");
  now++;
  drawFrame();
  assert.equal(elements.get("status").classList.contains("hidden"), true);
}
{
  const { api, state } = effectFixture();
  state.hasExtraLife = true;
  state.enemies[0].x = 6;
  state.enemies[0].y = 5;
  assert.equal(api.__ommMove(1, 0), true);
  assert.equal(state.hasExtraLife, false);
  assert.equal(state.gameOver, false);
  drawFrame();
  assert.equal(arcs.filter(([color]) => color === "#ffd36c").length, 6);
  now += 400;
  drawFrame();
  assert.equal(arcs.filter(([color]) => color === "#ffd36c").length, 1);
  assert.equal(api.__ommCommand("restart"), true);
  drawFrame();
  assert.equal(arcs.length, 0, "new run clears previous effects");
}
// Record schedules, not perceived loudness. No device audio required for this fixture.
function audioRecorder() {
  const tones = [];
  let constructed = 0;
  class AudioContext {
    constructor() { constructed++; this.state = "running"; this.destination = {}; }
    get currentTime() { return now / 1000; }
    createOscillator() {
      const tone = { starts: [], stops: [], frequency: [], gain: [] };
      tones.push(tone);
      return { frequency: {
        setValueAtTime: (v, time) => tone.frequency.push([v, time]),
        exponentialRampToValueAtTime: (v, time) => tone.frequency.push([v, time]),
      }, start: time => tone.starts.push(time), stop: time => tone.stops.push(time),
      connect(volume) { tone.gain = volume.events; }, disconnect() {} };
    }
    createGain() {
      const events = [];
      const record = (v, time) => events.push([v, time]);
      return { events, gain: { setValueAtTime: record, linearRampToValueAtTime: record, exponentialRampToValueAtTime: record }, connect() {}, disconnect() {} };
    }
  }
  return { AudioContext, tones, constructed: () => constructed };
}
function testAudioFixture(raw = null) {
  const recorder = audioRecorder();
  return { ...effectFixture({ AudioContext: recorder.AudioContext }, raw), ...recorder };
}
function frequencies(tones) { return tones.map(tone => tone.frequency[0]?.[0]); }
// Check the complete gain envelope, not only whether oscillators start.
// These are schedule assertions; physical loudness is owner-verified.
function assertSpecialEnvelope(tones, originalPeaks) {
  assert.equal(tones.length, originalPeaks.length);
  let summedPeak = 0;
  for (let i = 0; i < tones.length; i++) {
    const tone = tones[i];
    const start = tone.starts[0], end = tone.stops[0], duration = end - start;
    const level = 3 * Math.min(.12, originalPeaks[i] * 2.25);
    const expected = [[0, start], [level, start + Math.min(.018, duration / 3)],
      [level * .55, start + duration * .65], [.0001, end - .004], [0, end]];
    assert.equal(tone.gain.length, expected.length, "special cue has a sustained body and short release");
    for (let j = 0; j < expected.length; j++) {
      assert.ok(Math.abs(tone.gain[j][0] - expected[j][0]) < 1e-9, "gain value");
      assert.ok(Math.abs(tone.gain[j][1] - expected[j][1]) < 1e-9, "gain timestamp");
      if (j) assert.ok(tone.gain[j][1] > tone.gain[j-1][1], "monotonic automation");
    }
    summedPeak += level;
  }
  assert.ok(summedPeak <= .9, "conservative summed peak headroom at master output");
}
function assertOrdinaryEnvelope(tone, peak) {
  const start = tone.starts[0], end = tone.stops[0], duration = end - start;
  const level = 3 * peak;
  const expected = [[0, start], [level, start + Math.min(.008, duration / 3)],
    [level * .55, start + duration * .65], [.0001, end - .004], [0, end]];
  assert.equal(tone.gain.length, expected.length, "ordinary cue has an audible body");
  for (let j = 0; j < expected.length; j++) {
    assert.ok(Math.abs(tone.gain[j][0] - expected[j][0]) < 1e-9, "ordinary gain value");
    assert.ok(Math.abs(tone.gain[j][1] - expected[j][1]) < 1e-9, "ordinary gain timestamp");
    if (j) assert.ok(tone.gain[j][1] > tone.gain[j-1][1], "monotonic ordinary automation");
  }
}

// Independently exercise the presentation-owned ordinary sound entry points.
// All use the real scheduler with the recording AudioContext, not mock cues.
{
  const recorder = audioRecorder();
  const originalAudio = windowObject.AudioContext;
  windowObject.AudioContext = recorder.AudioContext;
  try {
    const presentation = vm.runInContext("OMMPresentation", context).createPresentation({
      hasDOM: true, getState: () => null, getMuted: () => false, performanceNow: () => now,
    });
    presentation.playMoveSound();
    now += 1000;
    presentation.playEnemySound();
    now += 1000;
    presentation.playDeathSound();
    assert.deepEqual(frequencies(recorder.tones), [480, 260, 180]);
    [.06, .08, .1].forEach((peak, i) => assertOrdinaryEnvelope(recorder.tones[i], peak));
    [ .12, .14, .22 ].forEach((duration, i) => {
      const tone = recorder.tones[i];
      assert.ok(Math.abs(tone.stops[0] - tone.starts[0] - duration) < 1e-9);
    });
    now += 1000;
    presentation.playMoveSound();
    presentation.playEnemySound();
    const [move, enemy] = recorder.tones.slice(-2);
    assert.equal(move.stops.length, 1, "immediate enemy reply does not cancel the move");
    assert.ok(Math.abs(enemy.starts[0] - move.stops[0]) < 1e-9, "ordinary cues do not overlap");
    assertOrdinaryEnvelope(move, .06);
    assertOrdinaryEnvelope(enemy, .08);
    presentation.playMoveSound();
    assert.equal(enemy.stops.length, 2, "new input discards pending enemy reply");
    presentation.playEnemySound();
    const pending = recorder.tones.at(-1);
    presentation.playDeathSound();
    assert.equal(pending.stops.length, 2, "death cancels pending ordinary feedback");
    assertOrdinaryEnvelope(recorder.tones.at(-1), .1);
  } finally {
    windowObject.AudioContext = originalAudio;
  }
}

{
  const { api, state, tones } = testAudioFixture();
  assert.equal(api.__ommCommand("phase"), true);
  assert.equal(tones.length, 0, "arming phase is silent");
  assert.equal(api.__ommMove(1, 1), false);
  assert.equal(tones.length, 0, "invalid movement is silent");
  assert.equal(api.__ommMove(1, 0), true);
  assert.deepEqual(frequencies(tones), [340, 720], "phase motif suppresses ordinary/freeze ticks");
  assert.equal(state.turns, 1);
  assert.equal(state.inputLocked, false);
  for (const tone of tones) {
    assert.equal(tone.gain[0][0], 0);
    assert.equal(tone.gain.at(-1)[0], 0);
    assert.ok(Math.max(...tone.gain.map(([v]) => v)) <= .36);
    assert.ok(tone.stops[0] - tone.starts[0] <= .31);
  }
  assertSpecialEnvelope(tones, [.045, .022]);
  drawFrame(); drawFrame();
  assert.equal(tones.length, 2, "render frames never replay sounds");
  assert.equal(api.__ommCommand("restart"), true);
  assert.ok(tones.every(tone => tone.stops.length === 2), "restart cancels pending voices");
}
{
  const { api, state, tones } = testAudioFixture();
  state.tokens.wall = 1;
  state.walls.add("6,5");
  assert.equal(api.__ommCommand("wall"), true);
  assert.equal(tones.length, 0);
  assert.equal(api.__ommMove(1, 0), true);
  assert.deepEqual(frequencies(tones), [230, 460]);
  assertSpecialEnvelope(tones, [.055, .017]);
}
{
  const { api, state, tones } = testAudioFixture();
  state.tokens.diag = 1;
  assert.equal(api.__ommMove(1, 1), true);
  assert.deepEqual(frequencies(tones), [420]);
  assertSpecialEnvelope(tones, [.034]);
}
{
  const { api, tones } = testAudioFixture();
  assert.equal(api.__ommMove(1, 0), true);
  assert.deepEqual(frequencies(tones), [480, 880, 1320], "actual skipped turn has icy chime");
  assertOrdinaryEnvelope(tones[0], .06);
  assertSpecialEnvelope(tones.slice(1), [.032, .012]);
}
{
  const { api, state, tones } = testAudioFixture();
  state.tokens.timeFreeze = 1;
  assert.equal(api.__ommCommand("time-start"), true);
  assert.equal(api.__ommCommand("time-start"), false);
  assert.deepEqual(frequencies(tones), [660]);
  drawFrame(); now += 400; drawFrame();
  assert.equal(tones.length, 1, "time freeze is not a continuous tone");
  assert.equal(api.__ommCommand("time-end"), true);
  assert.equal(api.__ommCommand("time-end"), false);
  assert.deepEqual(frequencies(tones), [660, 260]);
  assertSpecialEnvelope(tones.slice(0, 1), [.045]);
  assertSpecialEnvelope(tones.slice(1), [.036]);
}
{
  const { api, state, tones } = testAudioFixture();
  state.portal = { x: 6, y: 5 };
  assert.equal(api.__ommMove(1, 0), true);
  assert.deepEqual(frequencies(tones), [480, 640, 960]);
  assertOrdinaryEnvelope(tones[0], .06);
  assertSpecialEnvelope(tones.slice(1), [.046, .015]);
  assert.equal(state.turns, 0);
}
{
  const { api, state, tones } = testAudioFixture();
  state.stage = 14; state.portal = { x: 6, y: 5 };
  assert.equal(api.__ommMove(1, 0), true);
  assert.equal(state.hasExtraLife, true);
  assert.deepEqual(frequencies(tones), [480, 640, 960, 523.25, 659.25, 783.99]);
  assert.ok(tones.slice(0, 3).every(tone => tone.stops.length === 2), "life takes priority over portal");
  assertSpecialEnvelope(tones.slice(3), [.052, .045, .032]);
}
{
  const { api, state, tones } = testAudioFixture();
  state.hasExtraLife = true; state.enemies[0].x = 6; state.enemies[0].y = 5;
  assert.equal(api.__ommMove(1, 0), true);
  assert.deepEqual(frequencies(tones), [980, 330, 660]);
  assertSpecialEnvelope(tones, [.033, .047, .035]);
  assert.equal(state.gameOver, false);
}
{
  const { api, state, constructed, tones } = testAudioFixture(JSON.stringify({ muted: true }));
  assert.equal(api.__ommCommand("phase"), true);
  assert.equal(api.__ommMove(1, 0), true);
  assert.equal(state.turns, 1);
  assert.equal(constructed(), 0);
  assert.equal(tones.length, 0);
}
{
  const { api, state } = effectFixture({ AudioContext: class {
    constructor() { this.state = "running"; }
    createOscillator() { throw Error("audio unavailable"); }
  } });
  assert.equal(api.__ommMove(1, 0), true, "audio failure cannot interrupt gameplay");
  assert.equal(state.turns, 1);
}
// Suspended audio must not replay old gestures, even when the browser eventually unlocks.
(async () => {
  async function suspendedFixture() {
    const recorder = audioRecorder();
    let unlock;
    let instance;
    class Suspended extends recorder.AudioContext {
      constructor() { super(); this.state = "suspended"; instance = this; }
      resume() { return new Promise(resolve => { unlock = () => { this.state = "running"; resolve(); }; }); }
    }
    const fixture = effectFixture({ AudioContext: Suspended });
    return { ...fixture, ...recorder, release() { unlock(); }, running() { instance.state = "running"; } };
  }
  {
    const { api, tones, release } = await suspendedFixture();
    assert.equal(api.__ommCommand("phase"), true);
    assert.equal(api.__ommMove(1, 0), true);
    assert.equal(tones.length, 0);
    release(); await Promise.resolve(); await Promise.resolve();
    assert.deepEqual(frequencies(tones), [340, 720], "fresh suspended cue plays once after unlock");
  }
  {
    const { api, tones, release } = await suspendedFixture();
    assert.equal(api.__ommCommand("phase"), true);
    assert.equal(api.__ommMove(1, 0), true);
    now += 121;
    release(); await Promise.resolve(); await Promise.resolve();
    assert.equal(tones.length, 0, "stale cue is discarded");
  }
  {
    const { api, tones, release } = await suspendedFixture();
    assert.equal(api.__ommCommand("phase"), true);
    assert.equal(api.__ommMove(1, 0), true);
    assert.equal(api.__ommCommand("restart"), true);
    release(); await Promise.resolve(); await Promise.resolve();
    assert.equal(tones.length, 0, "pending cue cannot leak across runs");
  }
  {
    const { api, state, tones, release, running } = await suspendedFixture();
    state.tokens.timeFreeze = 1;
    assert.equal(api.__ommCommand("time-start"), true);
    running();
    assert.equal(api.__ommCommand("time-end"), true);
    release(); await Promise.resolve(); await Promise.resolve();
    assert.deepEqual(frequencies(tones), [260], "already audible release is not followed by stale activation");
  }
  console.log("One More Move browser smoke and audio event tests passed.");
})().catch(error => { console.error(error); process.exitCode = 1; });
