/**
 * hud.js — Broadcast scoreboard, end-by-end grid, Hammer badge,
 * delivery console (Handle / Power / Sweep / Stamina), End Summary card
 * docked on the left open sheet, and Title / Help / Victory overlays.
 */

import { TEAM_META, isFgzActive, fgzProtectedShotCount, oppositeTeam } from './rules.js';
import { classifyWeight, PHYSICS } from './physics.js';

const HAMMER_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="currentColor">
  <path d="M14.7 3.3a1 1 0 0 0-1.4 0l-2 2-1.1-1.1a1 1 0 0 0-1.4 1.4l.7.7-6.3 6.3a1.5 1.5 0 0 0 0 2.1l1.4 1.4a1.5 1.5 0 0 0 2.1 0l6.3-6.3.7.7a1 1 0 0 0 1.4-1.4L14 8l2-2 1.7 1.7a1 1 0 0 0 1.4-1.4l-4.4-3z"/>
</svg>`;

export function createHudBindings(root) {
  const q = (id) => root.getElementById(id);
  return {
    // Scoreboard
    scoreGrid: q('score-grid'),
    endPill: q('end-pill'),
    fgzPill: q('fgz-pill'),
    modePill: q('mode-pill'),
    redTotal: q('red-total'),
    goldTotal: q('gold-total'),
    redHammer: q('red-hammer'),
    goldHammer: q('gold-hammer'),
    redCard: q('team-red'),
    goldCard: q('team-gold'),
    lyingBadge: q('lying-badge'),
    btnSound: q('btn-sound'),
    btnHelp: q('btn-help'),
    btnRestart: q('btn-restart'),

    // Dock controls
    turnIndicator: q('turn-indicator'),
    statusHint: q('status-hint'),
    btnCcw: q('btn-ccw'),
    btnCw: q('btn-cw'),
    powerFill: q('power-fill'),
    powerMarker: q('power-marker'),
    powerReadout: q('power-readout'),
    weightTag: q('weight-tag'),
    sweepFill: q('sweep-fill'),
    sweepPct: q('sweep-pct'),
    staminaFill: q('stamina-fill'),
    btnAction: q('btn-action'),
    frictionReadout: q('friction-readout'),

    // Floating overlays
    titleOverlay: q('title-overlay'),
    btnStart: q('btn-start'),
    endCard: q('end-card'),
    endCardTitle: q('end-card-title'),
    endCardSub: q('end-card-sub'),
    endCardTable: q('end-card-table'),
    endCardHammer: q('end-card-hammer'),
    btnNextEnd: q('btn-next-end'),
    helpOverlay: q('help-overlay'),
    btnCloseHelp: q('btn-close-help'),
    victoryOverlay: q('victory-overlay'),
    victoryTitle: q('victory-title'),
    victoryScore: q('victory-score'),
    victoryTable: q('victory-table'),
    btnPlayAgain: q('btn-play-again'),
    toast: q('hud-toast'),
  };
}

function buildEndRows(match, maxCols) {
  const redCells = [];
  const goldCells = [];
  const headers = [];

  for (let i = 1; i <= maxCols; i++) {
    const rec = match.endHistory.find((r) => r.end === i);
    headers.push(`<th>${i > match.totalEnds ? 'EE' : `E${i}`}</th>`);
    if (rec) {
      redCells.push(`<td class="${rec.team === 'red' && rec.points > 0 ? 'hit-red' : ''}">${rec.team === 'red' ? rec.points : 0}</td>`);
      goldCells.push(`<td class="${rec.team === 'gold' && rec.points > 0 ? 'hit-gold' : ''}">${rec.team === 'gold' ? rec.points : 0}</td>`);
    } else if (i === match.endNumber && !match.matchOver) {
      redCells.push('<td class="curr">·</td>');
      goldCells.push('<td class="curr">·</td>');
    } else {
      redCells.push('<td>–</td>');
      goldCells.push('<td>–</td>');
    }
  }
  headers.push('<th class="tot">TOT</th>');
  redCells.push(`<td class="tot">${match.scores.red}</td>`);
  goldCells.push(`<td class="tot">${match.scores.gold}</td>`);

  return `<thead><tr><th>TEAM</th>${headers.join('')}</tr></thead>
    <tbody>
      <tr><td class="tname red">NFJ</td>${redCells.join('')}</tr>
      <tr><td class="tname gold">SOL</td>${goldCells.join('')}</tr>
    </tbody>`;
}

export function renderHud(hud, state) {
  const { match, phase, houseEval, handle, power, sweepIntensity, stamina, muted, aiLabel } = state;
  const maxCols = Math.max(match.totalEnds, match.endHistory.length, match.isExtraEnd ? match.endNumber : 0);

  // Top scoreboard totals & hammer badge
  hud.redTotal.textContent = String(match.scores.red);
  hud.goldTotal.textContent = String(match.scores.gold);
  hud.redHammer.innerHTML = match.hammer === 'red' ? `${HAMMER_SVG}<span>HAMMER</span>` : '';
  hud.goldHammer.innerHTML = match.hammer === 'gold' ? `${HAMMER_SVG}<span>HAMMER</span>` : '';
  hud.redHammer.classList.toggle('active', match.hammer === 'red');
  hud.goldHammer.classList.toggle('active', match.hammer === 'gold');

  hud.redCard.classList.toggle('throwing', match.currentTeam === 'red' && !match.matchOver);
  hud.goldCard.classList.toggle('throwing', match.currentTeam === 'gold' && !match.matchOver);

  // End-by-end scoreboard grid
  hud.scoreGrid.innerHTML = buildEndRows(match, maxCols);

  // Status pills
  hud.endPill.textContent = match.isExtraEnd
    ? `EXTRA END ${match.endNumber}`
    : `END ${match.endNumber} / ${match.totalEnds}`;

  const fgzMax = fgzProtectedShotCount(match.stonesPerTeam);
  if (isFgzActive(match) && phase !== 'end_summary' && phase !== 'match_over') {
    hud.fgzPill.textContent = `FGZ ${match.thrownThisEnd + 1}/${fgzMax}`;
    hud.fgzPill.classList.add('active');
  } else {
    hud.fgzPill.textContent = 'FGZ OPEN';
    hud.fgzPill.classList.remove('active');
  }

  hud.modePill.textContent = match.mode === 'ai'
    ? `1P vs AI · ${match.difficulty.toUpperCase()}`
    : '2P LOCAL';

  // Live house lying score indicator
  if (houseEval && houseEval.team && houseEval.points > 0) {
    const meta = TEAM_META[houseEval.team];
    hud.lyingBadge.textContent = `LYING ${houseEval.points} · ${meta.short}`;
    hud.lyingBadge.dataset.team = houseEval.team;
  } else {
    hud.lyingBadge.textContent = 'HOUSE EMPTY';
    hud.lyingBadge.dataset.team = 'none';
  }

  // Handle buttons
  hud.btnCcw.classList.toggle('active', handle < 0);
  hud.btnCw.classList.toggle('active', handle > 0);

  // Power meter
  const pct = Math.round(power * 100);
  const wClass = classifyWeight(power);
  hud.powerFill.style.width = `${pct}%`;
  hud.powerMarker.style.left = `${pct}%`;
  hud.powerReadout.textContent = `${pct}%`;
  hud.weightTag.textContent = wClass.label;
  hud.weightTag.dataset.weight = wClass.id;

  // Sweep & stamina
  const sweepPct = Math.round(sweepIntensity * 100);
  const frictionPct = Math.round((1 - PHYSICS.SWEEP_DRAG_REDUCTION * sweepIntensity) * 100);
  hud.sweepFill.style.width = `${sweepPct}%`;
  hud.sweepPct.textContent = sweepIntensity > 0.9 ? 'HURRY!' : `${sweepPct}%`;
  hud.staminaFill.style.width = `${Math.round(stamina * 100)}%`;
  hud.frictionReadout.textContent = `FRICTION ${frictionPct}%`;

  // Turn & action prompt
  const meta = TEAM_META[match.currentTeam];
  hud.turnIndicator.textContent = phase === 'end_summary'
    ? 'END COMPLETE'
    : phase === 'match_over'
      ? 'MATCH FINAL'
      : match.mode === 'ai' && match.currentTeam === 'gold'
        ? `AI SKIP · ${aiLabel || 'THINKING...'}`
        : `${meta.name} TO THROW`;
  hud.turnIndicator.dataset.team = phase === 'end_summary' ? match.hammer : match.currentTeam;

  if (phase === 'aim') {
    hud.statusHint.textContent = 'Move mouse to place broom · Q/E curl · Hold Space or LMB to throw';
    hud.btnAction.textContent = 'HOLD TO THROW';
    hud.btnAction.disabled = match.mode === 'ai' && match.currentTeam === 'gold';
    hud.btnAction.className = 'action-btn throw';
  } else if (phase === 'charging') {
    hud.statusHint.textContent = 'Release to deliver stone · Right-click or Esc to cancel';
    hud.btnAction.textContent = `RELEASE  ${wClass.label}`;
    hud.btnAction.disabled = false;
    hud.btnAction.className = 'action-btn charging';
  } else if (phase === 'sliding') {
    const canSweep = !(match.mode === 'ai' && match.currentTeam === 'gold');
    hud.statusHint.textContent = canSweep
      ? 'Hold Space / LMB to sweep (Shift: HURRY HARD!) · Reduces drag & straightens curl'
      : 'Solstice AI Skip sweeping line...';
    hud.btnAction.textContent = sweepIntensity > 0.1 ? 'SWEEPING!' : 'HOLD TO SWEEP';
    hud.btnAction.disabled = !canSweep;
    hud.btnAction.className = sweepIntensity > 0.1 ? 'action-btn sweeping' : 'action-btn sweep';
  } else if (phase === 'ai_thinking') {
    hud.statusHint.textContent = 'Solstice Skip evaluating draws, guards & takeouts...';
    hud.btnAction.textContent = 'AI THINKING';
    hud.btnAction.disabled = true;
    hud.btnAction.className = 'action-btn idle';
  } else if (phase === 'end_summary') {
    hud.statusHint.textContent = 'Review caliper measurement on the house, then continue.';
    hud.btnAction.textContent = 'NEXT END';
    hud.btnAction.disabled = false;
    hud.btnAction.className = 'action-btn throw';
  } else {
    hud.statusHint.textContent = 'Press Start to begin your match.';
    hud.btnAction.textContent = 'READY';
    hud.btnAction.disabled = true;
    hud.btnAction.className = 'action-btn idle';
  }

  hud.btnSound.textContent = muted ? '🔇' : '🔊';
  hud.btnSound.setAttribute('aria-pressed', String(muted));
}

export function showEndCard(hud, match, record) {
  hud.endCard.hidden = false;
  if (record.team && record.points > 0) {
    const meta = TEAM_META[record.team];
    hud.endCardTitle.textContent = `${record.isExtra ? 'EXTRA END' : `END ${record.end}`} COMPLETE`;
    hud.endCardSub.innerHTML = `<span class="badge-${record.team}">${meta.name}</span> scores <strong>+${record.points}</strong>`;
  } else {
    hud.endCardTitle.textContent = `END ${record.end} · BLANK END`;
    hud.endCardSub.textContent = 'No stones inside the 12-foot house (0–0).';
  }

  const maxCols = Math.max(match.totalEnds, match.endHistory.length);
  hud.endCardTable.innerHTML = buildEndRows(match, maxCols);

  const nextHolder = TEAM_META[record.hammerAfter];
  if (record.team && record.points > 0) {
    hud.endCardHammer.innerHTML = `${HAMMER_SVG} <span>HAMMER → <strong class="badge-${record.hammerAfter}">${nextHolder.name}</strong> (END ${record.end + 1})</span>`;
  } else {
    hud.endCardHammer.innerHTML = `${HAMMER_SVG} <span><strong class="badge-${record.hammerAfter}">${nextHolder.name}</strong> RETAINS HAMMER (BLANK)</span>`;
  }

  hud.btnNextEnd.textContent = match.matchOver
    ? 'VIEW FINAL RESULT'
    : match.isExtraEnd && record.end >= match.totalEnds
      ? 'START EXTRA END'
      : `START END ${record.end + 1}`;
}

export function showVictory(hud, match) {
  hud.victoryOverlay.hidden = false;
  const winnerMeta = TEAM_META[match.winner || oppositeTeam('red')];
  hud.victoryTitle.textContent = `${winnerMeta.name} WINS!`;
  hud.victoryTitle.dataset.team = match.winner;
  hud.victoryScore.innerHTML = `<span class="badge-red">NFJ ${match.scores.red}</span> <span class="dash">—</span> <span class="badge-gold">${match.scores.gold} SOL</span>`;
  const maxCols = Math.max(match.totalEnds, match.endHistory.length);
  hud.victoryTable.innerHTML = buildEndRows(match, maxCols);
}
