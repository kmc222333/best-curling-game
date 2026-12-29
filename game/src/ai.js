/**
 * ai.js — Tactical curling AI skip using the exact same physics engine
 * via fast headless rollouts, FGZ awareness, difficulty noise, and active sweeping.
 */

import {
  SHEET,
  PHYSICS,
  createStone,
  cloneStone,
  stepPhysics,
  speedToPower,
  solveAngleForTarget,
} from './physics.js';
import {
  oppositeTeam,
  isFgzActive,
  isInHouse,
  isInFreeGuardZone,
  distanceToButton,
  evaluateHouse,
} from './rules.js';

const DIFFICULTY_NOISE = Object.freeze({
  club: { angleStd: 0.011, speedStd: 0.14, sweepSkill: 0.55 },
  regional: { angleStd: 0.0052, speedStd: 0.068, sweepSkill: 0.80 },
  master: { angleStd: 0.0021, speedStd: 0.028, sweepSkill: 0.96 },
});

function seededGaussian(rng) {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * Evaluate a simulated board state after a candidate shot from `team`'s perspective.
 */
function scoreBoardState(match, simStones, team, preStones, thrownId) {
  const opp = oppositeTeam(team);
  const thrown = simStones.find((s) => s.id === thrownId);

  // Heavy penalty for hog line short
  if (thrown && !thrown.inPlay && thrown.wasRemovedBy === 'short') {
    return -120;
  }
  if (thrown && thrown.inPlay && !thrown.hasHitStone && thrown.x - SHEET.STONE_R < SHEET.FAR_HOG_X) {
    return -120;
  }

  // Heavy penalty for FGZ violation
  if (isFgzActive(match)) {
    for (const prev of preStones) {
      if (prev.team === opp && isInFreeGuardZone(prev)) {
        const curr = simStones.find((s) => s.id === prev.id);
        if (!curr || !curr.inPlay) return -180;
      }
    }
  }

  const house = evaluateHouse(simStones);
  let score = 0;

  if (house.team === team) {
    score += house.points * 32;
  } else if (house.team === opp) {
    score -= house.points * 34;
  }

  // Positional value: closeness to button & protective guards
  let ownInHouse = 0;
  let oppInHouse = 0;
  let ownGuards = 0;
  let oppGuards = 0;

  for (const s of simStones) {
    if (!s.inPlay) continue;
    const d = distanceToButton(s);
    if (isInHouse(s)) {
      const bonus = Math.max(0, 1.9 - d) * 6;
      if (s.team === team) {
        score += bonus;
        ownInHouse++;
      } else {
        score -= bonus * 1.05;
        oppInHouse++;
      }
    } else if (isInFreeGuardZone(s)) {
      // Center-line guards are valuable when we want to protect our house or steal without hammer
      const centerFactor = Math.max(0, 1 - Math.abs(s.y) / 1.4);
      if (s.team === team) {
        ownGuards++;
        score += (match.hammer === team ? 2.5 : 8.5) * (0.4 + centerFactor * 0.6);
      } else {
        oppGuards++;
        score -= (match.hammer === team ? 4.5 : 2.0) * (0.4 + centerFactor * 0.6);
      }
    }
  }

  // Slight preference for keeping shooter stone in play on takeouts
  if (thrown && thrown.inPlay && isInHouse(thrown)) {
    score += 7;
  }
  // Reward clearing opponent house threats late in the end
  if (match.stonesLeft[team] <= 2 && oppInHouse === 0 && ownInHouse > 0) {
    score += 10;
  }

  return score + (ownGuards > 0 && ownInHouse > 0 && match.hammer !== team ? 4 : 0) - oppGuards * 0.1;
}

/** Generate tactical shot candidates for the current board state. */
function buildCandidates(match, stones, team) {
  const opp = oppositeTeam(team);
  const fgz = isFgzActive(match);
  const house = evaluateHouse(stones);
  const candidates = [];

  // 1. Draws to button and strategic corners
  candidates.push({ label: 'DRAW BUTTON', targetX: SHEET.TEE_X - 0.05, targetY: 0, speed: 2.66, handle: 1 });
  candidates.push({ label: 'DRAW BUTTON', targetX: SHEET.TEE_X - 0.05, targetY: 0, speed: 2.66, handle: -1 });
  candidates.push({ label: 'TOP 4FT DRAW', targetX: SHEET.TEE_X - 0.55, targetY: -0.25, speed: 2.60, handle: -1 });
  candidates.push({ label: 'TOP 4FT DRAW', targetX: SHEET.TEE_X - 0.55, targetY: 0.25, speed: 2.60, handle: 1 });

  // 2. Guards (center guard without hammer, corner guard with hammer early)
  if (match.thrownThisEnd < 4) {
    if (match.hammer !== team) {
      candidates.push({ label: 'CENTER GUARD', targetX: 25.8, targetY: 0, speed: 2.40, handle: 1 });
      candidates.push({ label: 'CENTER GUARD', targetX: 25.8, targetY: 0, speed: 2.40, handle: -1 });
    } else {
      candidates.push({ label: 'CORNER GUARD', targetX: 25.7, targetY: -1.15, speed: 2.42, handle: -1 });
      candidates.push({ label: 'CORNER GUARD', targetX: 25.7, targetY: 1.15, speed: 2.42, handle: 1 });
    }
  }

  // 3. Takeouts against opponent stones in house (or anywhere if FGZ is over)
  const oppTargets = stones
    .filter((s) => s.inPlay && s.team === opp && (isInHouse(s) || !fgz))
    .sort((a, b) => distanceToButton(a) - distanceToButton(b))
    .slice(0, 3);

  for (const t of oppTargets) {
    const h = t.y >= 0 ? -1 : 1;
    candidates.push({ label: 'TAKEOUT', targetX: t.x, targetY: t.y, speed: 3.65, handle: h });
    candidates.push({ label: 'HIT & ROLL', targetX: t.x, targetY: t.y, speed: 3.25, handle: -h });
  }

  // 4. Freeze / come-around behind an existing guard or leader stone
  if (house.orderedInHouse.length > 0) {
    const best = house.orderedInHouse[0].stone;
    if (best.team === opp) {
      candidates.push({
        label: 'FREEZE',
        targetX: Math.max(SHEET.FAR_HOG_X + 1.0, best.x - SHEET.STONE_R * 2.15),
        targetY: best.y,
        speed: 2.58,
        handle: best.y >= 0 ? 1 : -1,
      });
    }
  }

  return candidates.slice(0, 14);
}

/** Headless rollout simulation (fast: dt=1/60s, max 460 steps). */
function simulateCandidate(match, preStones, team, cand, nextId) {
  const sim = preStones.filter((s) => s.inPlay).map(cloneStone);
  const angle = solveAngleForTarget(cand.targetX, cand.targetY, cand.speed, cand.handle);
  const thrown = createStone({
    id: nextId,
    team,
    x: SHEET.HACK_X,
    y: 0,
    vx: Math.cos(angle) * cand.speed,
    vy: Math.sin(angle) * cand.speed,
    omega: cand.handle * PHYSICS.OMEGA_NOMINAL,
  });
  sim.push(thrown);

  for (let step = 0; step < 1500; step++) {
    stepPhysics(sim, 1 / 60, {});
    let moving = false;
    for (let i = 0; i < sim.length; i++) {
      if (sim[i].inPlay && sim[i].moving) {
        moving = true;
        break;
      }
    }
    if (!moving) break;
  }

  return {
    angle,
    speed: cand.speed,
    handle: cand.handle,
    targetX: cand.targetX,
    targetY: cand.targetY,
    label: cand.label,
    score: scoreBoardState(match, sim, team, preStones, nextId),
  };
}

/** Choose the best tactical shot for the AI team with difficulty-calibrated noise. */
export function chooseAiShot(match, stones, team, nextStoneId, rng = Math.random) {
  const candidates = buildCandidates(match, stones, team);
  let best = null;

  for (const cand of candidates) {
    const res = simulateCandidate(match, stones, team, cand, nextStoneId);
    if (!best || res.score > best.score) {
      best = res;
    }
  }

  if (!best) {
    const angle = solveAngleForTarget(SHEET.TEE_X, 0, 2.66, 1);
    best = {
      angle,
      speed: 2.66,
      handle: 1,
      targetX: SHEET.TEE_X,
      targetY: 0,
      label: 'DRAW BUTTON',
      score: 0,
    };
  }

  const noise = DIFFICULTY_NOISE[match.difficulty] || DIFFICULTY_NOISE.regional;
  const noisyAngle = best.angle + seededGaussian(rng) * noise.angleStd;
  const noisySpeed = Math.max(
    PHYSICS.MIN_POWER_SPEED,
    Math.min(PHYSICS.MAX_POWER_SPEED, best.speed + seededGaussian(rng) * noise.speedStd),
  );

  return {
    label: best.label,
    targetX: best.targetX,
    targetY: best.targetY,
    angle: noisyAngle,
    speed: noisySpeed,
    power: speedToPower(noisySpeed),
    handle: best.handle,
    sweepSkill: noise.sweepSkill,
  };
}

/**
 * Decide whether the AI should sweep its own sliding stone right now.
 * Projects rest position with 0 sweep vs 0.85 sweep and picks closer to target.
 */
export function shouldAiSweep(activeStone, allStones, targetX, targetY, skill = 0.8) {
  if (!activeStone || !activeStone.moving || activeStone.x < SHEET.NEAR_HOG_X + 1.0) return 0;
  if (activeStone.hasHitStone || activeStone.x > targetX - 0.5) return 0;

  // Don't sweep fast takeouts much
  if (Math.hypot(activeStone.vx, activeStone.vy) > 3.15) return 0;

  const evalRest = (sweep) => {
    const sim = allStones.filter((s) => s.inPlay).map(cloneStone);
    const mine = sim.find((s) => s.id === activeStone.id);
    if (!mine) return Infinity;
    for (let i = 0; i < 1200; i++) {
      stepPhysics(sim, 1 / 60, { sweptStoneId: mine.id, sweepIntensity: sweep });
      if (!mine.moving || !mine.inPlay || mine.hasHitStone) break;
    }
    if (!mine.inPlay) return 99;
    return Math.hypot(mine.x - targetX, mine.y - targetY);
  };

  const errNoSweep = evalRest(0);
  const errSweep = evalRest(0.85);
  if (errSweep + 0.08 < errNoSweep) {
    return errNoSweep - errSweep > 0.55 ? skill : skill * 0.82;
  }
  return 0;
}
