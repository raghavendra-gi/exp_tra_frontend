import { cleanRoute, metresBetween } from './tripAnalysis';

/*
 * Turns the GPS trail of a FINISHED trip into what an approver wants to know:
 *   - the route the phone really travelled (GPS noise removed, see tripAnalysis.cleanRoute) and its length
 *   - where the employee stopped, and for how long
 *   - where the phone sent nothing while the position changed (no signal / phone off / app closed): the path there is
 *     unknown, so the map draws it dashed instead of pretending it is a road
 *   - claimed distance (what the expense says) against the tracked distance
 *
 * Distance across a gap: the phone really did move there, and the straight line between the last point before and the
 * first point after is the SHORTEST it can have travelled, so it is counted (and reported separately as `gapMetres`).
 * Leaving it out would make an honest trip look like it under-reported its distance.
 *
 * Pure functions only (no React, no browser): easy to test.
 */

export const STOP_MIN_S = 5 * 60;      // standing at one place at least this long = a stop
export const STOP_RADIUS_M = 150;      // ...and the position after the wait is within this distance of the one before it
export const GAP_MIN_S = 10 * 60;      // nothing received this long while the position changed = a gap
export const CLAIM_TOLERANCE = 0.2;    // tracked distance within 20% of the claimed one counts as matching

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * @param points   [{ lat, lng, accuracy?, at }] oldest first (the server's /tracking/trips/{id}/path)
 * @param opts     { claimedKm?: number | null, count?: number }  count = the server's total (more than points.length = thinned)
 */
export function summarizeTrail(points, { claimedKm = null, count = null } = {}) {
  const raw = Array.isArray(points) ? points : [];
  const analysis = cleanRoute(raw);
  const kept = analysis.kept;

  let firstMs = null;
  let lastMs = null;
  for (const p of raw) {
    const t = Date.parse(p.at);
    if (!Number.isFinite(t)) continue;
    if (firstMs === null || t < firstMs) firstMs = t;
    if (lastMs === null || t > lastMs) lastMs = t;
  }

  const stops = [];
  const gaps = [];
  let movingS = 0;
  for (let i = 1; i < kept.length; i += 1) {
    const a = kept[i - 1];
    const b = kept[i];
    if (!Number.isFinite(a.t) || !Number.isFinite(b.t)) continue;
    const seconds = (b.t - a.t) / 1000;
    const metres = metresBetween(a, b);
    if (seconds >= STOP_MIN_S && metres <= STOP_RADIUS_M) {
      stops.push({ lat: a.lat, lng: a.lng, fromMs: a.t, toMs: b.t, seconds });
    } else if (seconds >= GAP_MIN_S && metres > STOP_RADIUS_M) {
      gaps.push({ from: { lat: a.lat, lng: a.lng }, to: { lat: b.lat, lng: b.lng }, fromMs: a.t, toMs: b.t, seconds, metres, toIndex: i });
    } else {
      movingS += Math.max(0, seconds);
    }
  }

  // Parked at the end: the phone stayed put after the last real movement until its last reading.
  const end = kept[kept.length - 1];
  if (end && Number.isFinite(end.t) && lastMs !== null && (lastMs - end.t) / 1000 >= STOP_MIN_S) {
    const lastRaw = [...raw].reverse().find((p) => Number.isFinite(Date.parse(p.at)) && Date.parse(p.at) === lastMs);
    if (!lastRaw || metresBetween(end, lastRaw) <= STOP_RADIUS_M) {
      stops.push({ lat: end.lat, lng: end.lng, fromMs: end.t, toMs: lastMs, seconds: (lastMs - end.t) / 1000, atEnd: true });
    }
  }

  // Continuous pieces of the route, broken at the gaps, so the map can draw gaps differently.
  const breakAt = new Set(gaps.map((g) => g.toIndex));
  const sections = [];
  let current = [];
  kept.forEach((p, i) => {
    if (breakAt.has(i) && current.length) { sections.push(current); current = []; }
    current.push({ lat: p.lat, lng: p.lng });
  });
  if (current.length) sections.push(current);

  const distanceM = analysis.distanceM;
  const gapMetres = gaps.reduce((sum, g) => sum + g.metres, 0);          // part of distanceM that is a straight line across a gap
  const avgKmh = movingS >= 60 && distanceM > 0 ? (distanceM / movingS) * 3.6 : null;

  let claim = null;
  if (isNum(claimedKm) && claimedKm > 0) {
    const trackedKm = distanceM / 1000;
    const diff = (trackedKm - claimedKm) / claimedKm;
    claim = { claimedKm, trackedKm, diffPct: diff * 100, level: Math.abs(diff) <= CLAIM_TOLERANCE ? 'ok' : 'differs' };
  }

  return {
    usable: kept.length > 0,
    moved: kept.length > 1,
    kept,
    sections,
    start: kept[0] ? { lat: kept[0].lat, lng: kept[0].lng, at: kept[0].at } : null,
    end: end ? { lat: end.lat, lng: end.lng, at: end.at } : null,
    distanceM,
    gapMetres,
    recordedM: Math.max(0, distanceM - gapMetres),                          // the part that was actually followed point by point
    firstMs,
    lastMs,
    trackedS: firstMs !== null && lastMs !== null ? (lastMs - firstMs) / 1000 : null,
    movingS,
    avgKmh,
    stops,
    gaps,
    claim,
    ignored: analysis.ignored,
    thinned: isNum(count) && count > raw.length,
  };
}