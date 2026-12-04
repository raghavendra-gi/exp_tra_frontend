import { useEffect, useMemo, useRef, useState } from 'react';
import { loadGoogleMaps } from './mapsLoader';

/*
 * "Where is this phone?" in words: a street / area name for a latitude and longitude.
 *
 * Same two sources the trip form already uses: Google first (needs the Geocoding API on the Maps key), and the free
 * OpenStreetMap service if Google refuses. Nothing is shown when both fail (the page keeps the "Open in Google Maps" link).
 *
 * Keeps the number of lookups low:
 *   - answers are cached by position rounded to ~10 m, so a parked phone is looked up once;
 *   - lookups run one at a time with a gap between them (OpenStreetMap allows about one per second);
 *   - a trip that is moving is looked up at most every 15 s (the picked trip) or 60 s (the others);
 *   - a failed lookup is not repeated for 5 minutes.
 */

const CACHE_LIMIT = 400;
const GAP_MS = 350;                  // minimum gap between any two lookups
const OSM_GAP_MS = 1100;             // OpenStreetMap usage policy: at most one request per second
const FAIL_BACKOFF_MS = 5 * 60_000;
const SESSION_KEY = 'et.live.addr.v1';

const cache = new Map();             // "lat,lng" -> { full, short }
const failedAt = new Map();          // "lat,lng" -> time of the last failure
const inflight = new Map();          // "lat,lng" -> Promise
let chain = Promise.resolve();
let lastCall = 0;
let lastOsmCall = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), ms)),
]);

export const addressKey = (lat, lng) => `${lat.toFixed(4)},${lng.toFixed(4)}`;     // 4 decimals = about 11 m

/* Keep what was already looked up when the page is refreshed. */
try {
  const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || '[]');
  if (Array.isArray(saved)) saved.forEach(([k, v]) => { if (k && v?.full) cache.set(k, v); });
} catch { /* storage blocked: the in-memory cache still works */ }

function remember(key, value) {
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  try { sessionStorage.setItem(SESSION_KEY, JSON.stringify([...cache.entries()].slice(-150))); } catch { /* ignore */ }
}

/** "Kakaraparthi Vari St, Satyanarayana Puram, Vijayawada, Andhra Pradesh 520001, India" -> "Kakaraparthi Vari St, Satyanarayana Puram, Vijayawada" */
export function shortAddress(full) {
  if (!full) return '';
  const parts = full.split(',').map((p) => p.trim()).filter(Boolean)
    .filter((p) => !/^india$/i.test(p) && !/^\d{5,6}$/.test(p))
    .filter((p) => !/^[A-Z0-9]{4}\+[A-Z0-9]{2,}/.test(p));            // plus codes such as "2J8F+M5" mean nothing to a person
  return parts.slice(0, 3).join(', ');
}

async function googleAddress(lat, lng) {
  const maps = await loadGoogleMaps();
  const geocoding = await maps.importLibrary('geocoding');
  const res = await new geocoding.Geocoder().geocode({ location: { lat, lng } });
  const results = res?.results || [];
  const readable = results.find((r) => !(r.types || []).includes('plus_code')) || results[0];
  return readable?.formatted_address || '';
}

function formatOsm(d) {
  const a = d?.address || {};
  const street = [a.house_number, a.road].filter(Boolean).join(' ');
  const area = a.neighbourhood || a.suburb || a.quarter || a.city_district;
  const city = a.city || a.town || a.village || a.municipality || a.county || a.state_district;
  const parts = [street, area, city, a.state, a.postcode].filter(Boolean);
  const unique = parts.filter((p, i) => p !== parts[i - 1]);
  return unique.length ? unique.join(', ') : (d?.display_name || '');
}

async function osmAddress(lat, lng) {
  const wait = OSM_GAP_MS - (Date.now() - lastOsmCall);
  if (wait > 0) await sleep(wait);
  lastOsmCall = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=18&accept-language=en&lat=${lat}&lon=${lng}`;
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`OpenStreetMap lookup failed (${r.status})`);
    return formatOsm(await r.json());
  } finally {
    clearTimeout(timer);
  }
}

async function lookup(lat, lng) {
  const wait = GAP_MS - (Date.now() - lastCall);
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
  try {
    const a = await withTimeout(googleAddress(lat, lng), 8000, 'Google');
    if (a) return a;
  } catch (e) {
    console.warn('[live] Google reverse-geocode unavailable, trying OpenStreetMap:', e?.code || e?.message || e);
  }
  try {
    return await osmAddress(lat, lng);
  } catch (e) {
    console.warn('[live] OpenStreetMap reverse-geocode failed:', e?.message || e);
    return '';
  }
}

/** Address for a position: { full, short } or null. Cached, one lookup at a time. */
export function reverseGeocode(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return Promise.resolve(null);
  const key = addressKey(lat, lng);
  if (cache.has(key)) return Promise.resolve(cache.get(key));
  if (Date.now() - (failedAt.get(key) || 0) < FAIL_BACKOFF_MS) return Promise.resolve(null);
  if (inflight.has(key)) return inflight.get(key);

  const job = chain.then(() => lookup(lat, lng)).then((full) => {
    inflight.delete(key);
    if (!full) { failedAt.set(key, Date.now()); return null; }
    const value = { full, short: shortAddress(full) || full };
    remember(key, value);
    return value;
  }, () => { inflight.delete(key); failedAt.set(key, Date.now()); return null; });
  chain = job.catch(() => {});
  inflight.set(key, job);
  return job;
}

/**
 * React hook. items: [{ id, lat, lng }]. `refreshKey` is anything that changes when fresh positions arrive
 * (the page passes its last-fetched time). Returns { [id]: { full, short } }.
 */
export function useAddresses(items, selectedId, refreshKey) {
  const [byId, setById] = useState({});
  const meta = useRef({});                                // id -> { key, at } of the last lookup started
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const signature = useMemo(() => items.map((i) => `${i.id}:${addressKey(i.lat, i.lng)}`).join('|'), [items]);

  useEffect(() => {
    const now = Date.now();
    for (const it of items) {
      const key = addressKey(it.lat, it.lng);
      const m = meta.current[it.id];
      if (m?.key === key) continue;                       // same spot as before: nothing to ask
      const every = it.id === selectedId ? 15_000 : 60_000;
      if (m && now - m.at < every) continue;              // it moved, but we asked recently: the next refresh asks again
      meta.current[it.id] = { key, at: now };
      reverseGeocode(it.lat, it.lng).then((a) => {
        if (!alive.current) return;
        if (a) setById((prev) => (prev[it.id]?.full === a.full ? prev : { ...prev, [it.id]: a }));
        else delete meta.current[it.id];                  // failed: try again later (the failure back-off stops a storm)
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, selectedId, refreshKey]);

  return byId;
}