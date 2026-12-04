"use strict";

/* =========================
   ONE MORE MOVE — CANONICAL ENGINE
   Canonical runtime orchestration over shared gameplay, state, storage and presentation modules.
========================= */

const OMMCore = (() => {
  const DEBUG = false;
  const grid = typeof module !== "undefined" && module.exports ? require("./grid.js") : OMMGrid;
  const { GRID_SIZE, posKey, samePosition, getNeighbors, reachableTilesFrom, shortestPathDist, shortestPathDistToAny, countEscapeOptionsAt } = grid;
  const config = typeof module !== "undefined" && module.exports ? require("./config.js") : OMMConfig;
  const { DEFAULT_TUNING, BASE_DIFFICULTY_CONFIG, isDifficulty, sanitizeTuning, isCustomTuning, difficultyLabel, getEffectiveConfig } = config;
  const generation = typeof module !== "undefined" && module.exports ? require("./generation.js") : OMMGeneration;
  const { createRng, randomSeed, buildWalls, chooseRevivalTile } = generation;
  const INTENT_FLASH_MS = 100;
  const DEATH_FREEZE_MS = 280;

  const hasDOM = typeof window !== "undefined" && typeof document !== "undefined";
  let state = null;
  let tuning = { ...DEFAULT_TUNING };
  let difficulty = "standard";
  let muted = false;
  let runSequence = 0;
  let headlessRuntime = null;
  const storageModule = typeof module !== "undefined" && module.exports ? require("./storage.js") : OMMStorage;
  const stateModule = typeof module !== "undefined" && module.exports ? require("./state.js") : OMMState;
  const presentationModule = typeof module !== "undefined" && module.exports ? require("./presentation.js") : OMMPresentation;
  const { getBestKey } = storageModule;
  const { memoryStore, loadMemoryStore, saveMemoryStore, loadTuning, persistTuning } = storageModule.createStorage({ hasDOM, debugLog });

  function saveTuning(next) {
    // A settings dialog left open during a restart cannot modify an active run.
    if (state && !state.gameOver) return false;
    tuning = sanitizeTuning(next);
    persistTuning(tuning);
    return true;
  }

  const { cacheUI, bindUI, openSettings, updateHud, emitEffect, setStatus, showStageBanner, showOverlay, hideOverlay, render, startAnimationLoop, playMoveSound, playEnemySound, playDeathSound, focusCanvas } = presentationModule.createPresentation({
    hasDOM, getState: () => state, getDifficulty: () => difficulty, getTuning: () => tuning,
    getMuted: () => muted, saveTuning, performanceNow, runCommand, attemptMove: (dx, dy) => attemptMove(dx, dy),
  });

  /* =========================
     MOVEMENT / ESCAPE
  ========================= */

  const movementModule = typeof module !== "undefined" && module.exports ? require("./movement.js") : OMMMovement;
  const progression = typeof module !== "undefined" && module.exports ? require("./progression.js") : OMMProgression;
  const { hasPlayerEscape } = movementModule;
  const { attemptMove, activateWallIgnore, activateFreezeTurn, activatePhaseStep, beginTimeFreeze, endTimeFreeze } = movementModule.createMovement({
    getState: () => state, performanceNow, setStatus, updateHud, playMoveSound, handleDeath, advanceStage, queueTurn, emitEffect,
  });

  /* =========================
     AI POLICY
  ========================= */

  const ai = typeof module !== "undefined" && module.exports ? require("./ai.js") : OMMAi;
  const { resolveEnemyDestinations } = ai;

  function planEnemyMovesForState(gameState, cfg = getEffectiveConfig(gameState.difficulty, gameState.stage, gameState.tuning || DEFAULT_TUNING)) {
    // Browser and Electron share the owner-approved production mapping.
    // Node retains the explicit laboratory policy and frozen baseline default.
    const policy = headlessRuntime?.enemyPolicy ?? (hasDOM
      ? (gameState.difficulty === "hard" ? "tactical-v2" : gameState.difficulty === "hardcore" ? "tactical-v4" : "baseline")
      : "baseline");
    if (policy !== "baseline") {
      return ai.planTacticalMovesForState(gameState, cfg, gameState.tuning || tuning, policy);
    }
    return ai.planEnemyMovesForState(gameState, cfg, gameState.tuning || tuning);
  }

  /* =========================
     BROWSER RUNTIME
  ========================= */

  function activeState(expected) {
    return Boolean(state && state === expected && state.runId === expected.runId);
  }

  function initializeState(seed, seedMode, weekly) {
    const gameState = stateModule.initializeState(seed, seedMode, {
      runId: ++runSequence, difficulty: weekly?.difficulty ?? difficulty, tuning: weekly ? DEFAULT_TUNING : tuning,
      best: weekly || isCustomTuning(tuning) ? 0 : Number(memoryStore.bestScores[getBestKey(seedMode, seed, difficulty)] || 0),
    });
    if (weekly) gameState.weekly = { ...weekly, recorded: false };
    return gameState;
  }

  function beginRun(seed, seedMode, weekly) {
    state = initializeState(seed, seedMode, weekly);
    hideOverlay();
    updateHud();
    startAnimationLoop();
    render();
    return state;
  }

  function recordWeeklyResult(gameState, finish) {
    const weekly = gameState.weekly;
    if (!weekly || weekly.recorded) return;
    if (weekly.kind === "portal-rush"
      ? finish !== "first-arrival" || gameState.stage !== weekly.targetStage
      : finish !== "finished") return;

    weekly.recorded = true;
    const board = Array(GRID_SIZE * GRID_SIZE).fill(".");
    const place = (point, mark) => { board[point.y * GRID_SIZE + point.x] = mark; };
    for (const wall of gameState.walls) {
      const [x, y] = wall.split(",").map(Number);
      place({ x, y }, "#");
    }
    for (const enemy of gameState.enemies) place(enemy, "E");
    if (gameState.portal) place(gameState.portal, "O");
    place(gameState.player, "P");
    const proof = {
      challenge: weekly.id, runId: weekly.runId, seed: gameState.seed,
      difficulty: gameState.difficulty, turns: gameState.turns, stage: gameState.stage,
      finish, board: board.join(""), defaultTuning: true,
    };
    document.dispatchEvent(new CustomEvent("omm:weekly-result", { detail: JSON.stringify(proof) }));
  }

  function advanceStage(gameState) {
    const entry = gameState.portal;
    const heldLife = gameState.hasExtraLife;
    progression.advanceStage(gameState, gameState.tuning);
    if (entry) emitEffect(gameState, "portal", [entry]);
    if (!heldLife && gameState.hasExtraLife) {
      emitEffect(gameState, "lifeEarned", [gameState.player]);
      if (hasDOM) setStatus(gameState, "EXTRA LIFE EARNED", 800);
    }
    gameState.effects.stageBannerUntil = performanceNow() + 600;
    showStageBanner(gameState.stage);
    debugLog("Effective config", getEffectiveConfig(gameState.difficulty, gameState.stage, gameState.tuning));
    updateHud();
    recordWeeklyResult(gameState, "first-arrival");
  }

  function finalizeTurn(gameState) {
    progression.finalizeTurn(gameState, gameState.tuning, {
      debugAssertPortal,
      onBest(gameState) {
        if (!headlessRuntime && !gameState.weekly && !isCustomTuning(gameState.tuning)) {
          memoryStore.bestScores[getBestKey(gameState.seedMode, gameState.seed, gameState.difficulty)] = gameState.best;
          saveMemoryStore();
        }
      },
    });
    updateHud();
  }

  function handleDeath(gameState, cause, killer) {
    if (gameState.hasExtraLife) {
      const revivalTile = chooseRevivalTile(gameState);
      if (revivalTile) {
        const impact = gameState.player;
        gameState.hasExtraLife = false;
        gameState.player = revivalTile;
        emitEffect(gameState, "lifeUsed", [impact, revivalTile]);
        gameState.playerTrail.unshift(posKey(revivalTile));
        gameState.playerTrail = gameState.playerTrail.slice(0, 2);
        setStatus(gameState, "EXTRA LIFE USED", 1200);
        updateHud();
        return "REVIVED";
      }
    }

    gameState.gameOver = true;
    gameState.deathCause = cause;
    gameState.effects.freezeUntil = performanceNow() + DEATH_FREEZE_MS;
    gameState.effects.killer = killer ? { x: killer.x, y: killer.y } : null;
    playDeathSound();
    recordWeeklyResult(gameState, "finished");
    render();
    if (hasDOM) setTimeout(() => {
      if (!activeState(gameState)) return;
      showOverlay(cause);
    }, DEATH_FREEZE_MS);
    return "DEAD";
  }

  async function resolveTurnAsync(expectedRunId = state?.runId) {
    const gameState = state;
    if (!gameState || gameState.runId !== expectedRunId || gameState.gameOver || gameState.inputLocked) return false;
    gameState.inputLocked = true;

    try {
      const cfg = getEffectiveConfig(gameState.difficulty, gameState.stage, gameState.tuning);
      if (gameState.freezeNext) {
        gameState.freezeNext = false;
        emitEffect(gameState, "freeze", [], gameState.enemies.map(enemy => enemy.id));
        finalizeTurn(gameState);
        return true;
      }

      await delay(cfg.turnDelay);
      if (!activeState(gameState)) return false;

      const plan = planEnemyMovesForState(gameState, cfg);
      if (headlessRuntime?.captureEnemyTurn) headlessRuntime.captureEnemyTurn(plan);
      if (cfg.showIntentFlash && plan.intentTiles.size) {
        gameState.effects.intentTiles = plan.intentTiles;
        await delay(INTENT_FLASH_MS);
        if (!activeState(gameState)) return false;
        gameState.effects.intentTiles = null;
      }

      gameState.enemies = plan.resolvedMoves;
      playEnemySound();
      const killer = gameState.enemies.find((enemy) => enemy.stunned === 0 && samePosition(enemy, gameState.player));
      if (killer) {
        const result = handleDeath(gameState, "Intercepted.", killer);
        if (result === "DEAD") return false;
      }

      const enemyKeys = new Set(gameState.enemies.map(posKey));
      if (!hasPlayerEscape(gameState, enemyKeys)) {
        const result = handleDeath(gameState, "No escape.", null);
        if (result === "DEAD") return false;
      }

      finalizeTurn(gameState);
      return true;
    } catch (error) {
      if (headlessRuntime) throw error;
      console.error("Turn resolution failed", error);
      if (activeState(gameState)) setStatus(gameState, "TURN ERROR", 1500);
      return false;
    } finally {
      if (activeState(gameState) && !gameState.gameOver) gameState.inputLocked = false;
    }
  }

  function queueTurn(gameState) {
    const turn = resolveTurnAsync(gameState.runId);
    if (headlessRuntime) headlessRuntime.pending = turn;
  }

  function setDifficulty(nextDifficulty) {
    if (!isDifficulty(nextDifficulty)) return false;
    if (state?.weekly && !state.gameOver) return false;
    if (nextDifficulty === difficulty) return true;
    difficulty = nextDifficulty;
    memoryStore.difficulty = difficulty;
    saveMemoryStore();
    if (state) {
      const { seed, seedMode } = state;
      beginRun(seed, state.weekly ? "REPLAY" : seedMode);
      if (hasDOM) document.getElementById("stage-banner")?.classList.add("hidden");
      setStatus(state, `${difficultyLabel(state.difficulty, state.tuning)} — NEW RUN`, 1200);
    }
    return true;
  }

  function runCommand(command, value) {
    switch (command) {
      case "restart":
        if (!state) return false;
        beginRun(state.seed, "REPLAY");
        return true;
      case "new":
        beginRun(randomSeed(), "NEW");
        return true;
      case "daily":
        beginRun(Math.floor(Date.now() / 86400000), "DAILY");
        return true;
      case "manual": {
        if (!hasDOM) return false;
        const input = window.prompt("Enter seed (whole number):");
        if (input === null || input.trim() === "") return false;
        const seed = Number(input);
        if (!Number.isInteger(seed)) {
          window.alert("Invalid seed.");
          return false;
        }
        beginRun(seed, "MANUAL");
        return true;
      }
      case "settings":
        openSettings();
        return true;
      case "difficulty":
        return setDifficulty(value);
      case "difficulty-next": {
        const order = ["standard", "hard", "hardcore"];
        const next = order[(order.indexOf(difficulty) + 1) % order.length];
        return setDifficulty(next);
      }
      case "wall": return activateWallIgnore();
      case "freeze": return activateFreezeTurn();
      case "phase": return activatePhaseStep();
      case "time-start": return beginTimeFreeze();
      case "time-end": return endTimeFreeze();
      default: return false;
    }
  }

  function delay(milliseconds) {
    if (headlessRuntime) {
      headlessRuntime.now += milliseconds;
      return Promise.resolve();
    }
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  function performanceNow() {
    if (headlessRuntime) return headlessRuntime.now;
    return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
  }

  function debugLog(...values) {
    if (DEBUG && typeof console !== "undefined") console.debug("[OMM]", ...values);
  }

  function debugAssertPortal(gameState) {
    if (!DEBUG || !gameState.portal) return;
    const reachable = reachableTilesFrom(gameState.player, gameState.walls);
    console.assert(reachable.has(posKey(gameState.portal)), "Portal must be reachable");
  }

  // Node-only runtime. Sequential isolated runs; canonical movement, AI, rewards and progression.
  function createHeadlessRun({ seed, difficulty: selectedDifficulty = "standard", settings = DEFAULT_TUNING, inputMs = 1000, enemyPolicy = "baseline", traceEnemyTurns = false } = {}) {
    if (hasDOM) throw new Error("Headless runtime is not available in browser play");
    if (headlessRuntime?.busy) throw new Error("A headless command is still resolving");
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff || !isDifficulty(selectedDifficulty)) {
      throw new Error("Invalid seed or difficulty");
    }
    if (!Number.isInteger(inputMs) || inputMs < 0 || inputMs > 60000) throw new Error("Invalid input pace");
    if (!["baseline", "tactical-v2", "tactical-v3", "tactical-v4"].includes(enemyPolicy)) throw new Error("Invalid enemy policy");
    if (typeof traceEnemyTurns !== "boolean") throw new Error("Invalid enemy trace flag");
    difficulty = selectedDifficulty;
    tuning = sanitizeTuning({ ...DEFAULT_TUNING, ...settings });
    const runtime = { now: 0, pending: null, busy: false, enemyPolicy };
    headlessRuntime = runtime;
    const gameState = initializeState(seed, "LAB");
    gameState.best = 0;
    state = gameState;
    function assertActive() {
      if (headlessRuntime !== runtime || !activeState(gameState)) throw new Error("Headless run is no longer active");
    }
    function copyState() {
      const { rng, runId, effects, ...fields } = gameState;
      return JSON.parse(JSON.stringify({
        ...fields,
        walls: [...gameState.walls].sort(),
        clockMs: runtime.now,
        cooldownMs: Math.max(0, gameState.rewardCooldownUntil - runtime.now),
      }));
    }
    function snapshot() {
      assertActive();
      if (runtime.busy) throw new Error("Cannot snapshot a pending turn");
      return copyState();
    }
    if (traceEnemyTurns) {
      runtime.captureEnemyTurn = plan => {
        runtime.enemyTurn = {
          before: copyState(),
          resolvedMoves: JSON.parse(JSON.stringify(plan.resolvedMoves)),
          diagnostics: plan.diagnostics ? JSON.parse(JSON.stringify(plan.diagnostics)) : null,
        };
      };
    }
    async function dispatch(action) {
      assertActive();
      if (runtime.busy) throw new Error("Concurrent commands are not supported");
      if (!action || typeof action !== "object") throw new Error("Invalid action");
      if (gameState.gameOver) return { accepted: false, state: snapshot(), ...(traceEnemyTurns ? {enemyTurn:null} : {}) };
      runtime.busy = true;
      try {
        runtime.pending = null;
        if (traceEnemyTurns) runtime.enemyTurn = null;
        let accepted;
        if (action.type === "wait") {
          if (!Number.isInteger(action.ms) || action.ms < 1 || action.ms > 60000) throw new Error("Invalid wait");
          runtime.now += action.ms;
          accepted = true;
        } else {
          runtime.now += inputMs;
          if (action.type === "move") accepted = attemptMove(action.dx, action.dy);
          else if (action.type === "ability" && ["wall", "freeze", "phase", "time-start", "time-end"].includes(action.name)) {
            accepted = runCommand(action.name);
          } else throw new Error("Unsupported laboratory action");
        }
        if (runtime.pending) await runtime.pending;
        if (gameState.inputLocked && !gameState.gameOver) throw new Error("Turn failed to unlock");
        runtime.busy = false;
        return { accepted, state: snapshot(), ...(traceEnemyTurns ? {enemyTurn:runtime.enemyTurn} : {}) };
      } finally {
        runtime.busy = false;
      }
    }
    return Object.freeze({ snapshot, dispatch });
  }

  function boot() {
    if (!hasDOM) return;
    cacheUI();
    loadMemoryStore();
    difficulty = isDifficulty(memoryStore.difficulty) ? memoryStore.difficulty : "standard";
    muted = memoryStore.muted;
    tuning = loadTuning();
    bindUI();
    window.addEventListener("omm:weekly-start", event => {
      if (!document.querySelector(".weekly-launcher") || typeof event.detail !== "string") return;
      let challenge;
      try { challenge = JSON.parse(event.detail); } catch { return; }
      if (!challenge || !/^OMM-W\d{3,4}$/.test(challenge.id) || !/^[a-f0-9]{32}$/.test(challenge.runId) ||
          !Number.isInteger(challenge.seed) || challenge.seed < 0 || challenge.seed > 0xffffffff ||
          !isDifficulty(challenge.difficulty) || !["endurance", "deep-run", "portal-rush"].includes(challenge.kind) ||
          (challenge.kind === "portal-rush" && (!Number.isInteger(challenge.targetStage) || challenge.targetStage < 2))) return;
      beginRun(challenge.seed, "WEEKLY", challenge);
      focusCanvas();
    });
    beginRun(randomSeed(), "RUN");
    focusCanvas();

    window.__ommGetState = () => state;
    window.__ommMove = (dx, dy) => attemptMove(dx, dy);
    window.__ommCommand = (command, value) => runCommand(command, value);
  }

  return {
    GRID_SIZE,
    DEFAULT_TUNING,
    BASE_DIFFICULTY_CONFIG,
    createRng,
    posKey,
    getNeighbors,
    reachableTilesFrom,
    shortestPathDist,
    shortestPathDistToAny,
    countEscapeOptionsAt,
    hasPlayerEscape,
    buildWalls,
    getEffectiveConfig,
    planEnemyMovesForState,
    resolveEnemyDestinations,
    chooseRevivalTile,
    initializeState,
    createHeadlessRun,
    boot,
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = OMMCore;
if (typeof window !== "undefined" && typeof document !== "undefined") OMMCore.boot();
