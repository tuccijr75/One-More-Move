"use strict";

/* Browser presentation, keyboard input, settings, canvas rendering and audio. */
const OMMPresentation = (() => {
  const grid = typeof module !== "undefined" && module.exports ? require("./grid.js") : OMMGrid;
  const config = typeof module !== "undefined" && module.exports ? require("./config.js") : OMMConfig;
  const { manhattan } = grid;
  const { SETTINGS_VERSION, DEFAULT_TUNING, isCustomTuning, difficultyLabel, getEffectiveConfig } = config;
  const CELL_SIZE = 60;
  const EFFECT_MS = Object.freeze({ phase: 420, wall: 380, diagonal: 240, freeze: 450, lifeEarned: 800, lifeUsed: 650, portal: 450 });
  const BLUE = "#76baff", CYAN = "#8cecff", GOLD = "#ffd36c", WHITE = "#ffffff";
  const MAX_EFFECTS = 24;
  // Each voice: waveform, start/end Hz, start offset, duration, peak gain.
  // Fixed, original synthesized motifs; no audio assets, RNG or gameplay timers.
  const CUES = Object.freeze({
    move:       { priority: 0, voices: [["triangle", 480, 480, 0, .12, .06]] },
    enemy:      { priority: 0, voices: [["sine", 260, 200, 0, .14, .08]] },
    death:      { priority: 6, voices: [["sawtooth", 180, 100, 0, .22, .1]] },
    phase:      { priority: 3, voices: [["sine", 340, 720, 0, .22, .045], ["triangle", 720, 420, .08, .22, .022]] },
    wall:       { priority: 3, voices: [["sine", 230, 155, 0, .25, .055], ["sine", 460, 310, .025, .17, .017]] },
    diagonal:   { priority: 3, voices: [["triangle", 420, 760, 0, .15, .034]] },
    freeze:     { priority: 2, voices: [["sine", 880, 880, 0, .22, .032], ["sine", 1320, 1320, .045, .205, .012]] },
    "time-start": { priority: 2, voices: [["sine", 660, 260, 0, .3, .045]] },
    "time-end":   { priority: 2, voices: [["sine", 260, 540, 0, .2, .036]] },
    lifeEarned: { priority: 5, voices: [["sine", 523.25, 523.25, 0, .28, .052], ["sine", 659.25, 659.25, .12, .32, .045], ["triangle", 783.99, 783.99, .24, .36, .032]] },
    lifeUsed:   { priority: 5, voices: [["triangle", 980, 300, 0, .10, .033], ["sine", 330, 440, .10, .25, .047], ["sine", 660, 660, .24, .26, .035]] },
    portal:     { priority: 4, voices: [["sine", 640, 220, 0, .35, .046], ["triangle", 960, 480, 0, .22, .015]] },
  });

  // Raise the common output level after owner-confirmed low audibility.
  // Only one motif is connected at a time. The conservative sum of all
  // voice peaks in the loudest motif is .87075 at this master gain.
  const MASTER_GAIN = 3;
  const SPECIAL_GAIN = 2.25;
  const SPECIAL_PEAK_CAP = .12;

  function createPresentation({ hasDOM, getState, getDifficulty, getTuning, getMuted, saveTuning, performanceNow, runCommand, attemptMove }) {
    let ui = null;
    let audioContext = null;
    let activeCue = null;
    let resumePending = false;
    let pendingCue = null;
    let animationRunning = false;
    let effectRunId = null;
    let visualEffects = [];
    const motionPreference = hasDOM ? window.matchMedia?.("(prefers-reduced-motion: reduce)") : null;

    function emitEffect(gameState, kind, points, enemyIds = []) {
      if (!hasDOM || getState() !== gameState || !Object.hasOwn(CUES, kind)) return;
      syncEffectRun(gameState);
      playCue(kind);
      if (!Object.hasOwn(EFFECT_MS, kind)) return;
      const now = performanceNow();
      visualEffects = visualEffects.filter(effect => now - effect.started < EFFECT_MS[effect.kind]);
      visualEffects.push({ kind, started: now, stage: gameState.stage,
        points: points.map(({ x, y }) => ({ x, y })), enemyIds: [...enemyIds] });
      if (visualEffects.length > MAX_EFFECTS) visualEffects.shift();
    }

    function syncEffectRun(gameState) {
      if (effectRunId !== gameState.runId) {
        effectRunId = gameState.runId;
        visualEffects = [];
        pendingCue = null;
        stopCue();
        if (!gameState.effects.statusUntil) ui?.status?.classList.add("hidden");
        if (!gameState.effects.stageBannerUntil) ui?.stageBanner?.classList.add("hidden");
      }
    }

    function cacheUI() {
      ui = {
        canvas: document.getElementById("game"),
        ctx: document.getElementById("game")?.getContext("2d") || null,
        turns: document.getElementById("turns"),
        best: document.getElementById("best"),
        stage: document.getElementById("stage"),
        difficulty: document.getElementById("difficulty"),
        seed: document.getElementById("seed"),
        mode: document.getElementById("mode"),
        focus: document.getElementById("focus"),
        hud: document.getElementById("hud"),
        overlay: document.getElementById("overlay"),
        finalTurns: document.getElementById("final-turns"),
        deathCause: document.getElementById("death-cause"),
        finalSeed: document.getElementById("final-seed"),
        finalMode: document.getElementById("final-mode"),
        stageBanner: document.getElementById("stage-banner"),
        status: document.getElementById("status"),
        settings: document.getElementById("settings"),
        settingsBack: document.getElementById("settings-back"),
        settingsSave: document.getElementById("settings-save"),
        settingsReset: document.getElementById("settings-reset"),
        settingsProfile: document.getElementById("settings-profile"),
        controls: {
          walls: document.getElementById("set-wallCount"),
          wallsNum: document.getElementById("set-wallCountNum"),
          enemies: document.getElementById("set-initialEnemies"),
          enemiesNum: document.getElementById("set-initialEnemiesNum"),
          spawn: document.getElementById("set-initialSpawn"),
          spawnNum: document.getElementById("set-initialSpawnNum"),
          ramp: document.getElementById("set-rampSpeed"),
          rampNum: document.getElementById("set-rampSpeedNum"),
          escape: document.getElementById("set-escapePenalty"),
          escapeNum: document.getElementById("set-escapePenaltyNum"),
          gap: document.getElementById("set-gapFill"),
          gapNum: document.getElementById("set-gapFillNum"),
        },
      };
    }

    function bindRangePair(range, number) {
      if (!range || !number) return;
      range.addEventListener("input", () => { number.value = range.value; });
      number.addEventListener("input", () => { range.value = number.value; });
    }

    function bindUI() {
      const controls = ui.controls;
      bindRangePair(controls.walls, controls.wallsNum);
      bindRangePair(controls.enemies, controls.enemiesNum);
      bindRangePair(controls.spawn, controls.spawnNum);
      bindRangePair(controls.ramp, controls.rampNum);
      bindRangePair(controls.escape, controls.escapeNum);
      bindRangePair(controls.gap, controls.gapNum);
      ui.settingsBack?.addEventListener("click", closeSettings);
      ui.settingsSave?.addEventListener("click", persistSettingsFromUI);
      ui.settingsReset?.addEventListener("click", resetSettings);
      ui.canvas?.addEventListener("click", () => ui.canvas.focus());
      window.addEventListener("pointerdown", ensureAudio, true);
      window.addEventListener("pointerup", ensureAudio, true);
      window.addEventListener("keydown", handleKeyDown);
      window.addEventListener("keyup", handleKeyUp);
    }

    function handleKeyDown(event) {
      ensureAudio(event);
      const key = event.key.toLowerCase();
      const blocked = ["arrowup", "arrowdown", "arrowleft", "arrowright", "w", "a", "s", "d", " ", "escape"];
      if (blocked.includes(key)) event.preventDefault();

      if (key === "escape" && ui.settings && !ui.settings.classList.contains("hidden")) return closeSettings();
      if (key === "r") return runCommand("restart");
      if (key === "n") return runCommand("new");
      if (key === "y") return runCommand("daily");
      if (key === "m") return runCommand("manual");
      if (key === "x") return runCommand("settings");
      if (key === "1") return runCommand("difficulty", "standard");
      if (key === "2") return runCommand("difficulty", "hard");
      if (key === "3") return runCommand("difficulty", "hardcore");
      if (key === "v") return runCommand("wall");
      if (key === "b") return runCommand("freeze");
      if (key === "f") return runCommand("phase");
      if (event.key === " " && !event.repeat) return runCommand("time-start");

      if (key === "w" || key === "arrowup") return attemptMove(0, -1);
      if (key === "s" || key === "arrowdown") return attemptMove(0, 1);
      if (key === "a" || key === "arrowleft") return attemptMove(-1, 0);
      if (key === "d" || key === "arrowright") return attemptMove(1, 0);
      if (key === "q") return attemptMove(-1, -1);
      if (key === "e") return attemptMove(1, -1);
      if (key === "z") return attemptMove(-1, 1);
      if (key === "c") return attemptMove(1, 1);
      return false;
    }

    function handleKeyUp(event) {
      if (event.key === " ") runCommand("time-end");
    }

    function openSettings() {
      const state = getState();
      const difficulty = getDifficulty();
      const tuning = getTuning();
      if (!ui?.settings) return;
      if (state && !state.gameOver) {
        setStatus(state, "SETTINGS AVAILABLE AFTER RUN", 1200);
        return;
      }
      const controls = ui.controls;
      controls.walls.value = controls.wallsNum.value = tuning.walls;
      controls.enemies.value = controls.enemiesNum.value = tuning.initialEnemies;
      controls.spawn.value = controls.spawnNum.value = tuning.initialSpawn;
      controls.ramp.value = controls.rampNum.value = tuning.rampSpeed;
      controls.escape.value = controls.escapeNum.value = tuning.escapePenalty;
      controls.gap.value = controls.gapNum.value = tuning.gapFillBonus;
      if (ui.settingsProfile) ui.settingsProfile.textContent = difficultyLabel(difficulty, tuning);
      ui.settings.classList.remove("hidden");
      ui.settings.setAttribute("aria-hidden", "false");
    }

    function closeSettings() {
      if (!ui?.settings) return;
      ui.settings.classList.add("hidden");
      ui.settings.setAttribute("aria-hidden", "true");
    }

    function persistSettingsFromUI() {
      const controls = ui.controls;
      saveTuning({
        version: SETTINGS_VERSION,
        walls: controls.wallsNum.value,
        initialEnemies: controls.enemiesNum.value,
        initialSpawn: controls.spawnNum.value,
        rampSpeed: controls.rampNum.value,
        escapePenalty: controls.escapeNum.value,
        gapFillBonus: controls.gapNum.value,
      });
      closeSettings();
    }

    function resetSettings() {
      if (saveTuning({ ...DEFAULT_TUNING })) openSettings();
      else closeSettings();
    }

    function updateHud() {
      const state = getState();
      if (!ui || !state) return;
      ui.turns.textContent = String(state.turns);
      ui.best.textContent = isCustomTuning(state.tuning) ? "—" : String(state.best);
      ui.stage.textContent = String(state.stage);
      ui.difficulty.textContent = difficultyLabel(state.difficulty, state.tuning);
      ui.seed.textContent = `Seed ${state.seed}`;
      ui.mode.textContent = String(state.seedMode).toUpperCase();
      if (ui.focus) {
        ui.focus.innerHTML = [
          `<span>D ${state.tokens.diag}</span>`,
          `<span>W ${state.tokens.wall}</span>`,
          `<span>F ${state.phaseUsed ? 0 : 1}</span>`,
          `<span>B ${state.tokens.freeze}</span>`,
          `<span>TF ${state.holdSpace ? state.holdMovesLeft : state.tokens.timeFreeze ? 2 : 0}</span>`,
          `<span>L ${state.hasExtraLife ? 1 : 0}</span>`,
        ].join("");
      }
    }

    function setStatus(gameState, text, duration) {
      gameState.effects.statusText = text;
      gameState.effects.statusUntil = performanceNow() + duration;
      if (ui?.status) {
        ui.status.textContent = text;
        ui.status.classList.remove("hidden");
      }
    }

    function showStageBanner(stage) {
      if (!ui?.stageBanner) return;
      ui.stageBanner.textContent = `STAGE ${stage}`;
      ui.stageBanner.classList.remove("hidden");
    }

    function showOverlay(cause) {
      const state = getState();
      if (!ui || !state) return;
      ui.finalTurns.textContent = `Turns Survived: ${state.turns}`;
      ui.deathCause.textContent = cause;
      ui.finalSeed.textContent = `Seed: ${state.seed}`;
      ui.finalMode.textContent = `Mode: ${state.seedMode}${isCustomTuning(state.tuning) ? " · CUSTOM (UNRANKED)" : ""}`;
      ui.overlay.classList.remove("hidden");
    }

    function hideOverlay() {
      ui?.overlay?.classList.add("hidden");
    }

    function drawTile(x, y, color, padding = 4) {
      ui.ctx.fillStyle = color;
      ui.ctx.fillRect(x * CELL_SIZE + padding, y * CELL_SIZE + padding, CELL_SIZE - padding * 2, CELL_SIZE - padding * 2);
      ui.ctx.strokeStyle = "rgba(255,255,255,0.10)";
      ui.ctx.strokeRect(x * CELL_SIZE + padding + 0.5, y * CELL_SIZE + padding + 0.5, CELL_SIZE - padding * 2 - 1, CELL_SIZE - padding * 2 - 1);
    }

    function ring(point, radius, color, alpha, width = 2) {
      const ctx = ui.ctx;
      ctx.strokeStyle = color;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.arc((point.x + 0.5) * CELL_SIZE, (point.y + 0.5) * CELL_SIZE, radius, 0, Math.PI * 2);
      ctx.stroke();
    }

    function trail(from, to, color, alpha, width) {
      const ctx = ui.ctx;
      ctx.strokeStyle = color;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = width;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo((from.x + 0.5) * CELL_SIZE, (from.y + 0.5) * CELL_SIZE);
      ctx.lineTo((to.x + 0.5) * CELL_SIZE, (to.y + 0.5) * CELL_SIZE);
      ctx.stroke();
    }

    function outline(point, color, alpha, width = 2) {
      const ctx = ui.ctx;
      ctx.strokeStyle = color;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = width;
      ctx.strokeRect(point.x * CELL_SIZE + 2, point.y * CELL_SIZE + 2, CELL_SIZE - 4, CELL_SIZE - 4);
    }

    // A single smooth dip and recovery, with a nonzero visibility floor.
    function phaseOpacity(effect, now, reduced) {
      const t = Math.max(0, Math.min(1, (now - effect.started) / EFFECT_MS[effect.kind]));
      return reduced ? 0.72 : 1 - 0.52 * Math.sin(Math.PI * t);
    }

    function renderEffects(state, now, reduced, underlay) {
      const ctx = ui.ctx;
      for (const effect of visualEffects) {
        const progress = Math.max(0, (now - effect.started) / EFFECT_MS[effect.kind]);
        const t = reduced ? 0.4 : progress;
        const fade = reduced ? 0.82 : 1 - progress * progress;
        const pathEffect = effect.kind === "phase" || effect.kind === "diagonal";
        if (underlay !== pathEffect) continue;
        const [from, to] = effect.points;
        ctx.save();
        switch (effect.kind) {
          case "phase": {
            const end = effect.points[2];
            ctx.shadowColor = BLUE;
            ctx.shadowBlur = reduced ? 0 : 7;
            trail(from, end, BLUE, 0.23 * fade, 13);
            trail(from, end, BLUE, 0.85 * fade, 4);
            for (const [index, point] of effect.points.slice(0, -1).entries()) {
              ctx.fillStyle = BLUE;
              ctx.globalAlpha = (0.28 + index * 0.10) * fade;
              ctx.fillRect(point.x * CELL_SIZE + 8, point.y * CELL_SIZE + 8, CELL_SIZE - 16, CELL_SIZE - 16);
              outline(point, BLUE, 0.58 * fade);
            }
            // A small traveling highlight, never a second apparent player tile.
            if (!reduced) {
              const position = { x: from.x + (end.x - from.x) * t, y: from.y + (end.y - from.y) * t };
              ring(position, 8, BLUE, 0.8 * fade, 2);
            }
            break;
          }
          case "wall":
            // Keep the ripple inside the wall tile, leaving nearby routes unobscured.
            ctx.shadowColor = BLUE;
            ctx.shadowBlur = reduced ? 0 : 5;
            outline(from, BLUE, 0.88 * fade, 2);
            ring(from, 10 + 16 * t, BLUE, fade, 3);
            ring(from, 5 + 13 * t, BLUE, 0.62 * fade, 2);
            break;
          case "diagonal":
            ctx.shadowColor = BLUE;
            ctx.shadowBlur = reduced ? 0 : 6;
            trail(from, to, BLUE, 0.27 * fade, 10);
            trail(from, to, BLUE, 0.95 * fade, 3);
            break;
          case "freeze":
            if (effect.stage === state.stage) {
              for (const enemy of state.enemies) {
                if (!effect.enemyIds.includes(enemy.id)) continue;
                ctx.shadowColor = CYAN;
                ctx.shadowBlur = reduced ? 0 : 6;
                outline(enemy, CYAN, 0.92 * fade, 3);
                ctx.shadowBlur = 0;
                ctx.globalAlpha = 0.18 * fade;
                ctx.strokeStyle = CYAN;
                ctx.lineWidth = 1;
                ctx.strokeRect(enemy.x * CELL_SIZE + 8, enemy.y * CELL_SIZE + 8, CELL_SIZE - 16, CELL_SIZE - 16);
              }
            }
            break;
          case "lifeEarned":
            ctx.shadowColor = GOLD;
            ctx.shadowBlur = reduced ? 0 : 8;
            ring(from, 30 + 34 * t, GOLD, fade, 3.5);
            ring(from, 27 + 18 * t, GOLD, 0.7 * fade, 2.5);
            outline(from, GOLD, 0.8 * fade, 2);
            break;
          case "lifeUsed":
            // Fracture at the lethal position; restoration at the actual safe destination.
            if (reduced || t < 0.6) {
              ctx.strokeStyle = GOLD;
              ctx.globalAlpha = reduced ? 0.75 : 1 - t / 0.6;
              ctx.lineWidth = 3;
              ctx.shadowColor = GOLD;
              ctx.shadowBlur = reduced ? 0 : 6;
              for (let i = 0; i < 6; i++) {
                const start = i * Math.PI / 3 + t * 0.2;
                ctx.beginPath();
                ctx.arc((from.x + 0.5) * CELL_SIZE, (from.y + 0.5) * CELL_SIZE, 27 + 12 * t, start, start + 0.65);
                ctx.stroke();
              }
            }
            if (reduced || t >= 0.25) {
              ctx.shadowColor = GOLD;
              ctx.shadowBlur = reduced ? 0 : 8;
              ring(to, 28 + 24 * t, GOLD, fade, 3.5);
              outline(to, GOLD, 0.8 * fade, 2);
            }
            break;
          case "portal":
            ctx.shadowColor = WHITE;
            ctx.shadowBlur = reduced ? 0 : 6;
            ring(from, 46 - 32 * t, WHITE, 0.95 * fade, 3);
            ring(from, 34 - 22 * t, WHITE, 0.55 * fade, 2);
            break;
        }
        ctx.restore();
      }
      if (!underlay && state.holdSpace && !state.gameOver) {
        ctx.save();
        ctx.strokeStyle = CYAN;
        ctx.globalAlpha = 0.27;
        ctx.lineWidth = 3;
        ctx.strokeRect(2, 2, ui.canvas.width - 4, ui.canvas.height - 4);
        ctx.shadowColor = CYAN;
        ctx.shadowBlur = reduced ? 0 : 9;
        outline(state.player, CYAN, reduced ? 0.9 : 0.78 + 0.18 * Math.sin(now * 0.009), 3.5);
        ctx.restore();
      }
    }

    function render() {
      const state = getState();
      if (!ui?.ctx || !state) return;
      syncEffectRun(state);
      const now = performanceNow();
      const reduced = motionPreference?.matches === true;
      const timeFrozen = state.holdSpace && !state.gameOver;
      visualEffects = visualEffects.filter(effect => now - effect.started < EFFECT_MS[effect.kind]);
      const stageEffects = visualEffects.filter(effect => effect.stage === state.stage);
      const wallPhases = new Map();
      const enemyPhases = new Map();
      for (const effect of stageEffects) {
        if (effect.kind === "wall") {
          const { x, y } = effect.points[0];
          wallPhases.set(`${x},${y}`, phaseOpacity(effect, now, reduced));
        } else if (effect.kind === "phase") {
          for (const id of effect.enemyIds) enemyPhases.set(id, phaseOpacity(effect, now, reduced));
        }
      }
      const ctx = ui.ctx;
      ctx.clearRect(0, 0, ui.canvas.width, ui.canvas.height);
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, ui.canvas.width, ui.canvas.height);

      for (const key of state.walls) {
        const [x, y] = key.split(",").map(Number);
        const opacity = wallPhases.get(key);
        if (opacity !== undefined) ctx.save();
        if (opacity !== undefined) ctx.globalAlpha = opacity;
        drawTile(x, y, "#5a5a5a");
        if (opacity !== undefined) {
          ctx.globalAlpha = 1;
          outline({ x, y }, BLUE, 0.8, 2);
          ctx.restore();
        }
      }

      if (state.portal) {
        ctx.save();
        ctx.shadowColor = "rgba(255,255,255,0.9)";
        ctx.shadowBlur = 16;
        drawTile(state.portal.x, state.portal.y, "#050505");
        ctx.strokeStyle = "rgba(255,255,255,0.9)";
        ctx.strokeRect(state.portal.x * CELL_SIZE + 6, state.portal.y * CELL_SIZE + 6, CELL_SIZE - 12, CELL_SIZE - 12);
        ctx.restore();
      }

      if (state.effects.intentTiles) {
        ctx.fillStyle = "rgba(255,90,90,0.25)";
        for (const key of state.effects.intentTiles) {
          const [x, y] = key.split(",").map(Number);
          ctx.fillRect(x * CELL_SIZE + 4, y * CELL_SIZE + 4, CELL_SIZE - 8, CELL_SIZE - 8);
        }
      }

      // Movement trails are beneath live entities, never over their tactical markers.
      renderEffects(state, now, reduced, true);

      state.enemies.forEach((enemy) => {
        ctx.save();
        const pulse = reduced ? 0.5 : (Math.sin(now * 0.008 + enemy.phase) + 1) / 2;
        const phaseAlpha = enemyPhases.get(enemy.id);
        ctx.globalAlpha = phaseAlpha ?? (enemy.stunned > 0 ? 0.55 : 1);
        ctx.shadowColor = timeFrozen ? "rgba(165,92,92,0.6)" : "rgba(255,80,80,0.75)";
        ctx.shadowBlur = 4 + pulse * 12;
        drawTile(enemy.x, enemy.y, enemy.stunned > 0 ? "#6aaeff" : timeFrozen ? "#a45a5a" : "#c43636");
        if (phaseAlpha !== undefined) {
          ctx.shadowColor = BLUE;
          ctx.shadowBlur = reduced ? 0 : 5;
          outline(enemy, BLUE, 0.92, 3);
        }
        ctx.restore();
      });

      ctx.save();
      ctx.shadowColor = "rgba(74,168,255,0.85)";
      ctx.shadowBlur = 12;
      // Leave a visible wall rim around the player while the traversed tile phases.
      const phasedWallOccupied = wallPhases.has(`${state.player.x},${state.player.y}`);
      drawTile(state.player.x, state.player.y, "#3a7bd5", phasedWallOccupied ? 11 : 4);
      ctx.restore();

      renderEffects(state, now, reduced, false);

      if (state.effects.freezeUntil > performanceNow() && state.effects.killer) {
        ctx.fillStyle = "rgba(255,107,107,0.75)";
        ctx.fillRect(state.effects.killer.x * CELL_SIZE + 2, state.effects.killer.y * CELL_SIZE + 2, CELL_SIZE - 4, CELL_SIZE - 4);
      }

      if (state.effects.stageBannerUntil && performanceNow() > state.effects.stageBannerUntil) {
        ui.stageBanner?.classList.add("hidden");
        state.effects.stageBannerUntil = 0;
      }
      if (state.effects.statusUntil && performanceNow() > state.effects.statusUntil) {
        ui.status?.classList.add("hidden");
        state.effects.statusUntil = 0;
      }

      const danger = state.enemies.some((enemy) => manhattan(enemy, state.player) <= 2);
      const cfg = getEffectiveConfig(state.difficulty, state.stage, state.tuning);
      ui.hud?.classList.toggle("danger", cfg.dangerFeedback && danger);
    }

    function startAnimationLoop() {
      if (animationRunning || !hasDOM) return;
      animationRunning = true;
      const frame = () => {
        render();
        window.requestAnimationFrame(frame);
      };
      window.requestAnimationFrame(frame);
    }

    function stopCue() {
      if (!activeCue) return;
      const cue = activeCue;
      activeCue = null;
      for (const { oscillator, volume } of cue.nodes) {
        try { oscillator.stop(); } catch {}
        try { oscillator.disconnect(); volume.disconnect(); } catch {}
      }
    }

    function ensureAudio(event) {
      if (!hasDOM || getMuted()) return null;
      try {
        if (!audioContext) {
          const Audio = window.AudioContext || window.webkitAudioContext;
          if (!Audio) return null;
          audioContext = new Audio();
        }
        const locked = audioContext.state === "suspended" || audioContext.state === "interrupted";
        // Touch pointerdown may precede browser activation. Retry at a trusted release
        // or key gesture; the original pending resume handles the single queued cue.
        if (locked && resumePending && event?.isTrusted && (event.type === "pointerup" || event.type === "keydown")) {
          Promise.resolve(audioContext.resume()).catch(() => {});
        }
        if (locked && !resumePending) {
          resumePending = true;
          Promise.resolve(audioContext.resume()).then(() => {
            resumePending = false;
            const cue = pendingCue;
            pendingCue = null;
            // A locked browser may resume much later; never replay stale actions.
            if (cue && getState() === cue.state && !getMuted() &&
                performanceNow() - cue.requested <= 120 && audioContext.state === "running") {
              playCue(cue.kind);
            }
          }).catch(() => { resumePending = false; pendingCue = null; });
        }
        return audioContext;
      } catch {
        resumePending = false;
        pendingCue = null;
        return null;
      }
    }

    function playCue(kind) {
      if (!hasDOM || getMuted() || !Object.hasOwn(CUES, kind)) return;
      const ctx = ensureAudio();
      if (!ctx) return;
      const definition = CUES[kind];
      if (ctx.state !== "running") {
        const now = performanceNow();
        if (resumePending && (!pendingCue || pendingCue.state !== getState() ||
            now - pendingCue.requested > 120 || definition.priority >= CUES[pendingCue.kind].priority)) {
          pendingCue = { kind, state: getState(), requested: now };
        }
        return;
      }
      // A newly accepted audible cue supersedes anything queued during suspension.
      pendingCue = null;
      try {
        const now = ctx.currentTime;
        // A single motif at a time: revival takes precedence over portal/movement,
        // ordinary ticks never interrupt an ability, and no continuous freeze audio.
        if (activeCue && now < activeCue.until && activeCue.priority > definition.priority) return;
        // An immediate enemy response must not erase the player's tick.
        // Schedule it after the current move, with no timers or gameplay delay.
        // New moves, specials and death retain their existing preemption rules.
        const followMove = kind === "enemy" && activeCue?.kind === "move" && now < activeCue.until;
        let cue, base = now;
        if (followMove) {
          cue = activeCue;
          base = cue.until;
          cue.kind = "enemy";
        } else {
          stopCue();
          cue = { kind, priority: definition.priority, until: now, nodes: [] };
          activeCue = cue;
        }
        for (const [type, from, to, offset, duration, peak] of definition.voices) {
          const start = base + offset, end = start + duration;
          const oscillator = ctx.createOscillator();
          const volume = ctx.createGain();
          cue.nodes.push({ oscillator, volume });
          oscillator.type = type;
          oscillator.frequency.setValueAtTime(from, start);
          oscillator.frequency.exponentialRampToValueAtTime(to, end);
          volume.gain.setValueAtTime(0, start);
          const special = definition.priority > 0 && kind !== "death";
          const level = MASTER_GAIN * (special ? Math.min(SPECIAL_PEAK_CAP, peak * SPECIAL_GAIN) : peak);
          const attack = special ? .018 : .008;
          volume.gain.linearRampToValueAtTime(level, start + Math.min(attack, duration / 3));
          // Give ordinary ticks an audible body too; preserve the existing
          // special envelopes exactly. Both use a short smooth release.
          volume.gain.linearRampToValueAtTime(level * .55, start + duration * .65);
          volume.gain.exponentialRampToValueAtTime(.0001, end - .004);
          volume.gain.linearRampToValueAtTime(0, end);
          oscillator.connect(volume);
          volume.connect(ctx.destination);
          oscillator.onended = () => {
            try { oscillator.disconnect(); volume.disconnect(); } catch {}
            cue.nodes = cue.nodes.filter(node => node.oscillator !== oscillator);
            if (activeCue === cue && !cue.nodes.length) activeCue = null;
          };
          oscillator.start(start);
          oscillator.stop(end);
          cue.until = Math.max(cue.until, end);
        }
      } catch {
        // Presentation failures must never reject an otherwise legal game command.
        stopCue();
      }
    }

    function playMoveSound() { playCue("move"); }
    function playEnemySound() { playCue("enemy"); }
    function playDeathSound() { playCue("death"); }

    function focusCanvas() { ui.canvas?.focus(); }

    return Object.freeze({ cacheUI, bindUI, openSettings, updateHud, emitEffect, setStatus, showStageBanner, showOverlay, hideOverlay, render, startAnimationLoop, playMoveSound, playEnemySound, playDeathSound, focusCanvas });
  }

  return Object.freeze({ createPresentation });
})();

if (typeof module !== "undefined" && module.exports) module.exports = OMMPresentation;
