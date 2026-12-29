/**
 * rules.js — Complete curling rules state machine & scoring logic.
 * Supports Ends (2/4/6), Stones per team (6/8), Hammer handoff, Blank Ends,
 * Extra End tie-breaker, Free Guard Zone (FGZ) restoration, Hog/Back/Side rules,
 * and Button-distance scoring with caliper radius.
 */

import { SHEET, cloneStone } from './physics.js';

export const TEAMS = Object.freeze({
  RED: 'red',
  GOLD: 'gold',
});

export const TEAM_META = Object.freeze({
  red: { name: 'NORTHFJORD', short: 'NFJ', color: '#E03A2F', dark: '#9B1E17', rim: '#FFE8E4' },
  gold: { name: 'SOLSTICE', short: 'SOL', color: '#F2B71D', dark: '#9E6F06', rim: '#2A2108' },
});

export function oppositeTeam(team) {
  return team === TEAMS.RED ? TEAMS.GOLD : TEAMS.RED;
}

/** Distance from the House Button (center). */
export function distanceToButton(stone) {
  return Math.hypot(stone.x - SHEET.TEE_X, stone.y);
}

/** True if stone touches or overlaps the 12-foot house ring. */
export function isInHouse(stone) {
  if (!stone.inPlay) return false;
  return distanceToButton(stone) <= SHEET.HOUSE_R12 + SHEET.STONE_R;
}

/** True if stone is strictly inside the Free Guard Zone (between far hog & tee, outside house). */
export function isInFreeGuardZone(stone) {
  if (!stone.inPlay) return false;
  const pastHog = stone.x - SHEET.STONE_R >= SHEET.FAR_HOG_X;
  const beforeTee = stone.x <= SHEET.TEE_X;
  return pastHog && beforeTee && !isInHouse(stone);
}

/** How many leading shots of an end are protected by the Free Guard Zone. */
export function fgzProtectedShotCount(stonesPerTeam) {
  return stonesPerTeam >= 8 ? 5 : 4;
}

/** Create a fresh match state. */
export function createMatch({
  totalEnds = 4,
  stonesPerTeam = 6,
  mode = 'ai', // 'ai' | 'local'
  difficulty = 'regional', // 'club' | 'regional' | 'master'
  initialHammer = TEAMS.RED,
} = {}) {
  return {
    totalEnds,
    stonesPerTeam,
    mode,
    difficulty,
    endNumber: 1,
    isExtraEnd: false,
    hammer: initialHammer,
    currentTeam: oppositeTeam(initialHammer), // Team without hammer throws first
    thrownThisEnd: 0,
    stonesLeft: {
      red: stonesPerTeam,
      gold: stonesPerTeam,
    },
    scores: {
      red: 0,
      gold: 0,
    },
    endHistory: [], // [{ end, team, points, hammerBefore, hammerAfter }]
    matchOver: false,
    winner: null,
  };
}

/** True when FGZ protection applies to the upcoming shot. */
export function isFgzActive(match) {
  return match.thrownThisEnd < fgzProtectedShotCount(match.stonesPerTeam);
}

/** Capture pre-shot snapshot for FGZ rollback enforcement. */
export function capturePreShotSnapshot(stones) {
  const byId = new Map();
  for (const s of stones) {
    byId.set(s.id, cloneStone(s));
  }
  return {
    stones: stones.map(cloneStone),
    byId,
  };
}

/**
 * Resolve end-of-shot rule checks for the thrown stone and all stones on ice:
 * 1. Far Hog Line check (short stone removal if no stone was hit)
 * 2. Free Guard Zone violation check & full state restoration
 */
export function resolveShotRules(match, stones, thrownStoneId, preSnapshot) {
  const events = [];
  const thrown = stones.find((s) => s.id === thrownStoneId);

  // 1. Hog line check (only if thrown stone is still in play and hit no stone)
  if (thrown && thrown.inPlay && !thrown.hasHitStone && thrown.x - SHEET.STONE_R < SHEET.FAR_HOG_X) {
    thrown.inPlay = false;
    thrown.moving = false;
    thrown.wasRemovedBy = 'short';
    events.push({ type: 'hog_short', team: thrown.team, text: 'HOG LINE SHORT — STONE REMOVED' });
  }

  // 2. Free Guard Zone violation check
  const fgzWasActive = isFgzActive(match);
  if (fgzWasActive && thrown) {
    const oppTeam = oppositeTeam(thrown.team);
    let violated = false;
    for (const prev of preSnapshot.stones) {
      if (prev.team === oppTeam && isInFreeGuardZone(prev)) {
        const curr = stones.find((s) => s.id === prev.id);
        if (!curr || !curr.inPlay) {
          violated = true;
          break;
        }
      }
    }

    if (violated) {
      // Restore all pre-shot stones cleanly, remove the offending thrown stone
      const restored = preSnapshot.stones.map((p) => {
        const c = cloneStone(p);
        c.moving = false;
        c.vx = 0;
        c.vy = 0;
        c.omega = 0;
        return c;
      });
      events.push({
        type: 'fgz_violation',
        team: thrown.team,
        text: 'FGZ VIOLATION — GUARD RESTORED',
      });
      return { stones: restored, events, fgzViolated: true };
    }
  }

  return { stones, events, fgzViolated: false };
}

/**
 * Evaluate current house scoring.
 * Returns { team, points, caliperRadius, scoringStones, closestByTeam, orderedInHouse }
 */
export function evaluateHouse(stones) {
  const inHouse = [];
  for (const s of stones) {
    if (isInHouse(s)) {
      inHouse.push({ stone: s, dist: distanceToButton(s) });
    }
  }
  inHouse.sort((a, b) => a.dist - b.dist);

  const closestByTeam = { red: null, gold: null };
  for (const entry of inHouse) {
    if (!closestByTeam[entry.stone.team]) {
      closestByTeam[entry.stone.team] = entry;
    }
  }

  if (inHouse.length === 0) {
    return {
      team: null,
      points: 0,
      caliperRadius: null,
      scoringStones: [],
      closestByTeam,
      orderedInHouse: inHouse,
    };
  }

  const leader = inHouse[0].stone.team;
  const opp = oppositeTeam(leader);
  const oppClosest = closestByTeam[opp];
  const cutoff = oppClosest ? oppClosest.dist : SHEET.HOUSE_R12 + SHEET.STONE_R;

  const scoringStones = [];
  for (const entry of inHouse) {
    if (entry.stone.team === leader && entry.dist < cutoff - 1e-6) {
      scoringStones.push(entry);
    } else if (entry.stone.team === opp) {
      break;
    }
  }

  return {
    team: scoringStones.length > 0 ? leader : null,
    points: scoringStones.length,
    caliperRadius: oppClosest ? oppClosest.dist : scoringStones[scoringStones.length - 1]?.dist ?? null,
    scoringStones,
    closestByTeam,
    orderedInHouse: inHouse,
  };
}

/** Advance turn after one stone finishes. Returns true if the end is now complete. */
export function advanceTurnAfterShot(match) {
  const team = match.currentTeam;
  match.stonesLeft[team] = Math.max(0, match.stonesLeft[team] - 1);
  match.thrownThisEnd += 1;

  if (match.stonesLeft.red === 0 && match.stonesLeft.gold === 0) {
    return true; // End complete
  }
  match.currentTeam = oppositeTeam(team);
  return false;
}

/** Complete an end, record scores, update hammer ownership, and check match completion. */
export function finalizeEnd(match, stones) {
  const result = evaluateHouse(stones);
  const hammerBefore = match.hammer;
  let hammerAfter = hammerBefore;

  if (result.team && result.points > 0) {
    match.scores[result.team] += result.points;
    // Scoring team loses hammer
    hammerAfter = oppositeTeam(result.team);
  } else {
    // Blank end: hammer stays with current holder
    hammerAfter = hammerBefore;
  }

  const record = {
    end: match.endNumber,
    isExtra: match.isExtraEnd,
    team: result.team,
    points: result.points,
    hammerBefore,
    hammerAfter,
    caliperRadius: result.caliperRadius,
    scoringStones: result.scoringStones.map((e) => ({ id: e.stone.id, dist: e.dist })),
  };
  match.endHistory.push(record);
  match.hammer = hammerAfter;

  // Determine match end or Extra End tie-breaker
  const reachedRegulation = match.endNumber >= match.totalEnds;
  if (reachedRegulation) {
    if (match.scores.red !== match.scores.gold) {
      match.matchOver = true;
      match.winner = match.scores.red > match.scores.gold ? TEAMS.RED : TEAMS.GOLD;
    } else {
      match.isExtraEnd = true;
    }
  }

  return record;
}

/** Prepare state counters for the next end. */
export function startNextEnd(match) {
  match.endNumber += 1;
  match.thrownThisEnd = 0;
  match.stonesLeft.red = match.stonesPerTeam;
  match.stonesLeft.gold = match.stonesPerTeam;
  match.currentTeam = oppositeTeam(match.hammer);
}
