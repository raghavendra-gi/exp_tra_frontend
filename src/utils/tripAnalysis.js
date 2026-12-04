/*
 * Reads a trip's GPS points and answers three questions for the Live tracking page:
 *
 *   1. cleanRoute()  - what route did the phone really travel, and how far?
 *      GPS drifts by 10-50 m even when the phone lies on a table. Adding up every tiny hop makes a parked phone
 *      "travel" kilometres and draws a scribble. While the phone stands still its readings cluster around one spot,
 *      so the centre of that cluster is tracked; a new point only counts as movement when it lies OUTSIDE the error
 *      circle around the centre (1.5 x the reported accuracy, between MIN_MOVE_M and MAX_MOVE_M) AND the next reading
 *      agrees (a single stray fix is a spike, not a trip). Weak fixes and impossible jumps are ignored.
 *   2. movementOf()  - Moving, Stopped (for how long) or unknown.
 *   3. silenceOf()   - has the phone gone quiet? (a parked phone sends a "still here" heartbeat every few minutes,
 *      so real silence means switched off, no signal, app closed/killed, or tracking stopped).
 *
 * Pure functions only (no React, no browser): easy to test.
 */

export const MIN_MOVE_M = 15;          // a move smaller than this is noise, however good the GPS is
export const MAX_MOVE_M = 60;          // ...and the noise circle is never taken wider than this
export const MAX_ACCURACY_M = 100;     // fixes weaker than this are ignored for the line and the distance
export const MAX_SPEED_MS = 70;        // 250 km/h between two fixes = a GPS jump, not travel
export const MOVING_SPEED_MS = 1.0;    // 3.6 km/h: the phone's own speed reading counts as "moving" above this
export const MOVING_RECENT_S = 120;    // a counted move in the last 2 minutes = moving
const REANCHOR_AFTER_JUMPS = 3;        // this many "jumps" in a row that agree with each other = the old position was wrong

/* How long before a quiet phone is flagged (seconds). Moving phones report every few seconds, so a gap hurts sooner. */
export const SILENCE = {
  movingWarnS: 5 * 60,
  movingLostS: 15 * 60,
  parkedWarnS: 12 * 60,                // heartbeat is every ~4 min, so 12 min = three missed beats
  parkedLostS: 30 * 60,
  neverWarnS: 10 * 60,                 // trip started, nothing received at all
  inactiveS: 3 * 60 * 60,              // silent this long = almost certainly a trip nobody ended: shown calmly, not as an alert
};

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const rad = (d) => (d * Math.PI) / 180;

/* ───────────── geometry ───────────── */
export function metresBetween(a, b) {
  const dp = rad(b.lat - a.lat);
  const dl = rad(b.lng - a.lng);
  const h = Math.sin(dp / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dl / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Compass bearing in degrees (0 = north, 90 = east) when moving from a to b. */
export function bearingDeg(a, b) {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/* ───────────── text ───────────── */
export function durationText(seconds) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return 'under a minute';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} d ${h % 24} h`;
}

export function formatDistance(metres) {
  if (!isNum(metres) || metres < 0) return '—';
  if (metres < 1000) return `${Math.round(metres)} m`;
  return `${(metres / 1000).toFixed(metres < 10_000 ? 2 : 1)} km`;
}

/* ───────────── 1. the route ───────────── */
/**
 * @param points  [{ lat, lng, accuracy?, at }] oldest first
 * @returns { kept, distanceM, ignored, jumps, spikes, lastMoveAt }
 *   kept       the points that really are part of the route (first point + every confirmed move)
 *   distanceM  length of that route
 *   ignored    points thrown away as noise, spikes or weak fixes
 *   lastMoveAt time (ms) of the last counted point = when the phone last really moved
 */
export function cleanRoute(points) {
  const usable = [];
  let ignored = 0;
  for (const p of points || []) {
    if (!p || !isNum(p.lat) || !isNum(p.lng)) continue;
    if (isNum(p.accuracy) && p.accuracy > MAX_ACCURACY_M) { ignored += 1; continue; }     // weak fix
    usable.push({ lat: p.lat, lng: p.lng, accuracy: isNum(p.accuracy) ? p.accuracy : null, at: p.at, t: Date.parse(p.at) });
  }

  const kept = [];
  let distanceM = 0;
  let jumps = 0;
  let spikes = 0;
  let jumpStreak = [];
  let anchor = null;                 // the last point counted on the route
  let centre = null;                 // centre of the readings gathered while the phone stands still
  let n = 0;

  for (let i = 0; i < usable.length; i += 1) {
    const cur = usable[i];
    if (!anchor) { anchor = cur; centre = { lat: cur.lat, lng: cur.lng }; n = 1; kept.push(cur); continue; }

    const circle = clamp(Math.max(anchor.accuracy ?? 20, cur.accuracy ?? 20) * 1.5, MIN_MOVE_M, MAX_MOVE_M);
    if (metresBetween(centre, cur) < circle) {                            // inside the error circle: standing still
      n = Math.min(n + 1, 20);
      centre = { lat: centre.lat + (cur.lat - centre.lat) / n, lng: centre.lng + (cur.lng - centre.lng) / n };
      ignored += 1;
      jumpStreak = [];
      continue;
    }

    const next = usable[i + 1];
    if (next && metresBetween(centre, next) < circle) { spikes += 1; ignored += 1; continue; }   // one stray fix, the next is back

    const d = metresBetween(anchor, cur);
    const dt = Number.isFinite(cur.t) && Number.isFinite(anchor.t) ? Math.max(1, (cur.t - anchor.t) / 1000) : 1;
    if (d / dt > MAX_SPEED_MS) {                                          // impossible speed: a GPS jump
      jumps += 1;
      jumpStreak.push(cur);
      const tail = jumpStreak.slice(-REANCHOR_AFTER_JUMPS);
      const agree = tail.length === REANCHOR_AFTER_JUMPS && tail.every((q) => metresBetween(q, cur) < 100);
      if (agree) { anchor = cur; centre = { lat: cur.lat, lng: cur.lng }; n = 1; kept.push(cur); jumpStreak = []; }   // really there now (distance unknown, not counted)
      else ignored += 1;
      continue;
    }

    jumpStreak = [];
    distanceM += d;
    anchor = cur;
    centre = { lat: cur.lat, lng: cur.lng };
    n = 1;
    kept.push(cur);
  }

  const lastKept = kept[kept.length - 1];
  return { kept, distanceM, ignored, jumps, spikes, lastMoveAt: lastKept && Number.isFinite(lastKept.t) ? lastKept.t : null };
}

/** The line to draw: the clean route, ending at the phone's current position. */
export function routeLine(analysis, last) {
  const line = (analysis?.kept || []).map((p) => ({ lat: p.lat, lng: p.lng }));
  if (last && isNum(last.lat) && isNum(last.lng)) {
    const end = line[line.length - 1];
    if (!end || metresBetween(end, last) >= 3) line.push({ lat: last.lat, lng: last.lng });
  }
  return line;
}

/* ───────────── 2. moving or stopped ───────────── */
/**
 * @param last      the trip's newest point from /tracking/live: { speed, at, ... }
 * @param ageS      seconds since that point
 * @param analysis  cleanRoute() of the whole route, or null while it has not loaded (the phone's own speed is used then)
 * @returns { state: 'waiting' | 'moving' | 'stopped' | 'unknown', stoppedForS? }
 */
export function movementOf({ last, ageS, analysis }) {
  if (!last) return { state: 'waiting' };
  const lastAtMs = Date.parse(last.at);

  if (analysis && analysis.kept.length && analysis.lastMoveAt != null && Number.isFinite(lastAtMs)) {
    const sinceMoveS = (lastAtMs + ageS * 1000 - analysis.lastMoveAt) / 1000;
    if (sinceMoveS <= MOVING_RECENT_S) return { state: 'moving' };
    return { state: 'stopped', stoppedForS: Math.max(0, sinceMoveS) };
  }

  // Route not loaded (other trips in the list): trust the phone's own speed, but only while it is fresh.
  if (isNum(last.speed)) {
    if (last.speed >= MOVING_SPEED_MS && ageS <= MOVING_RECENT_S) return { state: 'moving' };
    if (last.speed < MOVING_SPEED_MS) return { state: 'stopped', stoppedForS: null };
  }
  return { state: 'unknown' };
}

/* ───────────── 3. gone quiet? ───────────── */
/**
 * @returns { level: 'ok' | 'warn' | 'lost' | 'never' | 'inactive', quietS, wasMoving, text }
 *   ok       recent enough
 *   warn     quieter than expected
 *   lost     long silence
 *   never    the trip started a while ago and not one point has arrived
 *   inactive silent (or never reported) for SILENCE.inactiveS or more: most likely a trip that was never ended.
 *            Not an alert: an alert is for something you can still act on, and a phone that went quiet days ago is a
 *            forgotten trip. The page keeps these in a collapsed list.
 */
export function silenceOf({ trip, extraSeconds = 0, nowMs = Date.now() }) {
  const last = trip.last;
  if (!last) {
    const startedMs = Date.parse(trip.started_at);
    const waitedS = Number.isFinite(startedMs) ? (nowMs - startedMs) / 1000 : 0;
    if (waitedS >= SILENCE.inactiveS) {
      return { level: 'inactive', quietS: waitedS, wasMoving: false, text: `started ${durationText(waitedS)} ago and never sent a location` };
    }
    if (waitedS >= SILENCE.neverWarnS) {
      return { level: 'never', quietS: waitedS, wasMoving: false, text: `started ${durationText(waitedS)} ago and no location has arrived yet` };
    }
    return { level: 'ok', quietS: 0, wasMoving: false, text: '' };
  }
  const quietS = last.age_seconds + extraSeconds;
  const wasMoving = isNum(last.speed) && last.speed >= MOVING_SPEED_MS;
  if (quietS >= SILENCE.inactiveS) return { level: 'inactive', quietS, wasMoving, text: `silent for ${durationText(quietS)}` };
  const warnAt = wasMoving ? SILENCE.movingWarnS : SILENCE.parkedWarnS;
  const lostAt = wasMoving ? SILENCE.movingLostS : SILENCE.parkedLostS;
  const level = quietS >= lostAt ? 'lost' : quietS >= warnAt ? 'warn' : 'ok';
  const text = level === 'ok' ? '' : `no update for ${durationText(quietS)}${wasMoving ? ' (it was moving when last seen)' : ''}`;
  return { level, quietS, wasMoving, text };
}