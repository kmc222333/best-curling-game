/**
 * physics.js — Deterministic pebbled-ice curling physics engine.
 * Metric world coordinates: x runs Hack (0) -> Far Backboard (32.2m),
 * y runs -2.375m (up / left of shooter) -> +2.375m (down / right of shooter).
 */

export const SHEET = Object.freeze({
  LENGTH: 32.2,
  WIDTH: 4.75,
  HALF_WIDTH: 2.375,
  HACK_X: 0.9,
  NEAR_HOG_X: 6.4,
  FAR_HOG_X: 22.8,
  TEE_X: 29.2,
  BACK_LINE_X: 31.05,
  BACKBOARD_X: 32.2,
  HOUSE_R12: 1.83,
  HOUSE_R8: 1.22,
  HOUSE_R4: 0.61,
  BUTTON_R: 0.18,
  STONE_R: 0.165,
});

export const PHYSICS = Object.freeze({
  FIXED_DT: 1 / 120,
  GRAVITY: 9.81,
  MU_BASE: 0.0118,
  ALPHA_LOW: 0.15,
  V_REF_DRAG: 0.36,
  SWEEP_DRAG_REDUCTION: 0.34,
  CURL_COEFF: 0.022,
  V_CURL_REF: 0.68,
  SWEEP_CURL_REDUCTION: 0.58,
  OMEGA_NOMINAL: 2.35,
  OMEGA_DECAY: 0.045,
  RESTITUTION: 0.90,
  TANGENTIAL_MU: 0.08,
  STOP_SPEED: 0.014,
  MIN_POWER_SPEED: 1.65,
  MAX_POWER_SPEED: 4.45,
  STAMINA_DRAIN_PER_SEC: 0.22,
  STAMINA_RECOVER_PER_SEC: 0.16,
  FATIGUED_SWEEP_FACTOR: 0.42,
});

/** Map normalized power (0..1) to initial release speed (m/s). */
export function powerToSpeed(power) {
  const p = Math.max(0, Math.min(1, power));
  return PHYSICS.MIN_POWER_SPEED + p * (PHYSICS.MAX_POWER_SPEED - PHYSICS.MIN_POWER_SPEED);
}

/** Map initial release speed (m/s) back to normalized power (0..1). */
export function speedToPower(speed) {
  return Math.max(0, Math.min(1, (speed - PHYSICS.MIN_POWER_SPEED) / (PHYSICS.MAX_POWER_SPEED - PHYSICS.MIN_POWER_SPEED)));
}

/** Classify weight zone label for UI telemetry. */
export function classifyWeight(power) {
  if (power < 0.18) return { id: 'SHORT', label: 'SHORT' };
  if (power < 0.33) return { id: 'GUARD', label: 'GUARD' };
  if (power < 0.50) return { id: 'DRAW', label: 'DRAW' };
  if (power < 0.72) return { id: 'HIT', label: 'HIT' };
  return { id: 'PEEL', label: 'PEEL' };
}

/** Create a stone entity with metric state and visual history. */
export function createStone({ id, team, x, y, vx = 0, vy = 0, angle = 0, omega = 0 }) {
  return {
    id,
    team, // 'red' (Northfjord) | 'gold' (Solstice)
    x,
    y,
    vx,
    vy,
    angle,
    omega,
    active: true,
    inPlay: true,
    moving: Math.hypot(vx, vy) > PHYSICS.STOP_SPEED,
    hasHitStone: false,
    crossedFarHog: x - SHEET.STONE_R >= SHEET.FAR_HOG_X,
    wasRemovedBy: null, // 'short' | 'back' | 'side' | 'fgz' | null
    sweepGlow: 0,
    prevX: x,
    prevY: y,
    trail: [],
  };
}

export function cloneStone(s) {
  return {
    id: s.id,
    team: s.team,
    x: s.x,
    y: s.y,
    vx: s.vx,
    vy: s.vy,
    angle: s.angle,
    omega: s.omega,
    active: s.active,
    inPlay: s.inPlay,
    moving: s.moving,
    hasHitStone: s.hasHitStone,
    crossedFarHog: s.crossedFarHog,
    wasRemovedBy: s.wasRemovedBy,
    sweepGlow: 0,
    prevX: s.x,
    prevY: s.y,
    trail: [],
  };
}

export function isAnyStoneMoving(stones) {
  for (let i = 0; i < stones.length; i++) {
    const s = stones[i];
    if (s.inPlay && s.moving) return true;
  }
  return false;
}

/**
 * Advance all in-play stones by one fixed timestep `dt`.
 * Returns collision events and boundary removal events for visuals/audio/rules.
 */
export function stepPhysics(stones, dt, options = {}) {
  const {
    sweptStoneId = null,
    sweepIntensity = 0,
    recordTrail = false,
  } = options;

  const collisions = [];
  const removals = [];
  const r2 = SHEET.STONE_R * 2;
  const r2Sq = r2 * r2;

  // 1. Integrate forces (pebbled-ice drag + asymmetric curl + rotation)
  for (let i = 0; i < stones.length; i++) {
    const s = stones[i];
    if (!s.inPlay) continue;

    s.prevX = s.x;
    s.prevY = s.y;

    const speed = Math.hypot(s.vx, s.vy);
    if (speed <= PHYSICS.STOP_SPEED) {
      s.vx = 0;
      s.vy = 0;
      s.omega *= 0.85;
      if (Math.abs(s.omega) < 0.05) s.omega = 0;
      s.moving = false;
      s.sweepGlow = Math.max(0, s.sweepGlow - dt * 4);
      continue;
    }

    s.moving = true;
    const isSwept = s.id === sweptStoneId && sweepIntensity > 0 && s.x >= SHEET.NEAR_HOG_X;
    const effSweep = isSwept ? Math.max(0, Math.min(1, sweepIntensity)) : 0;
    s.sweepGlow = isSwept ? Math.min(1, s.sweepGlow + dt * 10) : Math.max(0, s.sweepGlow - dt * 5);

    const ux = s.vx / speed;
    const uy = s.vy / speed;

    // Right-hand perpendicular in screen coords (+x right, +y down = shooter's right)
    const nx = -uy;
    const ny = ux;

    // Non-linear pebbled-ice deceleration (higher grip at low speed)
    const dragFactor = (1 - PHYSICS.SWEEP_DRAG_REDUCTION * effSweep) * (1 + PHYSICS.ALPHA_LOW / (speed + PHYSICS.V_REF_DRAG));
    const aDrag = PHYSICS.MU_BASE * dragFactor * PHYSICS.GRAVITY;

    // Asymmetric curl perpendicular to travel (CW omega > 0 curls +y/right, CCW < 0 curls -y/left)
    let aCurl = 0;
    if (Math.abs(s.omega) > 0.05) {
      const spinNorm = Math.min(1, Math.abs(s.omega) / PHYSICS.OMEGA_NOMINAL);
      const sign = s.omega >= 0 ? 1 : -1;
      const straightFactor = 1 - PHYSICS.SWEEP_CURL_REDUCTION * effSweep;
      aCurl = sign * spinNorm * PHYSICS.CURL_COEFF * straightFactor * (speed / (speed * speed + PHYSICS.V_CURL_REF * PHYSICS.V_CURL_REF));
    }

    const ax = -aDrag * ux + aCurl * nx;
    const ay = -aDrag * uy + aCurl * ny;

    let nvx = s.vx + ax * dt;
    let nvy = s.vy + ay * dt;

    // Prevent drag from reversing velocity
    if (nvx * ux + nvy * uy <= 0) {
      nvx = 0;
      nvy = 0;
      s.moving = false;
    }

    s.vx = nvx;
    s.vy = nvy;
    s.x += s.vx * dt;
    s.y += s.vy * dt;

    // Gentle handle rotation decay
    s.angle += s.omega * dt;
    const omegaDrop = PHYSICS.OMEGA_DECAY * (1 - 0.25 * effSweep) * dt;
    if (Math.abs(s.omega) > omegaDrop) {
      s.omega -= Math.sign(s.omega) * omegaDrop;
    } else {
      s.omega = 0;
    }

    if (!s.crossedFarHog && s.x - SHEET.STONE_R >= SHEET.FAR_HOG_X) {
      s.crossedFarHog = true;
    }

    if (recordTrail && (s.trail.length === 0 || Math.hypot(s.x - s.trail[s.trail.length - 1].x, s.y - s.trail[s.trail.length - 1].y) > 0.14)) {
      s.trail.push({ x: s.x, y: s.y, sweep: effSweep });
      if (s.trail.length > 260) s.trail.shift();
    }
  }

  // 2. Pairwise granite elastic collisions with tangential spin transfer
  for (let i = 0; i < stones.length; i++) {
    const a = stones[i];
    if (!a.inPlay) continue;
    for (let j = i + 1; j < stones.length; j++) {
      const b = stones[j];
      if (!b.inPlay) continue;

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const distSq = dx * dx + dy * dy;
      if (distSq >= r2Sq || distSq < 1e-10) continue;

      const dist = Math.sqrt(distSq);
      const nx = dx / dist;
      const ny = dy / dist;

      // Separate overlap symmetrically
      const overlap = (r2 - dist) * 0.501;
      a.x -= nx * overlap;
      a.y -= ny * overlap;
      b.x += nx * overlap;
      b.y += ny * overlap;

      const rvx = b.vx - a.vx;
      const rvy = b.vy - a.vy;
      const velAlongNormal = rvx * nx + rvy * ny;

      if (velAlongNormal < 0) {
        const jn = -(1 + PHYSICS.RESTITUTION) * velAlongNormal * 0.5;
        a.vx -= jn * nx;
        a.vy -= jn * ny;
        b.vx += jn * nx;
        b.vy += jn * ny;

        // Tangential gear effect (spin transfer & subtle throw)
        const tx = -ny;
        const ty = nx;
        const vt = rvx * tx + rvy * ty + (a.omega + b.omega) * SHEET.STONE_R;
        const maxJt = PHYSICS.TANGENTIAL_MU * jn;
        const jt = Math.max(-maxJt, Math.min(maxJt, -vt * 0.25));

        a.vx -= jt * tx;
        a.vy -= jt * ty;
        b.vx += jt * tx;
        b.vy += jt * ty;

        // Update spin using solid-disk inertia factor (I = 0.5 m R^2 => dOmega = -2 jt / R)
        const spinKick = (jt / SHEET.STONE_R) * 0.55;
        a.omega -= spinKick;
        b.omega -= spinKick;

        a.moving = Math.hypot(a.vx, a.vy) > PHYSICS.STOP_SPEED;
        b.moving = Math.hypot(b.vx, b.vy) > PHYSICS.STOP_SPEED;
        a.hasHitStone = true;
        b.hasHitStone = true;

        collisions.push({
          x: (a.x + b.x) * 0.5,
          y: (a.y + b.y) * 0.5,
          impulse: jn,
          stoneA: a.id,
          stoneB: b.id,
          teamA: a.team,
          teamB: b.team,
        });
      }
    }
  }

  // 3. Sideline & backline out-of-play checks
  for (let i = 0; i < stones.length; i++) {
    const s = stones[i];
    if (!s.inPlay) continue;

    if (Math.abs(s.y) + SHEET.STONE_R >= SHEET.HALF_WIDTH) {
      s.inPlay = false;
      s.moving = false;
      s.wasRemovedBy = 'side';
      removals.push({ stone: s, reason: 'side' });
    } else if (s.x - SHEET.STONE_R > SHEET.BACK_LINE_X) {
      s.inPlay = false;
      s.moving = false;
      s.wasRemovedBy = 'back';
      removals.push({ stone: s, reason: 'back' });
    }
  }

  return { collisions, removals };
}

/**
 * Predict a stone's trajectory using the real physics kernel.
 * Stops after maxSteps or when the stone stops / leaves the sheet / hits another stone.
 */
export function predictTrajectory(initialStone, obstacles = [], maxSteps = 1600, sweepProfile = 0) {
  const simStones = [cloneStone(initialStone)];
  for (let i = 0; i < obstacles.length; i++) {
    if (obstacles[i].inPlay) simStones.push(cloneStone(obstacles[i]));
  }
  const simDt = 1 / 60;
  const points = [{ x: simStones[0].x, y: simStones[0].y }];
  let firstCollision = null;

  for (let step = 0; step < maxSteps; step++) {
    const res = stepPhysics(simStones, simDt, {
      sweptStoneId: sweepProfile > 0 ? simStones[0].id : null,
      sweepIntensity: sweepProfile,
    });
    if (step % 4 === 0 || !simStones[0].moving || !simStones[0].inPlay) {
      points.push({ x: simStones[0].x, y: simStones[0].y });
    }
    if (res.collisions.length > 0 && !firstCollision) {
      firstCollision = { ...res.collisions[0] };
      // Continue briefly to show post-impact deflection preview
      const post = [];
      for (let k = 0; k < 28; k++) {
        stepPhysics(simStones, simDt, {});
        if (k % 3 === 0) post.push({ x: simStones[0].x, y: simStones[0].y });
      }
      return {
        points,
        rest: { x: simStones[0].x, y: simStones[0].y, inPlay: simStones[0].inPlay },
        collision: firstCollision,
        postPoints: post,
      };
    }
    if (!simStones[0].moving || !simStones[0].inPlay) break;
  }

  return {
    points,
    rest: { x: simStones[0].x, y: simStones[0].y, inPlay: simStones[0].inPlay },
    collision: firstCollision,
    postPoints: [],
  };
}

/**
 * Compute initial velocity vector (vx, vy) to aim from hack toward broom target (tx, ty)
 * with compensating curl lead so placing the broom on target curves cleanly into position.
 */
export function aimVectorToTarget(targetX, targetY, speed, handleSign) {
  const startX = SHEET.HACK_X;
  const startY = 0;
  const dx = Math.max(4, targetX - startX);
  const dy = targetY - startY;
  const baseAngle = Math.atan2(dy, dx);
  return {
    angle: baseAngle,
    vx: Math.cos(baseAngle) * speed,
    vy: Math.sin(baseAngle) * speed,
    omega: handleSign * PHYSICS.OMEGA_NOMINAL,
  };
}

/** Solve release angle so a stone with given speed & handle comes closest to target (tx, ty). */
export function solveAngleForTarget(targetX, targetY, speed, handleSign) {
  const startX = SHEET.HACK_X;
  let angle = Math.atan2(targetY, Math.max(4, targetX - startX));
  // Iterative shooting correction using exact physics simulation (fast: 6 iterations)
  for (let iter = 0; iter < 8; iter++) {
    const stone = createStone({
      id: -1,
      team: 'red',
      x: startX,
      y: 0,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      omega: handleSign * PHYSICS.OMEGA_NOMINAL,
    });
    const sim = [stone];
    let bestY = stone.y;
    let bestDx = Infinity;
    for (let s = 0; s < 1600; s++) {
      stepPhysics(sim, 1 / 60, {});
      const ddx = Math.abs(stone.x - targetX);
      if (ddx < bestDx) {
        bestDx = ddx;
        bestY = stone.y;
      }
      if (stone.x > targetX + 0.4 || !stone.moving || !stone.inPlay) break;
    }
    const errY = targetY - bestY;
    if (Math.abs(errY) < 0.015) break;
    angle += Math.atan2(errY, Math.max(6, targetX - startX)) * 0.92;
    angle = Math.max(-0.26, Math.min(0.26, angle));
  }
  return angle;
}
