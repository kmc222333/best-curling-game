/**
 * renderer.js — Scandinavian broadcast top-down Canvas 2D renderer.
 * Features procedural pebbled ice, cedar/brass boards, under-ice house rings,
 * persistent herringbone brush-trail layer, rotating granite stone sprites,
 * dual animated sweeping brooms, ice shavings, collision shockwaves,
 * precision caliper scoring ring, and live House Cam PiP.
 */

import { SHEET, PHYSICS } from './physics.js';
import { TEAM_META, isFgzActive, isInHouse } from './rules.js';

// Logical canvas coordinates (16:10) matching index.html / dossier contact sheet
export const VIEW = Object.freeze({
  W: 1280,
  H: 800,
  SHEET_LEFT: 40,
  SHEET_RIGHT: 1240,
  SHEET_TOP: 132,
  SHEET_BOTTOM: 521.5, // 389.5px height => 82 px/m
  SCALE_Y: 82,
  ONE_TO_ONE_X: 25.5, // From x=25.5m to 32.2m, scaleX === scaleY === 82 px/m
});

const SHEET_HEIGHT = VIEW.SHEET_BOTTOM - VIEW.SHEET_TOP;
const SHEET_CENTER_Y = (VIEW.SHEET_TOP + VIEW.SHEET_BOTTOM) * 0.5;
const HOUSE_ZONE_PX = (SHEET.BACKBOARD_X - VIEW.ONE_TO_ONE_X) * VIEW.SCALE_Y; // 549.4px
const COMPRESSED_WIDTH_PX = VIEW.SHEET_RIGHT - VIEW.SHEET_LEFT - HOUSE_ZONE_PX; // 650.6px
const LINEAR_MID_SLOPE = 23.6; // px/m for [0, FAR_HOG_X]
const FAR_HOG_PX = SHEET.FAR_HOG_X * LINEAR_MID_SLOPE; // 538.08px
const TRANS_LEN_M = VIEW.ONE_TO_ONE_X - SHEET.FAR_HOG_X; // 2.7m
const TRANS_PX = COMPRESSED_WIDTH_PX - FAR_HOG_PX; // 112.52px

// Cubic Hermite interpolation coefficients on [FAR_HOG_X, ONE_TO_ONE_X]
// Matches f(0)=0, f(1)=TRANS_PX, f'(0)=LINEAR_MID_SLOPE*TRANS_LEN_M, f'(1)=VIEW.SCALE_Y*TRANS_LEN_M
function transitionPx(u) {
  const m0 = LINEAR_MID_SLOPE * TRANS_LEN_M;
  const m1 = VIEW.SCALE_Y * TRANS_LEN_M;
  const u2 = u * u;
  const u3 = u2 * u;
  const h01 = -2 * u3 + 3 * u2;
  const h10 = u3 - 2 * u2 + u;
  const h11 = u3 - u2;
  return h01 * TRANS_PX + h10 * m0 + h11 * m1;
}

/** Monotonic C1 broadcast projection: metric X (m) -> screen X (px). */
export function worldToScreenX(wx) {
  if (wx <= SHEET.FAR_HOG_X) {
    return VIEW.SHEET_LEFT + wx * LINEAR_MID_SLOPE;
  }
  if (wx < VIEW.ONE_TO_ONE_X) {
    const u = (wx - SHEET.FAR_HOG_X) / TRANS_LEN_M;
    return VIEW.SHEET_LEFT + FAR_HOG_PX + transitionPx(u);
  }
  return VIEW.SHEET_LEFT + COMPRESSED_WIDTH_PX + (wx - VIEW.ONE_TO_ONE_X) * VIEW.SCALE_Y;
}

/** Exact inverse projection via binary search: screen X (px) -> metric X (m). */
export function screenToWorldX(sx) {
  if (sx <= VIEW.SHEET_LEFT) return 0;
  if (sx >= VIEW.SHEET_RIGHT) return SHEET.BACKBOARD_X;
  const oneToOnePx = VIEW.SHEET_LEFT + COMPRESSED_WIDTH_PX;
  if (sx >= oneToOnePx) {
    return VIEW.ONE_TO_ONE_X + (sx - oneToOnePx) / VIEW.SCALE_Y;
  }
  if (sx <= VIEW.SHEET_LEFT + FAR_HOG_PX) {
    return (sx - VIEW.SHEET_LEFT) / LINEAR_MID_SLOPE;
  }
  let lo = SHEET.FAR_HOG_X;
  let hi = VIEW.ONE_TO_ONE_X;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) * 0.5;
    if (worldToScreenX(mid) < sx) lo = mid;
    else hi = mid;
  }
  return (lo + hi) * 0.5;
}

export function worldToScreenY(wy) {
  return SHEET_CENTER_Y + wy * VIEW.SCALE_Y;
}

export function screenToWorldY(sy) {
  return (sy - SHEET_CENTER_Y) / VIEW.SCALE_Y;
}

export const STONE_SCREEN_R = SHEET.STONE_R * VIEW.SCALE_Y; // ~13.53px (27.1px diameter)

// Seeded PRNG for deterministic procedural pebble & granite mineral textures
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export class CurlingRenderer {
  constructor(canvas, pipCanvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.pipCanvas = pipCanvas;
    this.pipCtx = pipCanvas ? pipCanvas.getContext('2d') : null;

    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = VIEW.W * this.dpr;
    this.canvas.height = VIEW.H * this.dpr;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    if (this.pipCanvas && this.pipCtx) {
      this.pipCanvas.width = 148 * this.dpr;
      this.pipCanvas.height = 148 * this.dpr;
      this.pipCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }

    // Offscreen static arena + pebbled ice base
    this.sheetCache = document.createElement('canvas');
    this.sheetCache.width = VIEW.W;
    this.sheetCache.height = VIEW.H;
    this._bakeStaticSheet();

    // Persistent per-end brush trail layer (ice sheet bounds only)
    this.trailCanvas = document.createElement('canvas');
    this.trailCanvas.width = VIEW.W;
    this.trailCanvas.height = VIEW.H;
    this.trailCtx = this.trailCanvas.getContext('2d');

    // Pre-rendered granite stone body sprites (base + mineral speckles)
    this.stoneSprites = {
      red: this._bakeStoneSprite('red'),
      gold: this._bakeStoneSprite('gold'),
    };

    // Transient VFX pools
    this.particles = [];
    this.shockwaves = [];
    this.shakeTime = 0;
    this.shakeAmp = 0;
    this.broomPhase = 0;
    this.lastTrailStamp = new Map();
    this.callouts = []; // Floating world-space impact/rule callouts
  }

  clearTrails() {
    this.trailCtx.clearRect(0, 0, VIEW.W, VIEW.H);
    this.lastTrailStamp.clear();
    this.particles.length = 0;
    this.shockwaves.length = 0;
    this.callouts.length = 0;
  }

  /** Fade existing trails gently between shots so active shot pops sharply. */
  dimExistingTrails() {
    this.trailCtx.save();
    this.trailCtx.globalCompositeOperation = 'destination-out';
    this.trailCtx.fillStyle = 'rgba(0,0,0,0.42)';
    this.trailCtx.fillRect(VIEW.SHEET_LEFT, VIEW.SHEET_TOP, VIEW.SHEET_RIGHT - VIEW.SHEET_LEFT, SHEET_HEIGHT);
    this.trailCtx.restore();
    this.lastTrailStamp.clear();
  }

  /** Stamp a visible polished ice ribbon + herringbone broom marks directly behind/under brush path. */
  stampSweepTrail(stone, intensity) {
    if (intensity <= 0.05) return;
    const sx = worldToScreenX(stone.x);
    const sy = worldToScreenY(stone.y);
    const speed = Math.hypot(stone.vx, stone.vy);
    const ux = speed > 0.02 ? stone.vx / speed : 1;
    const uy = speed > 0.02 ? stone.vy / speed : 0;
    const nx = -uy;
    const ny = ux;

    const prev = this.lastTrailStamp.get(stone.id);
    const tctx = this.trailCtx;
    tctx.save();
    // Clip to ice interior
    tctx.beginPath();
    tctx.rect(VIEW.SHEET_LEFT, VIEW.SHEET_TOP, VIEW.SHEET_RIGHT - VIEW.SHEET_LEFT, SHEET_HEIGHT);
    tctx.clip();

    // Ribbon width proportional to stone diameter (~1.1x for authentic crisp broom lane)
    const ribbonW = STONE_SCREEN_R * (1.85 + intensity * 0.45);

    if (prev) {
      const dist = Math.hypot(sx - prev.x, sy - prev.y);
      if (dist >= 3.2 && dist < 80) {
        // 1. Subtle cool-blue polished wet-ice wash (never opaque marker cyan!)
        tctx.lineCap = 'round';
        tctx.strokeStyle = `rgba(14, 165, 233, ${0.07 + intensity * 0.07})`;
        tctx.lineWidth = ribbonW * 1.12;
        tctx.beginPath();
        tctx.moveTo(prev.x, prev.y);
        tctx.lineTo(sx, sy);
        tctx.stroke();

        // 2. Crisp mirror-white center gleam where pebble peaks were glazed
        tctx.strokeStyle = `rgba(255, 255, 255, ${0.24 + intensity * 0.22})`;
        tctx.lineWidth = ribbonW * 0.56;
        tctx.beginPath();
        tctx.moveTo(prev.x, prev.y);
        tctx.lineTo(sx, sy);
        tctx.stroke();

        // 3. Diagonal herringbone broom bristle strokes (high contrast in full view & thumbnails)
        const step = 4.6;
        const count = Math.max(1, Math.floor(dist / step));
        for (let k = 0; k < count; k++) {
          const f = k / count;
          const px = prev.x + (sx - prev.x) * f;
          const py = prev.y + (sy - prev.y) * f;
          const tick = Math.floor((prev.acc + f * dist) / step);
          const side = tick % 2 === 0 ? 1 : -1;
          const half = ribbonW * 0.50;

          // Deep glacial-blue bristle groove
          tctx.lineWidth = 1.6;
          tctx.strokeStyle = tick % 2 === 0
            ? `rgba(2, 105, 161, ${0.28 + intensity * 0.22})`
            : `rgba(56, 189, 248, ${0.22 + intensity * 0.20})`;
          tctx.beginPath();
          tctx.moveTo(px - nx * half * 0.9 - ux * 2.5 * side, py - ny * half * 0.9 - uy * 2.5 * side);
          tctx.lineTo(px + nx * half * 0.9 + ux * 2.5 * side, py + ny * half * 0.9 + uy * 2.5 * side);
          tctx.stroke();

          // Bright frost highlight edge beside stroke
          tctx.lineWidth = 1.1;
          tctx.strokeStyle = `rgba(255, 255, 255, ${0.46 + intensity * 0.26})`;
          tctx.beginPath();
          tctx.moveTo(px - nx * half * 0.78 - ux * 2.1 * side + ux * 1.4, py - ny * half * 0.78 - uy * 2.1 * side + uy * 1.4);
          tctx.lineTo(px + nx * half * 0.78 + ux * 2.1 * side + ux * 1.4, py + ny * half * 0.78 + uy * 2.1 * side + uy * 1.4);
          tctx.stroke();
        }
        prev.x = sx;
        prev.y = sy;
        prev.acc += dist;
      }
    } else {
      this.lastTrailStamp.set(stone.id, { x: sx, y: sy, acc: 0 });
    }
    tctx.restore();
  }

  /** Replay a stone's entire brush trail array (used for deterministic shot previews). */
  replayBrushTrail(stone) {
    if (!stone.trail || stone.trail.length < 2) return;
    this.lastTrailStamp.delete(stone.id);
    for (let i = 0; i < stone.trail.length; i++) {
      const pt = stone.trail[i];
      if (pt.sweep > 0.08) {
        const next = stone.trail[Math.min(stone.trail.length - 1, i + 1)];
        const vx = next.x - pt.x;
        const vy = next.y - pt.y;
        this.stampSweepTrail({ id: stone.id, x: pt.x, y: pt.y, vx, vy }, pt.sweep);
      } else {
        this.lastTrailStamp.delete(stone.id);
      }
    }
  }

  emitIceShavings(stone, intensity) {
    if (intensity <= 0.1 || Math.random() > 0.72) return;
    const sx = worldToScreenX(stone.x);
    const sy = worldToScreenY(stone.y);
    const spd = Math.hypot(stone.vx, stone.vy);
    const ux = spd > 0.02 ? stone.vx / spd : 1;
    const uy = spd > 0.02 ? stone.vy / spd : 0;
    const nx = -uy;
    const ny = ux;
    const lead = STONE_SCREEN_R * 1.45;

    const count = intensity > 0.88 ? 4 : 2;
    for (let i = 0; i < count; i++) {
      const side = Math.random() < 0.5 ? -1 : 1;
      const spread = (Math.random() - 0.5) * 14;
      this.particles.push({
        x: sx + ux * lead + nx * spread * 0.6,
        y: sy + uy * lead + ny * spread * 0.6,
        vx: (nx * side * (42 + Math.random() * 58) - ux * (15 + Math.random() * 25)) * (0.7 + intensity * 0.5),
        vy: (ny * side * (42 + Math.random() * 58) - uy * (15 + Math.random() * 25)) * (0.7 + intensity * 0.5),
        life: 0.34 + Math.random() * 0.28,
        maxLife: 0.62,
        size: 1.6 + Math.random() * 2.4,
        color: Math.random() < 0.35 ? '#BAE6FD' : '#FFFFFF',
      });
    }
  }

  emitCollision(ev) {
    const sx = worldToScreenX(ev.x);
    const sy = worldToScreenY(ev.y);
    const strength = Math.min(1.4, Math.max(0.3, ev.impulse / 2.2));

    this.shockwaves.push({
      x: sx,
      y: sy,
      r: STONE_SCREEN_R * 0.4,
      maxR: STONE_SCREEN_R * (2.6 + strength * 2.1),
      life: 0.42,
      maxLife: 0.42,
      color: strength > 0.8 ? '#FEF08A' : '#E0F2FE',
    });
    if (strength > 0.65) {
      this.shockwaves.push({
        x: sx,
        y: sy,
        r: STONE_SCREEN_R * 0.2,
        maxR: STONE_SCREEN_R * (1.8 + strength * 1.4),
        life: 0.28,
        maxLife: 0.28,
        color: '#FFFFFF',
      });
    }

    const chipCount = Math.floor(10 + strength * 16);
    for (let i = 0; i < chipCount; i++) {
      const ang = (Math.PI * 2 * i) / chipCount + (Math.random() - 0.5) * 0.35;
      const spd = (55 + Math.random() * 145) * strength;
      this.particles.push({
        x: sx,
        y: sy,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.28 + Math.random() * 0.26,
        maxLife: 0.54,
        size: 1.8 + Math.random() * 2.6,
        color: i % 3 === 0 ? '#FDE047' : i % 3 === 1 ? '#7DD3FC' : '#FFFFFF',
      });
    }

    this.shakeTime = Math.max(this.shakeTime, 0.14 + strength * 0.09);
    this.shakeAmp = Math.max(this.shakeAmp, Math.min(5, strength * 3.2));
  }

  addWorldCallout(wx, wy, text, tone = 'gold', duration = 1.6) {
    this.callouts.push({
      x: Math.max(VIEW.SHEET_LEFT + 140, Math.min(VIEW.SHEET_RIGHT - 140, worldToScreenX(wx))),
      y: Math.max(VIEW.SHEET_TOP + 34, worldToScreenY(wy) - 42),
      text,
      tone,
      life: duration,
      maxLife: duration,
    });
  }

  stepVfx(dt) {
    this.broomPhase += dt * 22;
    if (this.shakeTime > 0) this.shakeTime = Math.max(0, this.shakeTime - dt);

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.92;
      p.vy *= 0.92;
      p.life -= dt;
      if (p.life <= 0) this.particles.splice(i, 1);
    }

    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const w = this.shockwaves[i];
      w.life -= dt;
      if (w.life <= 0) this.shockwaves.splice(i, 1);
    }

    for (let i = this.callouts.length - 1; i >= 0; i--) {
      const c = this.callouts[i];
      c.life -= dt;
      if (c.life <= 0) this.callouts.splice(i, 1);
    }
  }

  /** Main per-frame draw. */
  render(state) {
    const {
      match,
      stones,
      houseEval,
      phase,
      broomTarget,
      handle,
      aimPreview,
      activeStone,
      sweepIntensity,
      showCaliper,
      motionStreaks,
    } = state;

    const ctx = this.ctx;
    ctx.save();

    if (this.shakeTime > 0) {
      const mag = this.shakeAmp * (this.shakeTime / 0.22);
      ctx.translate((Math.random() - 0.5) * mag * 2, (Math.random() - 0.5) * mag * 2);
    }

    // 1. Cached static rink deck, cedar boards, pebbled ice & house rings
    ctx.drawImage(this.sheetCache, 0, 0);

    // 2. Subtle FGZ highlight overlay when Free Guard Zone is active
    if (isFgzActive(match) && phase !== 'end_summary' && phase !== 'match_over') {
      this._drawFgzOverlay(ctx);
    }

    // 3. Persistent polished brush trails (under stones & brooms)
    ctx.drawImage(this.trailCanvas, 0, 0);

    // 4. Glassy top-ice subtle diagonal overhead specular sheen
    this._drawIceSheen(ctx);

    // 5. Remaining granite stone racks & centered live telemetry pill along lower apron
    this._drawStoneRacks(ctx, match);
    this._drawApronTelemetry(ctx, state);

    // 6. Zone annotation pills above cedar rail
    this._drawZoneLabels(ctx, match);

    // 7. Aim preview arc + Skip's target broom
    if ((phase === 'aim' || phase === 'charging') && aimPreview) {
      this._drawAimOverlay(ctx, match.currentTeam, broomTarget, aimPreview, handle);
    }

    // 8. End-scoring precision caliper ring (behind stone badges)
    if (showCaliper && houseEval && houseEval.team && houseEval.caliperRadius != null) {
      this._drawCaliperRing(ctx, houseEval, stones);
    }

    // 9. Fast-moving stone motion afterimages (great for collision impact frames)
    if (motionStreaks && motionStreaks.length > 0) {
      this._drawMotionStreaks(ctx, motionStreaks);
    }

    // 10. All in-play granite stones
    const scoringMap = new Map();
    if (houseEval && houseEval.scoringStones) {
      houseEval.scoringStones.forEach((entry, idx) => {
        scoringMap.set(entry.stone.id, idx + 1);
      });
    }

    for (const s of stones) {
      if (!s.inPlay) continue;
      this._drawStone(ctx, s, scoringMap.get(s.id) || 0, showCaliper && scoringMap.has(s.id), match.currentTeam);
    }

    // 11. Dual animated sweeping brooms ahead of actively swept stone
    if (activeStone && activeStone.inPlay && activeStone.moving && sweepIntensity > 0.08 && activeStone.x >= SHEET.NEAR_HOG_X) {
      this._drawSweepingBrooms(ctx, activeStone, sweepIntensity);
    }

    // 12. Collision shockwaves & ice-shaving particles
    this._drawVfx(ctx);

    // 13. Floating impact/rule callout tags
    this._drawCallouts(ctx);

    // 14. Active delivery stone preview in Hack before launch
    if (phase === 'aim' || phase === 'charging') {
      const hackStone = {
        team: match.currentTeam,
        x: SHEET.HACK_X,
        y: 0,
        angle: handle > 0 ? -0.35 : 0.35,
        moving: false,
      };
      this._drawStone(ctx, hackStone, 0, false, match.currentTeam, 0.96);
    }

    ctx.restore();

    // 15. Render live House Cam PiP into the bottom dock canvas
    this._renderPip(state, scoringMap);
  }

  _bakeStaticSheet() {
    const ctx = this.sheetCache.getContext('2d');
    const rng = makeRng(20261228);

    // Arena backdrop gradient (deep Nordic slate)
    const bg = ctx.createLinearGradient(0, 0, 0, VIEW.H);
    bg.addColorStop(0, '#09111B');
    bg.addColorStop(0.28, '#101E2E');
    bg.addColorStop(0.70, '#0D1926');
    bg.addColorStop(1, '#080F18');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, VIEW.W, VIEW.H);

    // Subtle stadium ceiling light pools
    const poolLeft = ctx.createRadialGradient(340, 325, 20, 340, 325, 420);
    poolLeft.addColorStop(0, 'rgba(125, 211, 252, 0.08)');
    poolLeft.addColorStop(1, 'rgba(125, 211, 252, 0)');
    ctx.fillStyle = poolLeft;
    ctx.fillRect(0, 0, VIEW.W, VIEW.H);

    const poolHouse = ctx.createRadialGradient(worldToScreenX(SHEET.TEE_X), SHEET_CENTER_Y, 30, worldToScreenX(SHEET.TEE_X), SHEET_CENTER_Y, 360);
    poolHouse.addColorStop(0, 'rgba(224, 242, 254, 0.14)');
    poolHouse.addColorStop(1, 'rgba(224, 242, 254, 0)');
    ctx.fillStyle = poolHouse;
    ctx.fillRect(0, 0, VIEW.W, VIEW.H);

    // Outer recessed rink apron floor
    ctx.fillStyle = 'rgba(15, 27, 42, 0.86)';
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    this._roundRect(ctx, 20, 110, VIEW.W - 40, 434, 14);
    ctx.fill();
    ctx.stroke();

    // Warm cedar sideboards + vertical wood grain
    const bx = VIEW.SHEET_LEFT - 14;
    const by = VIEW.SHEET_TOP - 16;
    const bw = VIEW.SHEET_RIGHT - VIEW.SHEET_LEFT + 28;
    const bh = SHEET_HEIGHT + 32;

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 8;
    const wood = ctx.createLinearGradient(0, by, 0, by + bh);
    wood.addColorStop(0, '#96633B');
    wood.addColorStop(0.06, '#6E4424');
    wood.addColorStop(0.5, '#5C381C');
    wood.addColorStop(0.94, '#6E4424');
    wood.addColorStop(1, '#472912');
    ctx.fillStyle = wood;
    this._roundRect(ctx, bx, by, bw, bh, 9);
    ctx.fill();
    ctx.restore();

    // Brushed brass outer trim rail
    ctx.strokeStyle = '#C9A45C';
    ctx.lineWidth = 2;
    this._roundRect(ctx, bx + 1, by + 1, bw - 2, bh - 2, 8);
    ctx.stroke();

    // Subtle wood grain lines on top & bottom rails
    ctx.strokeStyle = 'rgba(255, 224, 180, 0.08)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      ctx.moveTo(bx + 10, by + 3 + i * 2.2);
      ctx.lineTo(bx + bw - 10, by + 3 + i * 2.2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(bx + 10, VIEW.SHEET_BOTTOM + 2.5 + i * 2.2);
      ctx.lineTo(bx + bw - 10, VIEW.SHEET_BOTTOM + 2.5 + i * 2.2);
      ctx.stroke();
    }

    // Ice sheet base gradient (glacial cool white-blue)
    const iceW = VIEW.SHEET_RIGHT - VIEW.SHEET_LEFT;
    ctx.save();
    ctx.beginPath();
    ctx.rect(VIEW.SHEET_LEFT, VIEW.SHEET_TOP, iceW, SHEET_HEIGHT);
    ctx.clip();

    const iceGrad = ctx.createLinearGradient(VIEW.SHEET_LEFT, VIEW.SHEET_TOP, VIEW.SHEET_LEFT, VIEW.SHEET_BOTTOM);
    iceGrad.addColorStop(0, '#CFE2EE');
    iceGrad.addColorStop(0.14, '#E4F1F8');
    iceGrad.addColorStop(0.5, '#F0F7FB');
    iceGrad.addColorStop(0.86, '#E2EFF6');
    iceGrad.addColorStop(1, '#CADEEB');
    ctx.fillStyle = iceGrad;
    ctx.fillRect(VIEW.SHEET_LEFT, VIEW.SHEET_TOP, iceW, SHEET_HEIGHT);

    // Subtle horizontal overhead light lanes along the sheet
    for (let lane = 0; lane < 3; lane++) {
      const ly = VIEW.SHEET_TOP + SHEET_HEIGHT * (0.22 + lane * 0.28);
      const laneGrad = ctx.createLinearGradient(0, ly - 32, 0, ly + 32);
      laneGrad.addColorStop(0, 'rgba(255,255,255,0)');
      laneGrad.addColorStop(0.5, lane === 1 ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.09)');
      laneGrad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = laneGrad;
      ctx.fillRect(VIEW.SHEET_LEFT, ly - 32, iceW, 64);
    }

    // Procedural pebbled ice droplets (fine sparkling micro-dots)
    for (let i = 0; i < 4800; i++) {
      const px = VIEW.SHEET_LEFT + rng() * iceW;
      const py = VIEW.SHEET_TOP + rng() * SHEET_HEIGHT;
      const rad = 0.55 + rng() * 0.95;
      if (rng() < 0.55) {
        ctx.fillStyle = `rgba(255,255,255,${0.18 + rng() * 0.28})`;
      } else {
        ctx.fillStyle = `rgba(120,162,190,${0.06 + rng() * 0.11})`;
      }
      ctx.beginPath();
      ctx.arc(px, py, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    // Faint longitudinal ice scraper sheen lines
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 18; i++) {
      const ly = VIEW.SHEET_TOP + 12 + rng() * (SHEET_HEIGHT - 24);
      ctx.beginPath();
      ctx.moveTo(VIEW.SHEET_LEFT, ly);
      ctx.lineTo(VIEW.SHEET_RIGHT, ly);
      ctx.stroke();
    }

    // Under-ice painted House rings (12ft cobalt blue, 8ft frost white, 4ft coral red, button white)
    this._drawHouseRings(ctx, worldToScreenX(SHEET.TEE_X), SHEET_CENTER_Y, VIEW.SCALE_Y);

    // Subtle under-ice center line & tee/back/hog lines
    const nearHogX = worldToScreenX(SHEET.NEAR_HOG_X);
    const farHogX = worldToScreenX(SHEET.FAR_HOG_X);
    const teeX = worldToScreenX(SHEET.TEE_X);
    const backX = worldToScreenX(SHEET.BACK_LINE_X);
    const hackX = worldToScreenX(SHEET.HACK_X);

    // Center line
    ctx.strokeStyle = 'rgba(30, 58, 95, 0.45)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(hackX, SHEET_CENTER_Y);
    ctx.lineTo(backX, SHEET_CENTER_Y);
    ctx.stroke();

    // Tee line
    ctx.strokeStyle = 'rgba(30, 58, 95, 0.55)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(teeX, VIEW.SHEET_TOP);
    ctx.lineTo(teeX, VIEW.SHEET_BOTTOM);
    ctx.stroke();

    // Back line
    ctx.strokeStyle = 'rgba(30, 58, 95, 0.65)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(backX, VIEW.SHEET_TOP);
    ctx.lineTo(backX, VIEW.SHEET_BOTTOM);
    ctx.stroke();

    // Near & Far Hog Lines (bold crimson painted lines)
    [nearHogX, farHogX].forEach((hx) => {
      ctx.fillStyle = 'rgba(184, 51, 51, 0.86)';
      ctx.fillRect(hx - 4.5, VIEW.SHEET_TOP, 9, SHEET_HEIGHT);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.fillRect(hx - 1, VIEW.SHEET_TOP, 2, SHEET_HEIGHT);
    });

    // Subtle ice watermark branding between Near Hog & Far Hog
    ctx.save();
    ctx.translate((nearHogX + farHogX) * 0.5, SHEET_CENTER_Y);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 22px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = 'rgba(30, 64, 102, 0.085)';
    ctx.fillText('PEBBLE  &  GRANITE', 0, -4);
    ctx.font = '600 10px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = 'rgba(30, 64, 102, 0.085)';
    ctx.fillText('NORDIC CURLING ARENA  ·  SHEET A', 0, 18);
    ctx.restore();

    // On-ice vertical micro-labels inside edge margin
    ctx.save();
    ctx.font = '700 9px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = 'rgba(130, 32, 32, 0.62)';
    ctx.textAlign = 'center';
    ctx.translate(nearHogX + 12, VIEW.SHEET_TOP + 34);
    ctx.rotate(Math.PI / 2);
    ctx.fillText('HOG', 0, 0);
    ctx.restore();

    ctx.save();
    ctx.font = '700 9px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = 'rgba(130, 32, 32, 0.62)';
    ctx.textAlign = 'center';
    ctx.translate(farHogX - 11, VIEW.SHEET_TOP + 34);
    ctx.rotate(Math.PI / 2);
    ctx.fillText('HOG LINE', 0, 0);
    ctx.restore();

    ctx.save();
    ctx.font = '700 9px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = 'rgba(30, 58, 95, 0.56)';
    ctx.textAlign = 'center';
    ctx.translate(backX + 11, VIEW.SHEET_TOP + 38);
    ctx.rotate(Math.PI / 2);
    ctx.fillText('BACK LINE', 0, 0);
    ctx.restore();

    // Delivery Hack & foothold box on the left
    ctx.fillStyle = 'rgba(30, 58, 95, 0.14)';
    ctx.fillRect(hackX - 16, SHEET_CENTER_Y - 24, 30, 48);
    ctx.strokeStyle = 'rgba(30, 58, 95, 0.45)';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(hackX - 16, SHEET_CENTER_Y - 24, 30, 48);
    // Rubber footholds
    ctx.fillStyle = '#1E293B';
    ctx.fillRect(hackX - 10, SHEET_CENTER_Y - 14, 9, 10);
    ctx.fillRect(hackX - 10, SHEET_CENTER_Y + 4, 9, 10);

    // Subtle distance scale ticks along top inside ice edge (in meters)
    ctx.fillStyle = 'rgba(30, 58, 95, 0.25)';
    for (let x = 26; x <= 31; x += 1) {
      const sx = worldToScreenX(x);
      ctx.fillRect(sx - 0.5, VIEW.SHEET_TOP, 1, 7);
      ctx.fillRect(sx - 0.5, VIEW.SHEET_BOTTOM - 7, 1, 7);
    }

    // Inner ambient board shadow framing the ice sheet
    const topSh = ctx.createLinearGradient(0, VIEW.SHEET_TOP, 0, VIEW.SHEET_TOP + 16);
    topSh.addColorStop(0, 'rgba(15, 23, 42, 0.28)');
    topSh.addColorStop(1, 'rgba(15, 23, 42, 0)');
    ctx.fillStyle = topSh;
    ctx.fillRect(VIEW.SHEET_LEFT, VIEW.SHEET_TOP, iceW, 16);

    const botSh = ctx.createLinearGradient(0, VIEW.SHEET_BOTTOM - 16, 0, VIEW.SHEET_BOTTOM);
    botSh.addColorStop(0, 'rgba(15, 23, 42, 0)');
    botSh.addColorStop(1, 'rgba(15, 23, 42, 0.28)');
    ctx.fillStyle = botSh;
    ctx.fillRect(VIEW.SHEET_LEFT, VIEW.SHEET_BOTTOM - 16, iceW, 16);

    const leftSh = ctx.createLinearGradient(VIEW.SHEET_LEFT, 0, VIEW.SHEET_LEFT + 14, 0);
    leftSh.addColorStop(0, 'rgba(15, 23, 42, 0.22)');
    leftSh.addColorStop(1, 'rgba(15, 23, 42, 0)');
    ctx.fillStyle = leftSh;
    ctx.fillRect(VIEW.SHEET_LEFT, VIEW.SHEET_TOP, 14, SHEET_HEIGHT);

    const rightSh = ctx.createLinearGradient(VIEW.SHEET_RIGHT - 14, 0, VIEW.SHEET_RIGHT, 0);
    rightSh.addColorStop(0, 'rgba(15, 23, 42, 0)');
    rightSh.addColorStop(1, 'rgba(15, 23, 42, 0.25)');
    ctx.fillStyle = rightSh;
    ctx.fillRect(VIEW.SHEET_RIGHT - 14, VIEW.SHEET_TOP, 14, SHEET_HEIGHT);

    ctx.restore();
  }

  _drawHouseRings(ctx, cx, cy, scale) {
    // Subtle translucent white backing ring edge
    const rings = [
      { r: SHEET.HOUSE_R12 * scale, fill: '#1D5696', stroke: 'rgba(15, 40, 74, 0.65)' },
      { r: SHEET.HOUSE_R8 * scale, fill: '#F0F7FC', stroke: 'rgba(29, 86, 150, 0.28)' },
      { r: SHEET.HOUSE_R4 * scale, fill: '#C93B3B', stroke: 'rgba(130, 28, 28, 0.35)' },
      { r: SHEET.BUTTON_R * scale, fill: '#FFFFFF', stroke: 'rgba(100, 116, 139, 0.45)' },
    ];
    for (const ring of rings) {
      ctx.beginPath();
      ctx.arc(cx, cy, ring.r, 0, Math.PI * 2);
      ctx.fillStyle = ring.fill;
      ctx.fill();
      ctx.strokeStyle = ring.stroke;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
    // Delicate gold crosshair at button center
    ctx.strokeStyle = 'rgba(201, 164, 92, 0.72)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - 10, cy);
    ctx.lineTo(cx + 10, cy);
    ctx.moveTo(cx, cy - 10);
    ctx.lineTo(cx, cy + 10);
    ctx.stroke();

    // Small crisp ring radius labels inside house top edge (12' / 8' / 4')
    ctx.font = `700 ${Math.max(8, Math.round(scale * 0.12))}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,255,255,0.52)';
    ctx.fillText('12', cx, cy - SHEET.HOUSE_R12 * scale + scale * 0.25);
    ctx.fillStyle = 'rgba(29,86,150,0.45)';
    ctx.fillText('8', cx, cy - SHEET.HOUSE_R8 * scale + scale * 0.25);
    ctx.fillStyle = 'rgba(255,255,255,0.58)';
    ctx.fillText('4', cx, cy - SHEET.HOUSE_R4 * scale + scale * 0.22);
  }

  _drawFgzOverlay(ctx) {
    const x1 = worldToScreenX(SHEET.FAR_HOG_X) + 5;
    const x2 = worldToScreenX(SHEET.TEE_X);
    const cx = worldToScreenX(SHEET.TEE_X);
    const r12 = SHEET.HOUSE_R12 * VIEW.SCALE_Y;

    ctx.save();
    ctx.beginPath();
    ctx.rect(x1, VIEW.SHEET_TOP + 2, x2 - x1, SHEET_HEIGHT - 4);
    // Punch out the 12ft house semicircle
    ctx.arc(cx, SHEET_CENTER_Y, r12, Math.PI * 0.5, Math.PI * 1.5, false);
    ctx.closePath();
    ctx.fillStyle = 'rgba(250, 204, 21, 0.065)';
    ctx.fill();

    // Delicate dashed FGZ border on far hog->tee front edge
    ctx.setLineDash([7, 6]);
    ctx.strokeStyle = 'rgba(217, 119, 6, 0.42)';
    ctx.lineWidth = 1.6;
    ctx.strokeRect(x1 + 1, VIEW.SHEET_TOP + 3, x2 - x1 - 2, SHEET_HEIGHT - 6);
    ctx.restore();
  }

  _drawIceSheen(ctx) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(VIEW.SHEET_LEFT, VIEW.SHEET_TOP, VIEW.SHEET_RIGHT - VIEW.SHEET_LEFT, SHEET_HEIGHT);
    ctx.clip();
    const sheen = ctx.createLinearGradient(200, VIEW.SHEET_TOP, 960, VIEW.SHEET_BOTTOM);
    sheen.addColorStop(0, 'rgba(255,255,255,0.0)');
    sheen.addColorStop(0.35, 'rgba(255,255,255,0.065)');
    sheen.addColorStop(0.5, 'rgba(255,255,255,0.02)');
    sheen.addColorStop(0.75, 'rgba(186,230,253,0.055)');
    sheen.addColorStop(1, 'rgba(255,255,255,0.0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(VIEW.SHEET_LEFT, VIEW.SHEET_TOP, VIEW.SHEET_RIGHT - VIEW.SHEET_LEFT, SHEET_HEIGHT);
    ctx.restore();
  }

  _drawZoneLabels(ctx, match) {
    ctx.save();
    ctx.font = '700 10px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const labels = [
      { x: (worldToScreenX(SHEET.HACK_X) + worldToScreenX(SHEET.NEAR_HOG_X)) * 0.5, text: 'DELIVERY' },
      { x: (worldToScreenX(SHEET.NEAR_HOG_X) + worldToScreenX(SHEET.FAR_HOG_X)) * 0.5, text: 'FREE RUN & SWEEP ZONE' },
      { x: (worldToScreenX(SHEET.FAR_HOG_X) + worldToScreenX(SHEET.TEE_X - SHEET.HOUSE_R12)) * 0.5, text: isFgzActive(match) ? 'GUARD ZONE (PROTECTED)' : 'GUARD ZONE' },
      { x: worldToScreenX(SHEET.TEE_X), text: 'THE HOUSE  ·  12 FT' },
    ];

    const y = 97;
    for (const l of labels) {
      const isFgzHighlight = l.text.includes('PROTECTED');
      ctx.fillStyle = isFgzHighlight ? '#FBBF24' : 'rgba(186, 206, 228, 0.64)';
      ctx.fillText(l.text, l.x, y);
    }

    // Subtle bracket ticks aligning with hog lines & tee
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    [SHEET.NEAR_HOG_X, SHEET.FAR_HOG_X, SHEET.TEE_X].forEach((wx) => {
      const sx = worldToScreenX(wx);
      ctx.beginPath();
      ctx.moveTo(sx, 104);
      ctx.lineTo(sx, 114);
      ctx.stroke();
    });
    ctx.restore();
  }

  _drawStoneRacks(ctx, match) {
    const drawTeamRack = (team, startX, countLeft, maxCount) => {
      const meta = TEAM_META[team];
      const y = 577;
      const spacing = 27;
      const totalW = maxCount * spacing + 114;

      // Dark recessed rack plate
      ctx.fillStyle = 'rgba(12, 22, 36, 0.85)';
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.lineWidth = 1;
      this._roundRect(ctx, startX, y - 16, totalW, 32, 8);
      ctx.fill();
      ctx.stroke();

      // Team chip label
      ctx.fillStyle = meta.color;
      ctx.beginPath();
      ctx.arc(startX + 16, y, 5, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = '700 10.5px ui-sans-serif, system-ui, sans-serif';
      ctx.fillStyle = '#E2E8F0';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${meta.short}  (${countLeft}/${maxCount})`, startX + 27, y + 0.5);

      for (let i = 0; i < maxCount; i++) {
        const cx = startX + 112 + i * spacing;
        if (i < countLeft) {
          ctx.drawImage(this.stoneSprites[team], cx - 10, y - 10, 20, 20);
        } else {
          ctx.beginPath();
          ctx.arc(cx, y, 8, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
      }
    };

    drawTeamRack('red', 40, match.stonesLeft.red, match.stonesPerTeam);
    const goldWidth = match.stonesPerTeam * 27 + 114;
    drawTeamRack('gold', VIEW.W - 40 - goldWidth, match.stonesLeft.gold, match.stonesPerTeam);
  }

  _drawApronTelemetry(ctx, state) {
    const { phase, sweepIntensity, handle, houseEval } = state;
    let text = 'PEBBLE & GRANITE  ·  SHEET A  ·  12FT HOUSE';
    let accent = '#94a3b8';
    if (phase === 'sliding' && sweepIntensity > 0.15) {
      const dragCut = Math.round(PHYSICS.SWEEP_DRAG_REDUCTION * sweepIntensity * 100);
      const curlCut = Math.round(PHYSICS.SWEEP_CURL_REDUCTION * sweepIntensity * 100);
      text = `ACTIVE SWEEP  ·  DRAG −${dragCut}%  ·  CURL −${curlCut}%`;
      accent = '#38bdf8';
    } else if (phase === 'aim' || phase === 'charging') {
      text = handle > 0 ? 'HANDLE: ↻ IN-TURN CW (CURLS RIGHT)' : 'HANDLE: ↺ OUT-TURN CCW (CURLS LEFT)';
      accent = '#cbd5e1';
    } else if (phase === 'end_summary' && houseEval && houseEval.caliperRadius != null) {
      text = `OFFICIAL CALIPER  ·  CUTOFF ${Math.round(houseEval.caliperRadius * 100)} CM`;
      accent = '#fde047';
    }
    ctx.save();
    const w = 360;
    const x = (VIEW.W - w) * 0.5;
    const y = 577;
    ctx.fillStyle = 'rgba(12, 22, 36, 0.85)';
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    this._roundRect(ctx, x, y - 16, w, 32, 8);
    ctx.fill();
    ctx.stroke();

    ctx.font = '700 10.5px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillStyle = accent;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, VIEW.W * 0.5, y + 0.5);
    ctx.restore();
  }

  _bakeStoneSprite(team) {
    const size = 96;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    const cx = size / 2;
    const cy = size / 2;
    const r = 40;
    const meta = TEAM_META[team];
    const rng = makeRng(team === 'red' ? 7711 : 9933);

    // Outer dark granite body
    const bodyGrad = ctx.createRadialGradient(cx - 10, cy - 12, 4, cx, cy, r);
    bodyGrad.addColorStop(0, '#728094');
    bodyGrad.addColorStop(0.68, '#444E5C');
    bodyGrad.addColorStop(1, '#232B36');
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = bodyGrad;
    ctx.fill();

    // Granite mineral speckles clipped to stone body
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r - 2, 0, Math.PI * 2);
    ctx.clip();
    for (let i = 0; i < 160; i++) {
      const ang = rng() * Math.PI * 2;
      const rr = Math.sqrt(rng()) * (r - 2);
      ctx.fillStyle = rng() < 0.5 ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.34)';
      ctx.beginPath();
      ctx.arc(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr, 0.8 + rng() * 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Polished lighter striking band
    ctx.beginPath();
    ctx.arc(cx, cy, r - 3, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.42)';
    ctx.lineWidth = 4.5;
    ctx.stroke();

    // Crisp outer rim separation (so red never blends on red 4ft ring!)
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = team === 'red' ? '#FFF1F0' : '#1E1A0C';
    ctx.lineWidth = 2.6;
    ctx.stroke();

    // Inner team-colored bevel collar
    const collarGrad = ctx.createRadialGradient(cx - 5, cy - 6, 2, cx, cy, r * 0.66);
    collarGrad.addColorStop(0, team === 'red' ? '#FF6B5E' : '#FDE047');
    collarGrad.addColorStop(0.55, meta.color);
    collarGrad.addColorStop(1, meta.dark);
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.62, 0, Math.PI * 2);
    ctx.fillStyle = collarGrad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Top-left glossy highlight arc
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.84, Math.PI * 1.12, Math.PI * 1.56);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.48)';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.stroke();

    return c;
  }

  _drawStone(ctx, stone, scoreRank, highlightScore, _activeTeam, alpha = 1, customScale = null) {
    const sx = customScale ? customScale.sx : worldToScreenX(stone.x);
    const sy = customScale ? customScale.sy : worldToScreenY(stone.y);
    const r = customScale ? customScale.r : STONE_SCREEN_R;
    const meta = TEAM_META[stone.team];

    ctx.save();
    ctx.globalAlpha = alpha;

    // Breathing scoring halo for stones currently counting points
    if (scoreRank > 0) {
      const pulse = 0.55 + 0.45 * Math.sin(this.broomPhase * 0.25);
      ctx.beginPath();
      ctx.arc(sx, sy, r + (highlightScore ? 6.5 : 4.5), 0, Math.PI * 2);
      ctx.strokeStyle = highlightScore
        ? `rgba(250, 204, 21, ${0.72 + pulse * 0.28})`
        : stone.team === 'red'
          ? `rgba(248, 113, 113, ${0.55 + pulse * 0.3})`
          : `rgba(250, 204, 21, ${0.62 + pulse * 0.3})`;
      ctx.lineWidth = highlightScore ? 3 : 2;
      ctx.stroke();
    }

    // Soft grounded drop shadow
    ctx.beginPath();
    ctx.arc(sx + r * 0.16, sy + r * 0.22, r * 1.03, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.34)';
    ctx.fill();

    // Granite body sprite
    ctx.drawImage(this.stoneSprites[stone.team], sx - r * 1.2, sy - r * 1.2, r * 2.4, r * 2.4);

    // Rotating handle bar (shows real curling spin on ice!)
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(stone.angle || 0);
    // Handle shadow
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    this._roundRect(ctx, -r * 0.18 + 1, -r * 0.46 + 1.4, r * 0.36, r * 0.92, r * 0.18);
    ctx.fill();
    // Handle top
    ctx.fillStyle = meta.rim;
    this._roundRect(ctx, -r * 0.16, -r * 0.45, r * 0.32, r * 0.90, r * 0.16);
    ctx.fill();
    ctx.fillStyle = meta.dark;
    this._roundRect(ctx, -r * 0.10, -r * 0.36, r * 0.20, r * 0.72, r * 0.10);
    ctx.fill();
    // Handle front knob dot (tracks rotation clearly)
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(0, -r * 0.24, Math.max(1.4, r * 0.10), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Score rank badge (+1, +2) during end scoring or small live rank pip
    if (scoreRank > 0 && (!customScale || highlightScore)) {
      const bx = sx + r * 0.78;
      const by = sy - r * 0.78;
      const br = highlightScore ? Math.max(9, r * 0.62) : Math.max(6.5, r * 0.42);
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fillStyle = highlightScore ? '#0F172A' : meta.color;
      ctx.fill();
      ctx.strokeStyle = highlightScore ? '#FACC15' : '#FFFFFF';
      ctx.lineWidth = highlightScore ? 1.8 : 1.2;
      ctx.stroke();

      ctx.font = `800 ${Math.round(br * 1.12)}px ui-sans-serif, system-ui, sans-serif`;
      ctx.fillStyle = highlightScore ? '#FDE047' : '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(highlightScore ? `+${scoreRank}` : `${scoreRank}`, bx, by + 0.5);
    }

    ctx.restore();
  }

  _drawAimOverlay(ctx, team, broomTarget, aimPreview, handle) {
    const meta = TEAM_META[team];
    const pts = aimPreview.points;
    if (pts.length > 1) {
      ctx.save();
      ctx.setLineDash([7, 7]);
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = team === 'red' ? 'rgba(224, 58, 47, 0.85)' : 'rgba(217, 119, 6, 0.88)';
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const sx = worldToScreenX(p.x);
        const sy = worldToScreenY(p.y);
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.stroke();

      // Post-collision deflection preview
      if (aimPreview.postPoints && aimPreview.postPoints.length > 1) {
        ctx.setLineDash([3, 5]);
        ctx.lineWidth = 1.9;
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
        ctx.beginPath();
        aimPreview.postPoints.forEach((p, idx) => {
          const sx = worldToScreenX(p.x);
          const sy = worldToScreenY(p.y);
          if (idx === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.stroke();
      }
      ctx.restore();

      // Ghost stone at predicted resting spot (or impact point)
      const ghost = aimPreview.collision || aimPreview.rest;
      if (ghost) {
        const gx = worldToScreenX(ghost.x);
        const gy = worldToScreenY(ghost.y);
        ctx.save();
        ctx.beginPath();
        ctx.arc(gx, gy, STONE_SCREEN_R, 0, Math.PI * 2);
        ctx.fillStyle = aimPreview.collision ? 'rgba(250, 204, 21, 0.25)' : 'rgba(255, 255, 255, 0.22)';
        ctx.fill();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = aimPreview.collision ? '#F59E0B' : meta.color;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }
    }

    // Curl direction indicator arc near delivery chute
    const indX = worldToScreenX(11.5);
    const indY = worldToScreenY(handle > 0 ? 0.58 : -0.58);
    ctx.save();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    this._roundRect(ctx, indX - 42, indY - 11, 84, 22, 11);
    ctx.fill();
    ctx.font = '700 10px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = '#F8FAFC';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(handle > 0 ? '↻ IN-TURN CW' : '↺ OUT-TURN CCW', indX, indY + 0.5);
    ctx.restore();

    // Skip's target broom marker on the ice
    if (broomTarget) {
      const bx = worldToScreenX(broomTarget.x);
      const by = worldToScreenY(broomTarget.y);
      ctx.save();
      // Pulsing ground target reticle
      ctx.beginPath();
      ctx.arc(bx, by, 14, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.52)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(bx, by, 4, 0, Math.PI * 2);
      ctx.fillStyle = meta.color;
      ctx.fill();

      // Broom brush pad icon (tilted cleanly next to target point)
      ctx.translate(bx, by);
      ctx.rotate(-0.42);
      ctx.fillStyle = '#0F172A';
      this._roundRect(ctx, -11, -4, 22, 8, 3);
      ctx.fill();
      ctx.fillStyle = meta.color;
      this._roundRect(ctx, -9, -2.5, 18, 5, 2);
      ctx.fill();
      // Broom shaft sticking up-right
      ctx.strokeStyle = '#1E293B';
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -28);
      ctx.stroke();
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(-0.5, -2);
      ctx.lineTo(-0.5, -26);
      ctx.stroke();
      ctx.restore();
    }
  }

  _drawSweepingBrooms(ctx, stone, intensity) {
    const sx = worldToScreenX(stone.x);
    const sy = worldToScreenY(stone.y);
    const spd = Math.hypot(stone.vx, stone.vy);
    const ux = spd > 0.02 ? stone.vx / spd : 1;
    const uy = spd > 0.02 ? stone.vy / spd : 0;
    const nx = -uy;
    const ny = ux;
    const meta = TEAM_META[stone.team];
    const lead = STONE_SCREEN_R + 15;

    // Draw two opposing carbon-fiber curling brooms sweeping furiously ahead of the stone
    [-1, 1].forEach((side, idx) => {
      const osc = Math.sin(this.broomPhase * (0.95 + intensity * 0.45) + idx * Math.PI);
      const bx = sx + ux * (lead + idx * 14) + nx * (side * 12 + osc * 8);
      const by = sy + uy * (lead + idx * 14) + ny * (side * 12 + osc * 8);

      ctx.save();
      ctx.translate(bx, by);
      const travelAng = Math.atan2(uy, ux);
      ctx.rotate(travelAng + Math.PI * 0.5);

      // Motion blur glow behind active broom head
      ctx.fillStyle = `rgba(186, 230, 253, ${0.34 + intensity * 0.34})`;
      this._roundRect(ctx, -18, -6.5, 36, 13, 6);
      ctx.fill();

      // Broom pad head
      ctx.fillStyle = '#0F172A';
      this._roundRect(ctx, -13, -4.2, 26, 8.4, 2.8);
      ctx.fill();
      ctx.fillStyle = meta.color;
      this._roundRect(ctx, -11, -2.5, 22, 5, 2);
      ctx.fill();

      // Carbon fiber shaft angling cleanly outward toward sweeper side
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(side * 22, side * 42);
      ctx.stroke();

      ctx.strokeStyle = '#F1F5F9';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(side * 20, side * 38);
      ctx.stroke();

      ctx.restore();
    });

    // Subtle "SWEEPING!" badge near stone when actively scrubbing hard
    if (intensity > 0.72) {
      ctx.save();
      const lx = Math.max(VIEW.SHEET_LEFT + 70, Math.min(VIEW.SHEET_RIGHT - 70, sx - ux * 16));
      const ly = Math.max(VIEW.SHEET_TOP + 22, sy - STONE_SCREEN_R - 20);
      ctx.fillStyle = 'rgba(14, 116, 168, 0.90)';
      this._roundRect(ctx, lx - 48, ly - 10, 96, 20, 10);
      ctx.fill();
      ctx.strokeStyle = '#7DD3FC';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.font = '800 9.5px ui-sans-serif, system-ui, sans-serif';
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(intensity > 0.9 ? 'HURRY HARD!' : 'SWEEPING', lx, ly + 0.5);
      ctx.restore();
    }
  }

  _drawCaliperRing(ctx, houseEval, stones = []) {
    const cx = worldToScreenX(SHEET.TEE_X);
    const cy = SHEET_CENTER_Y;
    const r = Math.min(SHEET.HOUSE_R12 * VIEW.SCALE_Y + STONE_SCREEN_R, houseEval.caliperRadius * VIEW.SCALE_Y);
    const meta = TEAM_META[houseEval.team];

    ctx.save();
    // Soft highlight fill inside scoring caliper radius
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = houseEval.team === 'red' ? 'rgba(224, 58, 47, 0.14)' : 'rgba(242, 183, 29, 0.16)';
    ctx.fill();

    // Precision dashed caliper circumference
    ctx.setLineDash([8, 5]);
    ctx.strokeStyle = '#FACC15';
    ctx.lineWidth = 2.6;
    ctx.stroke();
    ctx.setLineDash([]);

    // Pick the cleanest unobstructed arm angle away from in-house stones
    const stoneAngles = stones
      .filter((s) => s.inPlay && isInHouse(s))
      .map((s) => Math.atan2(worldToScreenY(s.y) - cy, worldToScreenX(s.x) - cx));
    let bestAng = -Math.PI * 0.25;
    let bestClear = -1;
    for (let k = 0; k < 24; k++) {
      const cand = -Math.PI + (k * Math.PI * 2) / 24;
      let minDiff = Math.PI;
      for (const sa of stoneAngles) {
        const d = Math.abs(Math.atan2(Math.sin(cand - sa), Math.cos(cand - sa)));
        if (d < minDiff) minDiff = d;
      }
      if (minDiff > bestClear) {
        bestClear = minDiff;
        bestAng = cand;
      }
    }

    const ex = cx + Math.cos(bestAng) * r;
    const ey = cy + Math.sin(bestAng) * r;
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    ctx.strokeStyle = '#FACC15';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    // Caliper distance readout pill anchored clearly outside the ring edge along bestAng
    const distCm = Math.round(houseEval.caliperRadius * 100);
    const pillR = r + 26;
    const lx = cx + Math.cos(bestAng) * pillR;
    const ly = Math.max(VIEW.SHEET_TOP + 22, Math.min(VIEW.SHEET_BOTTOM - 46, cy + Math.sin(bestAng) * pillR));
    ctx.fillStyle = 'rgba(15, 23, 42, 0.94)';
    this._roundRect(ctx, lx - 52, ly - 10, 104, 20, 10);
    ctx.fill();
    ctx.strokeStyle = '#FACC15';
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.font = '800 9.5px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = '#FDE047';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`CALIPER ${distCm}cm`, lx, ly + 0.5);

    // Clear summary pill under house
    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    this._roundRect(ctx, cx - 90, VIEW.SHEET_BOTTOM - 32, 180, 24, 12);
    ctx.fill();
    ctx.strokeStyle = meta.color;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.font = '800 10.5px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(`${meta.name} SCORES +${houseEval.points}`, cx, VIEW.SHEET_BOTTOM - 20);
    ctx.restore();
  }

  _drawMotionStreaks(ctx, streaks) {
    ctx.save();
    for (const st of streaks) {
      const x1 = worldToScreenX(st.fromX);
      const y1 = worldToScreenY(st.fromY);
      const x2 = worldToScreenX(st.toX);
      const y2 = worldToScreenY(st.toY);
      const grad = ctx.createLinearGradient(x1, y1, x2, y2);
      const col = st.team === 'red' ? '224,58,47' : '242,183,29';
      grad.addColorStop(0, `rgba(${col}, 0)`);
      grad.addColorStop(1, `rgba(${col}, 0.45)`);
      ctx.strokeStyle = grad;
      ctx.lineWidth = STONE_SCREEN_R * 1.65;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawVfx(ctx) {
    // Shockwave rings
    for (const w of this.shockwaves) {
      const t = 1 - w.life / w.maxLife;
      const rad = w.r + (w.maxR - w.r) * (1 - (1 - t) * (1 - t));
      ctx.save();
      ctx.beginPath();
      ctx.arc(w.x, w.y, rad, 0, Math.PI * 2);
      ctx.strokeStyle = w.color;
      ctx.globalAlpha = Math.max(0, 1 - t);
      ctx.lineWidth = 3.6 * (1 - t) + 0.8;
      ctx.stroke();
      ctx.restore();
    }

    // Ice shavings & collision sparks
    for (const p of this.particles) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  _drawCallouts(ctx) {
    for (const c of this.callouts) {
      const t = 1 - c.life / c.maxLife;
      const alpha = c.maxLife >= 50 ? 1 : t < 0.15 ? t / 0.15 : t > 0.78 ? (1 - t) / 0.22 : 1;
      const y = c.maxLife >= 50 ? c.y : c.y - t * 14;
      ctx.save();
      ctx.globalAlpha = Math.max(0, alpha);
      ctx.font = '800 12px ui-sans-serif, system-ui, sans-serif';
      const w = Math.max(120, ctx.measureText(c.text).width + 30);
      ctx.fillStyle = c.tone === 'alert' ? 'rgba(153, 27, 27, 0.94)' : 'rgba(15, 23, 42, 0.92)';
      this._roundRect(ctx, c.x - w / 2, y - 14, w, 28, 14);
      ctx.fill();
      ctx.strokeStyle = c.tone === 'alert' ? '#FCA5A5' : '#FACC15';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.fillStyle = c.tone === 'alert' ? '#FEE2E2' : '#FEF08A';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(c.text, c.x, y + 0.5);
      ctx.restore();
    }
  }

  _renderPip(state, scoringMap) {
    const pctx = this.pipCtx;
    if (!pctx) return;
    const size = 148;
    const cx = size / 2;
    const cy = size / 2;
    const scale = 33.5; // Show full 12ft house comfortably zoomed in 148x148

    pctx.save();
    pctx.fillStyle = '#DCEBF4';
    pctx.fillRect(0, 0, size, size);

    // Subtle house rings
    this._drawHouseRings(pctx, cx, cy, scale);

    // Center & tee lines
    pctx.strokeStyle = 'rgba(30, 58, 95, 0.4)';
    pctx.lineWidth = 1;
    pctx.beginPath();
    pctx.moveTo(0, cy);
    pctx.lineTo(size, cy);
    pctx.moveTo(cx, 0);
    pctx.lineTo(cx, size);
    pctx.stroke();

    // Aim broom target inside PiP
    if ((state.phase === 'aim' || state.phase === 'charging') && state.broomTarget) {
      const tx = cx + (state.broomTarget.x - SHEET.TEE_X) * scale;
      const ty = cy + state.broomTarget.y * scale;
      pctx.strokeStyle = TEAM_META[state.match.currentTeam].color;
      pctx.lineWidth = 1.6;
      pctx.beginPath();
      pctx.arc(tx, ty, 6.5, 0, Math.PI * 2);
      pctx.stroke();
      pctx.beginPath();
      pctx.moveTo(tx - 9, ty);
      pctx.lineTo(tx + 9, ty);
      pctx.moveTo(tx, ty - 9);
      pctx.lineTo(tx, ty + 9);
      pctx.stroke();
    }

    // Caliper ring inside PiP
    if (state.showCaliper && state.houseEval && state.houseEval.caliperRadius != null) {
      pctx.save();
      pctx.setLineDash([4, 3]);
      pctx.strokeStyle = '#FACC15';
      pctx.lineWidth = 1.8;
      pctx.beginPath();
      pctx.arc(cx, cy, state.houseEval.caliperRadius * scale, 0, Math.PI * 2);
      pctx.stroke();
      pctx.restore();
    }

    // Draw nearby stones
    for (const s of state.stones) {
      if (!s.inPlay) continue;
      const sx = cx + (s.x - SHEET.TEE_X) * scale;
      const sy = cy + s.y * scale;
      if (sx < -12 || sx > size + 12 || sy < -12 || sy > size + 12) continue;
      this._drawStone(pctx, s, scoringMap.get(s.id) || 0, state.showCaliper && scoringMap.has(s.id), state.match.currentTeam, 1, {
        sx,
        sy,
        r: SHEET.STONE_R * scale,
      });
    }

    // Tiny corner label
    pctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    this._roundRect(pctx, 5, 5, 68, 16, 4);
    pctx.fill();
    pctx.font = '800 8.5px ui-sans-serif, system-ui, sans-serif';
    pctx.fillStyle = '#BAE6FD';
    pctx.textAlign = 'center';
    pctx.textBaseline = 'middle';
    pctx.fillText('HOUSE CAM', 39, 13.5);

    pctx.restore();
  }

  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
}
