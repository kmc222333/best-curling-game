// Core physics, rules, FGZ, hammer, scoring, and AI full-match verification suite.
import assert from 'node:assert/strict';
import {
  SHEET,
  PHYSICS,
  createStone,
  stepPhysics,
  powerToSpeed,
  solveAngleForTarget,
} from '../game/src/physics.js';
import {
  TEAMS,
  createMatch,
  capturePreShotSnapshot,
  resolveShotRules,
  evaluateHouse,
  advanceTurnAfterShot,
  finalizeEnd,
  startNextEnd,
} from '../game/src/rules.js';
import { chooseAiShot, shouldAiSweep } from '../game/src/ai.js';

function simulateUntilStop(stones, sweptId = null, sweepVal = 0, maxSteps = 2400) {
  const cols = [];
  for (let i = 0; i < maxSteps; i++) {
    const res = stepPhysics(stones, PHYSICS.FIXED_DT, {
      sweptStoneId: sweptId,
      sweepIntensity: sweepVal,
    });
    cols.push(...res.collisions);
    if (!stones.some((s) => s.inPlay && s.moving)) break;
  }
  return cols;
}

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`PASS  ${name}`);
}

// 1. Draw weight calibration: power ~0.36 lands cleanly near Tee line (29.2m)
check('draw weight reaches house', () => {
  const speed = powerToSpeed(0.36);
  const s = createStone({ id: 1, team: 'red', x: SHEET.HACK_X, y: 0, vx: speed, vy: 0, omega: 0 });
  simulateUntilStop([s]);
  assert.ok(s.inPlay, 'draw stone should stay in play');
  assert.ok(s.x > 25.0 && s.x < 31.2, `expected x in [25, 31.2], got ${s.x.toFixed(2)}`);
  console.log(`       draw speed=${speed.toFixed(2)} m/s -> rest x=${s.x.toFixed(2)}m (Tee=${SHEET.TEE_X}m)`);
});

// 2. Curl physics: CW curls +y (down/right), CCW curls -y (up/left)
check('curl direction matches handle spin', () => {
  const speed = 2.68;
  const cw = createStone({ id: 1, team: 'red', x: SHEET.HACK_X, y: 0, vx: speed, vy: 0, omega: PHYSICS.OMEGA_NOMINAL });
  const ccw = createStone({ id: 2, team: 'gold', x: SHEET.HACK_X, y: 0, vx: speed, vy: 0, omega: -PHYSICS.OMEGA_NOMINAL });
  simulateUntilStop([cw]);
  simulateUntilStop([ccw]);
  assert.ok(cw.y > 0.35, `CW stone should curl +y (>0.35m), got ${cw.y.toFixed(3)}m`);
  assert.ok(ccw.y < -0.35, `CCW stone should curl -y (<-0.35m), got ${ccw.y.toFixed(3)}m`);
  assert.ok(Math.abs(cw.y + ccw.y) < 0.05, 'CW and CCW curls should be symmetric');
  console.log(`       CW rest=(${cw.x.toFixed(2)}, ${cw.y.toFixed(2)})  CCW rest=(${ccw.x.toFixed(2)}, ${ccw.y.toFixed(2)})`);
});

// 3. Sweeping reduces friction (longer travel) and straightens curl
check('sweeping extends travel and straightens curl', () => {
  const speed = 2.48;
  const dry = createStone({ id: 1, team: 'red', x: SHEET.HACK_X, y: 0, vx: speed, vy: 0, omega: PHYSICS.OMEGA_NOMINAL });
  const wet = createStone({ id: 2, team: 'red', x: SHEET.HACK_X, y: 0, vx: speed, vy: 0, omega: PHYSICS.OMEGA_NOMINAL });
  simulateUntilStop([dry], null, 0);
  simulateUntilStop([wet], wet.id, 1.0);
  assert.ok(wet.x > dry.x + 2.0, `sweeping should extend travel by >2m (dry=${dry.x.toFixed(2)}, swept=${wet.x.toFixed(2)})`);
  assert.ok(Math.abs(wet.y) < Math.abs(dry.y), `sweeping should straighten curl (dry y=${dry.y.toFixed(2)}, swept y=${wet.y.toFixed(2)})`);
  console.log(`       dry=(${dry.x.toFixed(2)}, ${dry.y.toFixed(2)})  swept=(${wet.x.toFixed(2)}, ${wet.y.toFixed(2)})  gain=+${(wet.x - dry.x).toFixed(2)}m`);
});

// 4. Elastic granite collision transfers momentum cleanly
check('granite elastic collision transfers momentum', () => {
  const shooter = createStone({ id: 1, team: 'red', x: 26.0, y: 0, vx: 2.8, vy: 0, omega: 0 });
  const target = createStone({ id: 2, team: 'gold', x: 28.5, y: 0, vx: 0, vy: 0, omega: 0 });
  const cols = simulateUntilStop([shooter, target]);
  assert.ok(cols.length >= 1, 'collision event must fire');
  assert.ok(shooter.hasHitStone && target.hasHitStone, 'both stones marked hit');
  assert.ok(shooter.x < 29.4, `shooter should stay near impact on nose hit (x=${shooter.x.toFixed(2)})`);
  assert.ok(!target.inPlay || target.x > 30.8, `target should be knocked past back line (x=${target.x.toFixed(2)}, inPlay=${target.inPlay})`);
});

// 5. Hog line short stone removal
check('far hog line removes short stones', () => {
  const m = createMatch({ totalEnds: 4, stonesPerTeam: 6 });
  const short = createStone({ id: 1, team: 'gold', x: SHEET.HACK_X, y: 0, vx: 1.5, vy: 0, omega: 0 });
  const snap = capturePreShotSnapshot([]);
  simulateUntilStop([short]);
  const res = resolveShotRules(m, [short], short.id, snap);
  assert.equal(short.inPlay, false);
  assert.equal(res.events[0]?.type, 'hog_short');
});

// 6. Free Guard Zone violation restores opponent guard and removes shooter
check('FGZ violation restores opponent guard', () => {
  const m = createMatch({ totalEnds: 4, stonesPerTeam: 6, initialHammer: TEAMS.RED });
  m.thrownThisEnd = 2; // Inside first 4 protected stones
  const guard = createStone({ id: 1, team: 'gold', x: 25.4, y: 0, vx: 0, vy: 0 });
  guard.crossedFarHog = true;
  const snap = capturePreShotSnapshot([guard]);
  const killer = createStone({ id: 2, team: 'red', x: 22.0, y: 0, vx: 4.5, vy: 0 });
  const stones = [guard, killer];
  simulateUntilStop(stones);
  const res = resolveShotRules(m, stones, killer.id, snap);
  assert.equal(res.fgzViolated, true);
  assert.equal(res.stones.length, 1);
  assert.equal(res.stones[0].id, 1);
  assert.equal(res.stones[0].inPlay, true);
  assert.ok(Math.abs(res.stones[0].x - 25.4) < 1e-6, 'guard restored to exact pre-shot position');
});

// 7. Scoring + Hammer handoff + Blank end retains hammer
check('scoring counts stones closer than opponent & transfers hammer', () => {
  const m = createMatch({ totalEnds: 2, stonesPerTeam: 6, initialHammer: TEAMS.RED });
  const s1 = createStone({ id: 1, team: 'red', x: 29.15, y: 0.0 });
  const s2 = createStone({ id: 2, team: 'red', x: 28.7, y: 0.25 });
  const s3 = createStone({ id: 3, team: 'gold', x: 29.95, y: -0.4 });
  const s4 = createStone({ id: 4, team: 'red', x: 30.4, y: 0.9 }); // farther than gold
  const ev = evaluateHouse([s1, s2, s3, s4]);
  assert.equal(ev.team, 'red');
  assert.equal(ev.points, 2);

  const rec1 = finalizeEnd(m, [s1, s2, s3, s4]);
  assert.equal(rec1.points, 2);
  assert.equal(m.hammer, TEAMS.GOLD, 'scoring team loses hammer');

  startNextEnd(m);
  const rec2 = finalizeEnd(m, []); // blank end
  assert.equal(rec2.points, 0);
  assert.equal(m.hammer, TEAMS.GOLD, 'blank end retains hammer');
  assert.equal(m.matchOver, true);
  assert.equal(m.winner, TEAMS.RED);
});

// 8. Full AI vs AI 2-end simulation (zero errors, fast decision timing)
check('full AI vs AI 2-end match runs cleanly', () => {
  const m = createMatch({ totalEnds: 2, stonesPerTeam: 6, mode: 'ai', difficulty: 'regional', initialHammer: TEAMS.RED });
  let stoneId = 1;
  let totalAiMs = 0;
  let shots = 0;
  let guard = 0;
  let seed = 42;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  while (!m.matchOver && guard++ < 6) {
    let stones = [];
    for (let i = 0; i < m.stonesPerTeam * 2; i++) {
      const team = m.currentTeam;
      const t0 = performance.now();
      const plan = chooseAiShot(m, stones, team, stoneId, rng);
      totalAiMs += performance.now() - t0;
      shots++;

      const snap = capturePreShotSnapshot(stones);
      const thrown = createStone({
        id: stoneId++,
        team,
        x: SHEET.HACK_X,
        y: 0,
        vx: Math.cos(plan.angle) * plan.speed,
        vy: Math.sin(plan.angle) * plan.speed,
        omega: plan.handle * PHYSICS.OMEGA_NOMINAL,
      });
      stones.push(thrown);
      for (let step = 0; step < 2400; step++) {
        const sw = step % 30 === 0 ? shouldAiSweep(thrown, stones, plan.targetX, plan.targetY, plan.sweepSkill) : 0;
        stepPhysics(stones, PHYSICS.FIXED_DT, { sweptStoneId: thrown.id, sweepIntensity: sw });
        if (!stones.some((s) => s.inPlay && s.moving)) break;
      }
      stones = resolveShotRules(m, stones, thrown.id, snap).stones;
      const done = advanceTurnAfterShot(m);
      if (done) {
        finalizeEnd(m, stones);
        if (!m.matchOver) startNextEnd(m);
        break;
      }
    }
  }
  const avgMs = totalAiMs / shots;
  assert.ok(m.endHistory.length >= 2, 'at least 2 ends completed');
  assert.ok(avgMs < 80, `AI avg decision time too slow: ${avgMs.toFixed(1)}ms`);
  console.log(`       completed ${m.endHistory.length} ends, score NFJ ${m.scores.red} - ${m.scores.gold} SOL, avg AI=${avgMs.toFixed(1)}ms/shot`);
});

// 9. solveAngleForTarget precision check
check('solveAngleForTarget hits button cleanly', () => {
  const speed = 2.66;
  const ang = solveAngleForTarget(SHEET.TEE_X, 0, speed, 1);
  const s = createStone({ id: 1, team: 'red', x: SHEET.HACK_X, y: 0, vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed, omega: PHYSICS.OMEGA_NOMINAL });
  simulateUntilStop([s]);
  const errY = Math.abs(s.y);
  assert.ok(errY < 0.20, `expected |y|<0.20m at button, got ${errY.toFixed(3)}m (x=${s.x.toFixed(2)})`);
  console.log(`       solved angle=${ang.toFixed(4)} rad -> rest=(${s.x.toFixed(2)}, ${s.y.toFixed(3)})`);
});

console.log(`\nALL ${passed} CORE TESTS PASSED.`);
