/**
 * main.js — PEBBLE & GRANITE game loop, state machine, keyboard/mouse controls,
 * AI skip execution, and deterministic `?shot=` physics-simulated scenes.
 */

import {
  SHEET,
  PHYSICS,
  createStone,
  stepPhysics,
  isAnyStoneMoving,
  powerToSpeed,
  speedToPower,
  predictTrajectory,
  solveAngleForTarget,
} from './physics.js';
import {
  TEAMS,
  createMatch,
  capturePreShotSnapshot,
  resolveShotRules,
  evaluateHouse,
  advanceTurnAfterShot,
  finalizeEnd,
  startNextEnd,
} from './rules.js';
import { chooseAiShot, shouldAiSweep } from './ai.js';
import {
  CurlingRenderer,
  VIEW,
  screenToWorldX,
  screenToWorldY,
} from './renderer.js';
import {
  createHudBindings,
  renderHud,
  showEndCard,
  showVictory,
} from './hud.js';
import { CurlingAudio } from './audio.js';

const stageEl = document.getElementById('stage');
const canvas = document.getElementById('game-canvas');
const pipCanvas = document.getElementById('pip-canvas');
const hud = createHudBindings(document);
const renderer = new CurlingRenderer(canvas, pipCanvas);
const audio = new CurlingAudio();

// Fit 1280x800 stage cleanly inside any desktop viewport
function fitStage() {
  const s = Math.min(window.innerWidth / VIEW.W, window.innerHeight / VIEW.H);
  stageEl.style.transform = `scale(${s})`;
}
window.addEventListener('resize', fitStage);
fitStage();

// Game state
let match = createMatch();
let stones = [];
let nextStoneId = 1;
let phase = 'title'; // 'title' | 'aim' | 'charging' | 'sliding' | 'ai_thinking' | 'end_summary' | 'match_over'
let broomTarget = { x: SHEET.TEE_X, y: 0 };
let handle = 1; // +1 = CW In-Turn (curls down/right), -1 = CCW Out-Turn (curls up/left)
let power = 0.36; // Draw weight default
let chargeDir = 1;
let activeStone = null;
let preShotSnapshot = null;
let sweepHeld = false;
let shiftHeld = false;
let sweepIntensity = 0;
let stamina = 1.0;
let aiPlan = null;
let aiThinkTimer = 0;
let aiLabel = '';
let physicsAcc = 0;
let lastFrameTime = performance.now();
let settleTimer = 0;
let toastTimer = 0;
let showCaliper = false;
let motionStreaks = [];
let frozenShotMode = false;
let hudDirtyTimer = 0;
let rapidTapBoost = 0;
let lastTapTime = 0;

function showToast(msg, duration = 2.1) {
  hud.toast.textContent = msg;
  hud.toast.hidden = false;
  toastTimer = duration;
}

function getAimPreview() {
  const speed = powerToSpeed(power);
  const angle = solveAngleForTarget(broomTarget.x, broomTarget.y, speed, handle);
  const previewStone = createStone({
    id: -1,
    team: match.currentTeam,
    x: SHEET.HACK_X,
    y: 0,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    omega: handle * PHYSICS.OMEGA_NOMINAL,
  });
  return predictTrajectory(previewStone, stones, 1600, 0);
}

function launchStone(angle, speed, stoneHandle) {
  preShotSnapshot = capturePreShotSnapshot(stones);
  renderer.dimExistingTrails();
  const stone = createStone({
    id: nextStoneId++,
    team: match.currentTeam,
    x: SHEET.HACK_X,
    y: 0,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    omega: stoneHandle * PHYSICS.OMEGA_NOMINAL,
  });
  stones.push(stone);
  activeStone = stone;
  sweepIntensity = 0;
  stamina = 1.0;
  rapidTapBoost = 0;
  settleTimer = 0;
  motionStreaks = [];
  phase = 'sliding';
  audio.playRelease();
}

function startNewMatch(opts = {}) {
  match = createMatch({
    totalEnds: Number(opts.totalEnds ?? document.getElementById('opt-ends').value),
    stonesPerTeam: Number(opts.stonesPerTeam ?? document.getElementById('opt-stones').value),
    mode: opts.mode ?? document.getElementById('opt-mode').value,
    difficulty: opts.difficulty ?? document.getElementById('opt-diff').value,
    initialHammer: TEAMS.RED,
  });
  stones = [];
  nextStoneId = 1;
  activeStone = null;
  preShotSnapshot = null;
  sweepHeld = false;
  sweepIntensity = 0;
  stamina = 1.0;
  showCaliper = false;
  motionStreaks = [];
  frozenShotMode = false;
  broomTarget = { x: SHEET.TEE_X, y: 0 };
  power = 0.36;
  renderer.clearTrails();
  hud.titleOverlay.hidden = true;
  hud.endCard.hidden = true;
  hud.victoryOverlay.hidden = true;
  hud.helpOverlay.hidden = true;
  enterTurn();
  updateHudNow();
}

function enterTurn() {
  activeStone = null;
  sweepHeld = false;
  sweepIntensity = 0;
  stamina = 1.0;
  aiLabel = '';
  if (match.mode === 'ai' && match.currentTeam === TEAMS.GOLD) {
    phase = 'ai_thinking';
    aiThinkTimer = 0.45;
    aiPlan = null;
  } else {
    phase = 'aim';
    if (broomTarget.x < SHEET.FAR_HOG_X + 0.6) broomTarget.x = SHEET.TEE_X;
  }
}

function finishShot() {
  const res = resolveShotRules(match, stones, activeStone ? activeStone.id : -1, preShotSnapshot);
  stones = res.stones;

  for (const ev of res.events) {
    showToast(ev.text, 2.5);
    audio.playRuleAlert(ev.type === 'fgz_violation' ? 'violation' : 'info');
    if (activeStone) {
      renderer.addWorldCallout(
        Math.min(SHEET.TEE_X - 1.5, Math.max(SHEET.FAR_HOG_X + 1.0, activeStone.x)),
        activeStone.y,
        ev.type === 'fgz_violation' ? 'FGZ RESTORED' : 'SHORT STONE',
        'alert',
        2.1,
      );
    }
  }

  const endDone = advanceTurnAfterShot(match);
  if (endDone) {
    const rec = finalizeEnd(match, stones);
    showCaliper = true;
    phase = 'end_summary';
    if (rec.points > 0) audio.playScoreChime(rec.points);
    showEndCard(hud, match, rec);
  } else {
    enterTurn();
  }
  updateHudNow();
}

function advanceFromEndSummary() {
  hud.endCard.hidden = true;
  showCaliper = false;
  if (match.matchOver) {
    phase = 'match_over';
    showVictory(hud, match);
  } else {
    startNextEnd(match);
    stones = [];
    activeStone = null;
    renderer.clearTrails();
    broomTarget = { x: SHEET.TEE_X, y: 0 };
    power = 0.36;
    enterTurn();
  }
  updateHudNow();
}

function updateHudNow() {
  renderHud(hud, {
    match,
    phase,
    houseEval: evaluateHouse(stones),
    handle,
    power,
    sweepIntensity,
    stamina,
    muted: audio.muted,
    aiLabel,
  });
}

// ---------- Controls ----------
function stageCoordsFromEvent(e) {
  const rect = stageEl.getBoundingClientRect();
  return {
    sx: ((e.clientX - rect.left) / rect.width) * VIEW.W,
    sy: ((e.clientY - rect.top) / rect.height) * VIEW.H,
  };
}

canvas.addEventListener('pointermove', (e) => {
  if (phase !== 'aim' && phase !== 'charging') return;
  const { sx, sy } = stageCoordsFromEvent(e);
  if (sx < VIEW.SHEET_LEFT || sx > VIEW.SHEET_RIGHT || sy < VIEW.SHEET_TOP || sy > VIEW.SHEET_BOTTOM) return;
  const wx = screenToWorldX(sx);
  const wy = screenToWorldY(sy);
  broomTarget = {
    x: Math.max(SHEET.FAR_HOG_X + 0.5, Math.min(SHEET.BACK_LINE_X - 0.15, wx)),
    y: Math.max(-SHEET.HALF_WIDTH + 0.25, Math.min(SHEET.HALF_WIDTH - 0.25, wy)),
  };
});

canvas.addEventListener('pointerdown', (e) => {
  audio.unlock();
  if (e.button === 2) {
    if (phase === 'charging') {
      phase = 'aim';
      updateHudNow();
    }
    return;
  }
  if (phase === 'aim') {
    if (match.mode === 'ai' && match.currentTeam === TEAMS.GOLD) return;
    const { sx, sy } = stageCoordsFromEvent(e);
    if (sx >= VIEW.SHEET_LEFT && sx <= VIEW.SHEET_RIGHT && sy >= VIEW.SHEET_TOP && sy <= VIEW.SHEET_BOTTOM) {
      broomTarget = {
        x: Math.max(SHEET.FAR_HOG_X + 0.5, Math.min(SHEET.BACK_LINE_X - 0.15, screenToWorldX(sx))),
        y: Math.max(-SHEET.HALF_WIDTH + 0.25, Math.min(SHEET.HALF_WIDTH - 0.25, screenToWorldY(sy))),
      };
    }
    phase = 'charging';
    power = 0.18;
    chargeDir = 1;
    updateHudNow();
  } else if (phase === 'sliding') {
    if (match.mode === 'ai' && match.currentTeam === TEAMS.GOLD) return;
    sweepHeld = true;
    const now = performance.now();
    if (now - lastTapTime < 280) rapidTapBoost = 0.24;
    lastTapTime = now;
  }
});

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

window.addEventListener('pointerup', () => {
  if (phase === 'charging') {
    const speed = powerToSpeed(power);
    const angle = solveAngleForTarget(broomTarget.x, broomTarget.y, speed, handle);
    launchStone(angle, speed, handle);
    updateHudNow();
  }
  sweepHeld = false;
});

hud.btnAction.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  audio.unlock();
  if (phase === 'aim') {
    phase = 'charging';
    power = 0.18;
    chargeDir = 1;
  } else if (phase === 'sliding') {
    sweepHeld = true;
  } else if (phase === 'end_summary') {
    advanceFromEndSummary();
  }
  updateHudNow();
});

hud.btnCcw.addEventListener('click', () => {
  audio.unlock();
  handle = -1;
  updateHudNow();
});
hud.btnCw.addEventListener('click', () => {
  audio.unlock();
  handle = 1;
  updateHudNow();
});
hud.btnStart.addEventListener('click', () => {
  audio.unlock();
  startNewMatch();
});
hud.btnNextEnd.addEventListener('click', () => {
  audio.unlock();
  advanceFromEndSummary();
});
hud.btnPlayAgain.addEventListener('click', () => {
  audio.unlock();
  startNewMatch();
});
hud.btnRestart.addEventListener('click', () => {
  audio.unlock();
  hud.titleOverlay.hidden = false;
  hud.endCard.hidden = true;
  hud.victoryOverlay.hidden = true;
  phase = 'title';
  frozenShotMode = false;
  updateHudNow();
});
hud.btnSound.addEventListener('click', () => {
  audio.unlock();
  audio.setMuted(!audio.muted);
  updateHudNow();
});
hud.btnHelp.addEventListener('click', () => {
  hud.helpOverlay.hidden = !hud.helpOverlay.hidden;
});
hud.btnCloseHelp.addEventListener('click', () => {
  hud.helpOverlay.hidden = true;
});

window.addEventListener('keydown', (e) => {
  audio.unlock();
  if (e.code === 'KeyM') {
    audio.setMuted(!audio.muted);
    updateHudNow();
    return;
  }
  if (e.code === 'KeyH') {
    hud.helpOverlay.hidden = !hud.helpOverlay.hidden;
    return;
  }
  if (e.code === 'Escape') {
    if (!hud.helpOverlay.hidden) {
      hud.helpOverlay.hidden = true;
    } else if (phase === 'charging') {
      phase = 'aim';
      updateHudNow();
    }
    return;
  }
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
    shiftHeld = true;
  }
  if (e.code === 'KeyQ' && (phase === 'aim' || phase === 'charging')) {
    handle = -1;
    updateHudNow();
  } else if (e.code === 'KeyE' && (phase === 'aim' || phase === 'charging')) {
    handle = 1;
    updateHudNow();
  } else if ((e.code === 'ArrowUp' || e.code === 'KeyW') && phase === 'aim') {
    broomTarget.y = Math.max(-SHEET.HALF_WIDTH + 0.25, broomTarget.y - 0.14);
  } else if ((e.code === 'ArrowDown' || e.code === 'KeyS') && phase === 'aim') {
    broomTarget.y = Math.min(SHEET.HALF_WIDTH - 0.25, broomTarget.y + 0.14);
  } else if ((e.code === 'ArrowLeft' || e.code === 'KeyA') && phase === 'aim') {
    broomTarget.x = Math.max(SHEET.FAR_HOG_X + 0.5, broomTarget.x - 0.35);
  } else if ((e.code === 'ArrowRight' || e.code === 'KeyD') && phase === 'aim') {
    broomTarget.x = Math.min(SHEET.BACK_LINE_X - 0.15, broomTarget.x + 0.35);
  } else if (e.code === 'Space' && !e.repeat) {
    e.preventDefault();
    if (phase === 'aim' && !(match.mode === 'ai' && match.currentTeam === TEAMS.GOLD)) {
      phase = 'charging';
      power = 0.18;
      chargeDir = 1;
      updateHudNow();
    } else if (phase === 'sliding' && !(match.mode === 'ai' && match.currentTeam === TEAMS.GOLD)) {
      sweepHeld = true;
      const now = performance.now();
      if (now - lastTapTime < 280) rapidTapBoost = 0.24;
      lastTapTime = now;
    } else if (phase === 'end_summary') {
      advanceFromEndSummary();
    }
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') shiftHeld = false;
  if (e.code === 'Space') {
    if (phase === 'charging') {
      const speed = powerToSpeed(power);
      const angle = solveAngleForTarget(broomTarget.x, broomTarget.y, speed, handle);
      launchStone(angle, speed, handle);
      updateHudNow();
    }
    sweepHeld = false;
  }
});

// ---------- Deterministic `?shot=` Real Physics Replay Scenes ----------
function setupDeterministicShot(shotName) {
  hud.titleOverlay.hidden = true;
  hud.endCard.hidden = true;
  hud.victoryOverlay.hidden = true;
  hud.helpOverlay.hidden = true;
  renderer.clearTrails();
  motionStreaks = [];
  showCaliper = false;
  frozenShotMode = true;

  const makeStatic = (id, team, x, y, angle = 0) => {
    const s = createStone({ id, team, x, y, angle });
    s.crossedFarHog = true;
    s.moving = false;
    return s;
  };

  if (shotName === 'overview') {
    // Shot 1 (Cover): End 3/4, 3-2, Red Hammer, 6 stones in play + 7th Red stone sweeping hard with bright herringbone brush trail
    match = createMatch({ totalEnds: 4, stonesPerTeam: 6, mode: 'ai', difficulty: 'regional', initialHammer: TEAMS.RED });
    match.endNumber = 3;
    match.scores = { red: 3, gold: 2 };
    match.endHistory = [
      { end: 1, team: 'red', points: 3, hammerBefore: 'red', hammerAfter: 'gold' },
      { end: 2, team: 'gold', points: 2, hammerBefore: 'gold', hammerAfter: 'red' },
    ];
    match.thrownThisEnd = 6;
    match.stonesLeft = { red: 3, gold: 3 };
    match.currentTeam = TEAMS.RED;
    match.hammer = TEAMS.RED;

    stones = [
      makeStatic(1, 'gold', 25.4, -0.32, 0.7),
      makeStatic(2, 'red', 28.15, -0.82, -0.4),
      makeStatic(3, 'gold', 28.88, 0.24, 1.3),
      makeStatic(4, 'red', 29.02, -0.18, -1.1),
      makeStatic(5, 'gold', 29.68, -0.58, 0.4),
      makeStatic(6, 'red', 30.15, 0.96, 2.0),
    ];

    // Historical faint brush trail offset cleanly on a separate line
    const oldTrailStone = { id: 99, trail: [] };
    for (let x = 11.5; x <= 21.8; x += 0.25) {
      oldTrailStone.trail.push({ x, y: 0.72 + Math.sin((x - 11.5) * 0.19) * 0.14, sweep: 0.45 });
    }
    renderer.replayBrushTrail(oldTrailStone);
    renderer.dimExistingTrails();
    renderer.dimExistingTrails();

    // Real simulated 7th Red stone sweeping aggressively around the center guard!
    const shooter = createStone({
      id: 7,
      team: 'red',
      x: SHEET.HACK_X,
      y: 0,
      vx: Math.cos(-0.025) * 2.68,
      vy: Math.sin(-0.025) * 2.68,
      omega: PHYSICS.OMEGA_NOMINAL,
    });
    stones.push(shooter);
    for (let step = 0; step < 900; step++) {
      const doSweep = step > 110 ? 0.96 : 0;
      stepPhysics(stones, 1 / 60, {
        sweptStoneId: shooter.id,
        sweepIntensity: doSweep,
        recordTrail: true,
      });
      if (shooter.x >= 23.75 || !shooter.moving) break;
    }
    renderer.replayBrushTrail(shooter);
    renderer.emitIceShavings(shooter, 1.0);
    renderer.emitIceShavings(shooter, 1.0);
    renderer.emitIceShavings(shooter, 1.0);
    activeStone = shooter;
    sweepIntensity = 0.96;
    stamina = 0.62;
    phase = 'sliding';
  } else if (shotName === 'aim') {
    // Shot 2: Come-around draw aiming with CW curl arc, target broom, House Cam, charging DRAW meter
    match = createMatch({ totalEnds: 4, stonesPerTeam: 6, mode: 'ai', difficulty: 'regional', initialHammer: TEAMS.RED });
    match.endNumber = 2;
    match.scores = { red: 0, gold: 2 };
    match.endHistory = [
      { end: 1, team: 'gold', points: 2, hammerBefore: 'gold', hammerAfter: 'red' },
    ];
    match.thrownThisEnd = 5;
    match.stonesLeft = { red: 4, gold: 3 };
    match.currentTeam = TEAMS.RED;
    match.hammer = TEAMS.RED;

    stones = [
      makeStatic(1, 'gold', 25.35, -0.05, 0.2),
      makeStatic(2, 'gold', 28.95, 0.35, 1.8),
      makeStatic(3, 'red', 28.45, -0.95, -0.5),
      makeStatic(4, 'gold', 29.9, -0.45, 0.9),
      makeStatic(5, 'red', 26.8, 1.12, -1.2),
    ];

    const hist = { id: 98, trail: [] };
    for (let x = 11.0; x <= 23.8; x += 0.24) {
      hist.trail.push({ x, y: 0.55 + (x - 11.0) * 0.015, sweep: 0.36 });
    }
    renderer.replayBrushTrail(hist);
    renderer.dimExistingTrails();
    renderer.dimExistingTrails();

    broomTarget = { x: 29.05, y: -0.18 };
    handle = 1; // CW curling down/right around the gold center guard
    power = 0.37; // Crisp DRAW weight
    phase = 'charging';
  } else if (shotName === 'collision') {
    // Shot 3: Long swept straight line ending in dramatic granite hit & double-takeout shockwave
    match = createMatch({ totalEnds: 4, stonesPerTeam: 6, mode: 'ai', difficulty: 'regional', initialHammer: TEAMS.RED });
    match.endNumber = 3;
    match.scores = { red: 3, gold: 2 };
    match.endHistory = [
      { end: 1, team: 'red', points: 3, hammerBefore: 'red', hammerAfter: 'gold' },
      { end: 2, team: 'gold', points: 2, hammerBefore: 'gold', hammerAfter: 'red' },
    ];
    match.thrownThisEnd = 8;
    match.stonesLeft = { red: 2, gold: 2 };
    match.currentTeam = TEAMS.RED;
    match.hammer = TEAMS.RED;

    stones = [
      makeStatic(1, 'gold', 28.72, -0.12, 0.5),
      makeStatic(2, 'gold', 29.62, 0.28, 1.2),
      makeStatic(3, 'red', 28.42, -1.05, -0.6),
      makeStatic(4, 'red', 26.25, 0.85, 0.9),
      makeStatic(5, 'gold', 30.15, -0.82, -1.4),
    ];

    const angle = solveAngleForTarget(28.72, -0.14, 3.65, -1);
    const shooter = createStone({
      id: 9,
      team: 'red',
      x: SHEET.HACK_X,
      y: 0,
      vx: Math.cos(angle) * 3.65,
      vy: Math.sin(angle) * 3.65,
      omega: -PHYSICS.OMEGA_NOMINAL,
    });
    stones.push(shooter);

    let impactEv = null;
    let postFrames = 0;
    let prevPos = new Map();
    for (let step = 0; step < 900; step++) {
      prevPos = new Map(stones.map((s) => [s.id, { x: s.x, y: s.y }]));
      const r = stepPhysics(stones, 1 / 60, {
        sweptStoneId: shooter.id,
        sweepIntensity: shooter.hasHitStone ? 0 : 0.92,
        recordTrail: true,
      });
      if (r.collisions.length > 0 && !impactEv) {
        impactEv = r.collisions[0];
      }
      if (impactEv) {
        postFrames++;
        if (postFrames >= 2) break;
      }
    }
    renderer.replayBrushTrail(shooter);
    if (impactEv) {
      renderer.emitCollision(impactEv);
      renderer.emitCollision({ ...impactEv, x: impactEv.x + 0.08, y: impactEv.y - 0.06, impulse: impactEv.impulse * 0.72 });
      renderer.addWorldCallout(impactEv.x - 1.5, impactEv.y - 1.15, 'HEAVY TAKEOUT IMPACT!', 'gold', 99);
    }
    motionStreaks = stones
      .filter((s) => s.inPlay && Math.hypot(s.vx, s.vy) > 0.35)
      .map((s) => {
        const p = prevPos.get(s.id) || { x: s.x, y: s.y };
        return { team: s.team, fromX: p.x - s.vx * 0.24, fromY: p.y - s.vy * 0.24, toX: s.x, toY: s.y };
      });
    activeStone = shooter;
    handle = -1;
    power = speedToPower(3.65);
    sweepIntensity = 0;
    stamina = 0.44;
    phase = 'sliding';
  } else if (shotName === 'scoring') {
    // Shot 4: End 3 Complete, glowing caliper ring highlighting Red +2, left-docked summary card + Hammer handoff
    match = createMatch({ totalEnds: 4, stonesPerTeam: 6, mode: 'ai', difficulty: 'regional', initialHammer: TEAMS.RED });
    match.endNumber = 3;
    match.scores = { red: 3, gold: 2 };
    match.endHistory = [
      { end: 1, team: 'red', points: 3, hammerBefore: 'red', hammerAfter: 'gold' },
      { end: 2, team: 'gold', points: 2, hammerBefore: 'gold', hammerAfter: 'red' },
    ];
    match.thrownThisEnd = 12;
    match.stonesLeft = { red: 0, gold: 0 };
    match.currentTeam = TEAMS.RED;
    match.hammer = TEAMS.RED;

    stones = [
      makeStatic(1, 'red', 29.15, -0.06, 0.3),
      makeStatic(2, 'red', 28.62, 0.36, -0.8),
      makeStatic(3, 'gold', 29.95, -0.62, 1.4),
      makeStatic(4, 'gold', 28.12, -0.88, 0.9),
      makeStatic(5, 'red', 30.25, 0.92, -1.2),
      makeStatic(6, 'gold', 25.85, 0.25, 0.5),
    ];

    // Residual end-of-end brush trail
    const lastTrail = { id: 97, trail: [] };
    for (let x = 15.0; x <= 27.6; x += 0.24) {
      lastTrail.trail.push({ x, y: -0.25 + (x - 15) * 0.014, sweep: 0.58 });
    }
    renderer.replayBrushTrail(lastTrail);
    renderer.dimExistingTrails();

    const rec = finalizeEnd(match, stones);
    showCaliper = true;
    phase = 'end_summary';
    showEndCard(hud, match, rec);
  }

  updateHudNow();
  // Advance VFX slightly so shockwaves/shavings sit mid-bloom
  renderer.stepVfx(0.05);
  renderer.render({
    match,
    stones,
    houseEval: evaluateHouse(stones),
    phase,
    broomTarget,
    handle,
    aimPreview: phase === 'aim' || phase === 'charging' ? getAimPreview() : null,
    activeStone,
    sweepIntensity,
    showCaliper,
    motionStreaks,
  });
  window.__SHOT_READY = true;
}

// ---------- Main Loop ----------
function frame(now) {
  const rawDt = (now - lastFrameTime) / 1000;
  lastFrameTime = now;
  const dt = Math.min(0.05, Math.max(0.001, rawDt));

  if (toastTimer > 0) {
    toastTimer -= dt;
    if (toastTimer <= 0) hud.toast.hidden = true;
  }

  if (!frozenShotMode) {
    // 1. Oscillate power meter smoothly during charging
    if (phase === 'charging') {
      power += chargeDir * dt * 0.72;
      if (power >= 1) {
        power = 1;
        chargeDir = -1;
      } else if (power <= 0.16) {
        power = 0.16;
        chargeDir = 1;
      }
    }

    // 2. AI decision pause then throw
    if (phase === 'ai_thinking') {
      aiThinkTimer -= dt;
      if (aiThinkTimer <= 0) {
        aiPlan = chooseAiShot(match, stones, TEAMS.GOLD, nextStoneId);
        aiLabel = aiPlan.label;
        handle = aiPlan.handle;
        power = aiPlan.power;
        broomTarget = { x: aiPlan.targetX, y: aiPlan.targetY };
        launchStone(aiPlan.angle, aiPlan.speed, aiPlan.handle);
        showToast(`SOLSTICE AI: ${aiPlan.label}`, 1.7);
      }
    }

    // 3. Fixed-timestep physics + active sweeping
    if (phase === 'sliding') {
      let targetSweep = 0;
      const isAiShot = match.mode === 'ai' && activeStone && activeStone.team === TEAMS.GOLD;
      if (isAiShot && aiPlan) {
        targetSweep = shouldAiSweep(activeStone, stones, aiPlan.targetX, aiPlan.targetY, aiPlan.sweepSkill);
      } else if (sweepHeld && activeStone && activeStone.x >= SHEET.NEAR_HOG_X && activeStone.moving) {
        rapidTapBoost = Math.max(0, rapidTapBoost - dt * 0.9);
        const rawLevel = shiftHeld ? 1.0 : Math.min(1.0, 0.78 + rapidTapBoost);
        targetSweep = stamina > 0.05 ? rawLevel : PHYSICS.FATIGUED_SWEEP_FACTOR;
      }

      if (targetSweep > 0.1) {
        stamina = Math.max(0, stamina - PHYSICS.STAMINA_DRAIN_PER_SEC * targetSweep * dt);
      } else {
        stamina = Math.min(1, stamina + PHYSICS.STAMINA_RECOVER_PER_SEC * dt);
      }
      sweepIntensity += (targetSweep - sweepIntensity) * Math.min(1, dt * 14);

      physicsAcc += dt;
      let steps = 0;
      while (physicsAcc >= PHYSICS.FIXED_DT && steps < 6) {
        const res = stepPhysics(stones, PHYSICS.FIXED_DT, {
          sweptStoneId: activeStone ? activeStone.id : null,
          sweepIntensity,
          recordTrail: true,
        });
        physicsAcc -= PHYSICS.FIXED_DT;
        steps++;

        for (const col of res.collisions) {
          renderer.emitCollision(col);
          audio.playGraniteClack(col.impulse);
        }
        for (const rem of res.removals) {
          if (rem.stone.id === activeStone?.id) {
            showToast('OUT OF PLAY', 1.6);
          }
        }
      }

      if (activeStone && activeStone.inPlay && activeStone.moving && sweepIntensity > 0.08 && activeStone.x >= SHEET.NEAR_HOG_X) {
        renderer.stampSweepTrail(activeStone, sweepIntensity);
        renderer.emitIceShavings(activeStone, sweepIntensity);
      }

      if (!isAnyStoneMoving(stones)) {
        settleTimer += dt;
        if (settleTimer >= 0.35) finishShot();
      } else {
        settleTimer = 0;
      }
    }

    // Audio telemetry
    let maxSpd = 0;
    for (const s of stones) {
      if (s.inPlay && s.moving) {
        const sp = Math.hypot(s.vx, s.vy);
        if (sp > maxSpd) maxSpd = sp;
      }
    }
    audio.updateContinuous(maxSpd, phase === 'sliding' ? sweepIntensity : 0, dt);

    renderer.stepVfx(dt);
    renderer.render({
      match,
      stones,
      houseEval: evaluateHouse(stones),
      phase,
      broomTarget,
      handle,
      aimPreview: phase === 'aim' || phase === 'charging' ? getAimPreview() : null,
      activeStone,
      sweepIntensity,
      showCaliper,
      motionStreaks,
    });

    hudDirtyTimer += dt;
    if (hudDirtyTimer >= 0.06) {
      hudDirtyTimer = 0;
      updateHudNow();
    }
  }

  requestAnimationFrame(frame);
}

// Expose read-only debug handle for automated verification scripts
window.__CURLING_STATE = () => ({
  phase,
  endNumber: match.endNumber,
  scores: { ...match.scores },
  hammer: match.hammer,
  stonesLeft: { ...match.stonesLeft },
  thrownThisEnd: match.thrownThisEnd,
  stoneCount: stones.filter((s) => s.inPlay).length,
  houseEval: evaluateHouse(stones),
});

// Boot: honor ?shot= deterministic screenshot parameter or open Title screen
const params = new URLSearchParams(window.location.search);
const shotParam = params.get('shot');
if (shotParam) {
  setupDeterministicShot(shotParam);
} else {
  updateHudNow();
}
requestAnimationFrame(frame);
