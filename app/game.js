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
  // Shared offline proof bounds; exceeding them never interrupts gameplay.
  const WEEKLY_REPLAY_LIMITS = Object.freeze({ commands: 512, elapsedMs: 6 * 60 * 60 * 1000 });
  const weeklyCaptures = new WeakMap();
  // Binary fractional milliseconds: exact arithmetic in the bounded replay domain.
  const REPLAY_TICKS_PER_MS = 1024;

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
  const { attemptMove: moveRaw, activateWallIgnore, activateFreezeTurn, activatePhaseStep, beginTimeFreeze, endTimeFreeze } = movementModule.createMovement({
    getState: () => state, performanceNow, setStatus, updateHud, playMoveSound, handleDeath, advanceStage, queueTurn, emitEffect, cooldownClock,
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
    if (weekly && hasDOM) weeklyCaptures.set(state, { startTick: Math.floor(performanceNow() * REPLAY_TICKS_PER_MS), commands: [], pending: null, executing: false, issue: null });
    hideOverlay();
    updateHud();
    startAnimationLoop();
    render();
    return state;
  }

  // Capture accepted external commands at their actual invocation, not internal
  // movement hooks. Terminal callbacks can occur synchronously inside a move.
  function captureCommand(action, execute) {
    const gameState = state;
    const capture = gameState && weeklyCaptures.get(gameState);
    if (!capture || gameState.weekly.recorded || gameState.gameOver) return execute();
    if (capture.executing) {
      capture.issue = "REENTRANT_COMMAND";
      return execute();
    }
    const invoked = replayTick(capture, performanceNow());
    capture.sample = { invoked };
    capture.executing = true;
    let accepted;
    try {
      accepted = execute();
      if (accepted === true && !capture.issue) {
        const {ready, start, invoked} = capture.sample;
        const at = ready ?? invoked, end = start ?? at;
        const previous = capture.commands.at(-1);
        const usesCooldown = action.type === "move" ? Boolean(action.dx && action.dy) : action.name !== "time-end";
        if (!Number.isSafeInteger(invoked) || !Number.isSafeInteger(at) || !Number.isSafeInteger(end) ||
            invoked < 0 || at < invoked || end < at || (previous && invoked < (previous.cooldownAt ?? previous.at)) ||
            (usesCooldown ? ready === undefined || start === undefined : ready !== undefined || start !== undefined)) capture.issue = "CLOCK_INVALID";
        else if (end > WEEKLY_REPLAY_LIMITS.elapsedMs * REPLAY_TICKS_PER_MS) capture.issue = "ELAPSED_LIMIT";
        else if (capture.commands.length >= WEEKLY_REPLAY_LIMITS.commands) capture.issue = "COMMAND_LIMIT";
        else capture.commands.push({ at, ...action, ...(usesCooldown ? {cooldownAt: end} : {}) });
      }
      return accepted;
    } catch (error) {
      capture.issue = "CAPTURE_ERROR";
      throw error;
    } finally {
      capture.executing = false;
      capture.sample = null;
      if (capture.pending) {
        const proof = capture.pending;
        capture.pending = null;
        if (accepted !== true) capture.issue ||= "TERMINAL_COMMAND_UNCONFIRMED";
        emitWeeklyResult(proof, capture);
      }
    }
  }

  function attemptMove(dx, dy) {
    return captureCommand({ type: "move", dx, dy }, () => moveRaw(dx, dy));
  }

  function emitWeeklyResult(proof, capture) {
    const issue = capture?.issue || (!capture?.commands.length ? "CAPTURE_UNAVAILABLE" : null);
    const replay = issue ? null : { replayVersion: 2, ...proof, commands: capture.commands.slice() };
    // Legacy transport still selects only the original HUD fields. No replay
    // submission or acceptance is enabled by this local evidence event.
    document.dispatchEvent(new CustomEvent("omm:weekly-result", {
      detail: JSON.stringify({ ...proof, replay, replayStatus: issue || "captured" })
    }));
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
    const capture = weeklyCaptures.get(gameState);
    if (capture?.executing) capture.pending = proof;
    else emitWeeklyResult(proof, capture);
  }

  function advanceStage(gameState) {
    const entry = gameState.portal;
    const heldLife = gameState.hasExtraLife;
    progression.advanceStage(gameState, gameState.tuning);
    if (headlessRuntime?.rewards && gameState.ascension) gameState.ascension.run = headlessRuntime.rewards.syncStage(gameState.ascension.run, gameState.stage);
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

      const beforeEnemies = headlessRuntime?.rewards && gameState.ascension ? gameState.enemies : null;
      gameState.enemies = plan.resolvedMoves;
      playEnemySound();
      const killer = gameState.enemies.find((enemy) => enemy.stunned === 0 && samePosition(enemy, gameState.player));
      if (killer) {
        const result = handleDeath(gameState, "Intercepted.", killer);
        if (result === "DEAD") return false;
      }

      if (headlessRuntime?.rewards && gameState.ascension) {
        const trap = headlessRuntime.rewards.resolveSnare(gameState.ascension.run, gameState.stage, beforeEnemies, gameState.enemies, gameState.player);
        gameState.ascension.run = trap.run;
        gameState.enemies = trap.enemies;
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

  let seedDialog;
  function openSeedDialog() {
    if (!hasDOM) return false;
    if (!seedDialog) {
      const dialog = document.createElement("dialog");
      dialog.className = "seed-dialog";
      dialog.setAttribute("aria-labelledby", "seed-dialog-title");
      dialog.innerHTML = `<form>
        <h2 id="seed-dialog-title">Enter Seed</h2>
        <label>Seed (whole number)<input name="seed" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" required /></label>
        <p role="status" class="seed-error"></p>
        <div class="seed-actions"><button type="button" class="seed-cancel">Cancel</button><button type="submit">Play Seed</button></div>
      </form>`;
      const form = dialog.querySelector("form");
      const input = form.elements.namedItem("seed");
      const error = dialog.querySelector(".seed-error");
      let priorState;
      form.addEventListener("submit", event => {
        event.preventDefault();
        const seed = Number(input.value);
        if (!input.value.trim() || !Number.isInteger(seed)) {
          error.textContent = "Enter a valid whole number.";
          input.focus();
          return;
        }
        if (state !== priorState) {
          error.textContent = "The run changed. Close and reopen Seed.";
          return;
        }
        beginRun(seed, "MANUAL");
        dialog.close();
      });
      dialog.querySelector(".seed-cancel").addEventListener("click", () => dialog.close());
      for (const name of ["keydown", "keyup"]) dialog.addEventListener(name, event => event.stopPropagation());
      dialog.addEventListener("close", () => { input.value = ""; error.textContent = ""; focusCanvas(); });
      document.body.append(dialog);
      seedDialog = { dialog, input, error, capture: () => { priorState = state; } };
    }
    if (seedDialog.dialog.open) return true;
    seedDialog.capture();
    seedDialog.input.value = "";
    seedDialog.error.textContent = "";
    seedDialog.dialog.showModal();
    seedDialog.input.focus();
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
      case "manual": return openSeedDialog();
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
      case "wall": return captureCommand({ type: "ability", name: command }, activateWallIgnore);
      case "freeze": return captureCommand({ type: "ability", name: command }, activateFreezeTurn);
      case "phase": return captureCommand({ type: "ability", name: command }, activatePhaseStep);
      case "time-start": return captureCommand({ type: "ability", name: command }, beginTimeFreeze);
      case "time-end": return captureCommand({ type: "ability", name: command }, endTimeFreeze);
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

  function replayTick(capture, now) {
    const absolute = Math.floor(now * REPLAY_TICKS_PER_MS);
    return Number.isSafeInteger(absolute) && Number.isSafeInteger(capture.startTick) ? absolute - capture.startTick : NaN;
  }

  // The exact original clock sample remains authoritative for live gameplay.
  // Only the replay clock supplies the recorded second sample to headless execution.
  function cooldownClock(kind) {
    if (headlessRuntime && kind === "start" && headlessRuntime.cooldownAt !== undefined) {
      headlessRuntime.now = headlessRuntime.cooldownAt;
      headlessRuntime.cooldownAt = undefined;
    }
    const now = performanceNow();
    const capture = state && weeklyCaptures.get(state);
    if (capture?.executing && capture.sample) {
      if (capture.sample[kind] !== undefined) capture.issue = "CLOCK_INVALID";
      capture.sample[kind] = replayTick(capture, now);
    }
    return now;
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

  // Node-only Ascension candidate. The trusted adapter owns initial inventory
  // and persists only actions derived from this runtime. No browser entry point.
  function activateAscension(gameState, action) {
    const a = gameState.ascension;
    if (!a || gameState.seedMode !== "ASCENSION" || gameState.weekly) return false;
    const result = headlessRuntime.rewards.planActivation(gameState, a.run, action.slot, action.target);
    if (!result.ok) return false;
    const spent = result.run.slots[action.slot].remaining < a.run.slots[action.slot].remaining;
    // Provisional catalog-only cooldown, independent of existing Focus.
    // Free Anchor marking does not debit or start cooldown.
    if (spent && (performanceNow() < a.readyAt || a.lastSpentTurn === gameState.turns)) return false;
    a.run = result.run;
    if (spent) {
      a.readyAt = performanceNow() + config.GLOBAL_COOLDOWN_MS;
      a.lastSpentTurn = gameState.turns;
    }
    const oldPlayer = gameState.player;
    Object.assign(gameState, result.patch);
    if (!samePosition(oldPlayer, gameState.player)) {
      gameState.playerTrail.unshift(posKey(gameState.player));
      gameState.playerTrail = gameState.playerTrail.slice(0, 2);
    }
    if (result.turn === "portal") advanceStage(gameState);
    else if (result.turn === "enemy") queueTurn(gameState);
    return true;
  }

  // Node-only runtime. Sequential isolated runs; canonical movement, AI, rewards and progression.
  function createHeadlessRun({ seed, difficulty: selectedDifficulty = "standard", settings = DEFAULT_TUNING, inputMs = 1000, enemyPolicy = "baseline", traceEnemyTurns = false, clockScale = 1, ascension = null } = {}) {
    if (hasDOM) throw new Error("Headless runtime is not available in browser play");
    if (headlessRuntime?.busy) throw new Error("A headless command is still resolving");
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff || !isDifficulty(selectedDifficulty)) {
      throw new Error("Invalid seed or difficulty");
    }
    if (!Number.isInteger(inputMs) || inputMs < 0 || inputMs > 60000) throw new Error("Invalid input pace");
    if (!["baseline", "tactical-v2", "tactical-v3", "tactical-v4"].includes(enemyPolicy)) throw new Error("Invalid enemy policy");
    if (typeof traceEnemyTurns !== "boolean") throw new Error("Invalid enemy trace flag");
    if (![1, REPLAY_TICKS_PER_MS].includes(clockScale)) throw new Error("Invalid headless clock scale");
    difficulty = selectedDifficulty;
    tuning = sanitizeTuning({ ...DEFAULT_TUNING, ...settings });
    const runtime = { now: 0, pending: null, busy: false, enemyPolicy };
    if (ascension !== null) {
      if (typeof ascension !== "object" || !Number.isSafeInteger(ascension.runId) || ascension.runId < 1 || isCustomTuning(tuning)) throw new Error("Invalid Ascension configuration");
      runtime.rewards = typeof module !== "undefined" && module.exports ? require("./rewards.js") : OMMRewards;
      const planned = runtime.rewards.createRun({mode:"ASCENSION",runId:ascension.runId,loadout:ascension.loadout,inventory:ascension.inventory});
      if (!planned.ok) throw new Error("Invalid Ascension loadout: " + planned.reason);
      runtime.ascension = planned.run;
      runtime.enemyPolicy = selectedDifficulty === "hard" ? "tactical-v2" : selectedDifficulty === "hardcore" ? "tactical-v4" : "baseline";
    }
    headlessRuntime = runtime;
    const gameState = initializeState(seed, ascension === null ? "LAB" : "ASCENSION");
    if (runtime.ascension) {
      gameState.runId = runtime.ascension.runId;
      gameState.ascension = {run:runtime.rewards.syncStage(runtime.ascension,gameState.stage),readyAt:0,lastSpentTurn:null};
    }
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
          if (typeof action.ms !== "number" || !Number.isSafeInteger(action.ms * clockScale) || action.ms < 1 / clockScale || action.ms > 60000) throw new Error("Invalid wait");
          runtime.now += action.ms;
          accepted = true;
        } else {
          runtime.now += inputMs;
          if (clockScale !== 1 && action.cooldownAt !== undefined) {
            if (typeof action.cooldownAt !== "number" || !Number.isSafeInteger(action.cooldownAt * clockScale) || action.cooldownAt < runtime.now) throw new Error("Invalid cooldown clock sample");
            runtime.cooldownAt = action.cooldownAt;
          }
          if (action.type === "reward") accepted = activateAscension(gameState, action);
          else if (action.type === "move") accepted = attemptMove(action.dx, action.dy);
          else if (action.type === "ability" && ["wall", "freeze", "phase", "time-start", "time-end"].includes(action.name)) {
            accepted = runCommand(action.name);
          } else throw new Error("Unsupported laboratory action");
        }
        if (runtime.pending) await runtime.pending;
        if (runtime.cooldownAt !== undefined && accepted) throw new Error("Unused cooldown clock sample");
        if (gameState.inputLocked && !gameState.gameOver) throw new Error("Turn failed to unlock");
        runtime.busy = false;
        return { accepted, state: snapshot(), ...(traceEnemyTurns ? {enemyTurn:runtime.enemyTurn} : {}) };
      } finally {
        runtime.cooldownAt = undefined;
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
    WEEKLY_REPLAY_LIMITS,
    REPLAY_TICKS_PER_MS,
    boot,
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = OMMCore;
if (typeof window !== "undefined" && typeof document !== "undefined") OMMCore.boot();
