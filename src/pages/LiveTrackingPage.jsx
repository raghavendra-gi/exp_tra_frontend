import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Layout from '../components/Layout';
import { EmptyState } from '../components/ExpenseTable';
import { expenseAPI } from '../api/client';
import { useToast } from '../context/ToastContext';
import { loadGoogleMaps, mapsAuthFailed } from '../utils/mapsLoader';
import { formatAccuracy, mapUrl } from '../utils/geo';
import { formatDateTime } from '../utils/format';
import {
  SILENCE, bearingDeg, cleanRoute, durationText, formatDistance, metresBetween, movementOf, routeLine, silenceOf,
} from '../utils/tripAnalysis';
import { useAddresses } from '../utils/reverseGeocode';
import './liveTrackingPage.css';

/*
 * Live tracking (Accounts and Operation Head only — the Chairman has no access to location data).
 * Shows every trip that is In Progress and where the employee's phone last reported.
 * Pick one user (from the list, the drop-down or a pin) and the map shows ONLY that person: their current
 * position, an accuracy circle and the route travelled so far. "Show all trips" brings everybody back.
 * The picked trip is kept in the address (#/live?trip=54), so a refresh or a shared link opens the same user.
 * The page asks the server again every 8 seconds while it is open.
 *
 * Following: while "Follow live position" is on (default) the map keeps the picked person's pin in view, so a phone that
 * travels far never leaves the screen. Dragging the map turns following off; the button turns it back on.
 * Direction: the route carries arrows along its length and the picked person's pin turns into an arrow pointing the way
 * the phone last moved (worked out from the last two points that are at least a few metres apart).
 *
 * GPS noise: a phone lying still still "drifts" by 10-50 m. The route, the distance and the Moving / Stopped status are
 * worked out from a cleaned route (utils/tripAnalysis.js): readings inside the GPS error circle are not movement,
 * a single stray fix is ignored, and the line on the map is drawn from the cleaned points only.
 *
 * Gone quiet: a phone sends a point after it moves about 10 m and a "still here" message every few minutes while parked,
 * so a long silence is a real problem (switched off, no signal, app killed, tracking stopped). Quiet trips get a coloured
 * badge and are listed in an alert above the map (5 / 15 min if the phone was moving, 12 / 30 min if it was parked).
 * The alert is ONE line ("7 trips have gone quiet"); click it to open the list of trips. A trip silent for 3 hours or more is
 * almost certainly a trip nobody ended, so it is no alert: it moves to a collapsed "probably not ended" list, sinks to the
 * bottom of the list on the right, and its pin is faded on the map.
 *
 * Address: the position of every trip is also shown in words ("Near Kakaraparthi Vari St, Satyanarayana Puram").
 *
 * Many trips: there is no drop-down list of every trip (useless with hundreds). Instead a search box (employee, trip number or
 * place; Enter opens the first match) and status filters (All / Moving / Stopped / Quiet / Inactive) narrow the list on the right
 * AND the pins on the map. The list shows 25 cards at a time with "Show more"; the map draws at most 500 pins (the most
 * recently updated); the alert lists show the first 50 and point to the matching filter for the rest.
 *
 * The cards on the right are compact (name, trip, last update, status). Click one to open it: it then shows everything
 * (route start, start time, reason for silence, address, accuracy, points). Click it again to close it.
 */

const POLL_MS = 8_000;
const FRESH_S = 5 * 60;            // newer than this = green
const PAGE_SIZE = 25;              // cards shown in the list before "Show more"
const MAP_PIN_LIMIT = 500;         // most pins drawn at once (the most recently updated); search/filter to narrow down
const ALERT_LIST_MAX = 50;         // trips named inside the alert lines before "…and N more"
const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'moving', label: 'Moving' },
  { key: 'stopped', label: 'Stopped' },
  { key: 'quiet', label: 'Quiet' },
  { key: 'inactive', label: 'Inactive' },
];
const MAX_FIT_ZOOM = 18;            // a short route must not zoom the map in to a single building
const HEADING_MIN_M = 8;             // points closer than this give a random direction (GPS jitter)
const CIRCLE_MAX_M = 30;             // the accuracy circle on the map is never drawn wider than this (the real accuracy still shows in the details)

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** The way the phone last moved, or null when it has not moved far enough to tell. */
function headingOf(points) {
  if (!points || points.length < 2) return null;
  const last = points[points.length - 1];
  for (let i = points.length - 2; i >= 0; i -= 1) {
    if (metresBetween(points[i], last) >= HEADING_MIN_M) return bearingDeg(points[i], last);
  }
  return null;
}

const compassName = (deg) => COMPASS[Math.round(deg / 45) % 8];

const initials = (name) => (name || '?').trim().substring(0, 2).toUpperCase();

function ageText(seconds) {
  if (seconds < 45) return 'just now';
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ${m % 60} min ago` : `${Math.floor(h / 24)} d ago`;
}

function freshness(trip, extraSeconds, health) {
  if (!trip.last) return { tone: health.level === 'never' ? 'lost' : 'none', label: 'Waiting for first location', age: null };
  const age = trip.last.age_seconds + extraSeconds;
  const tone = health.level === 'inactive' ? 'old' : health.level === 'lost' ? 'lost' : health.level === 'warn' ? 'quiet' : age <= FRESH_S ? 'fresh' : 'old';
  return { tone, label: ageText(age), age };
}

const capFirst = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);

/** Moving / Stopped / No signal chip. */
function StatusChip({ move, health, speed }) {
  if (health.level === 'inactive') return <span className="live-status is-inactive">Inactive</span>;
  if (health.level !== 'ok') return <span className="live-status is-silent">{health.level === 'never' ? 'No signal yet' : 'No signal'}</span>;
  if (move.state === 'moving') return <span className="live-status is-moving">Moving{speed ? ` · ${speed} km/h` : ''}</span>;
  if (move.state === 'stopped') {
    return <span className="live-status is-stopped">Stopped{move.stoppedForS != null && move.stoppedForS >= 60 ? ` · ${durationText(move.stoppedForS)}` : ''}</span>;
  }
  return null;
}

export default function LiveTrackingPage() {
  const [trips, setTrips] = useState([]);
  const [notSharing, setNotSharing] = useState(0);              // other trips in progress whose employee did not allow tracking
  const [fetchedAt, setFetchedAt] = useState(Date.now());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const toast = useToast();
  const [refreshing, setRefreshing] = useState(false);            // Refresh button is busy
  const [refitNonce, setRefitNonce] = useState(0);              // bump to put the map back to its fitted view (after Refresh)
  const [params, setParams] = useSearchParams();
  const selectedId = Number(params.get('trip')) || null;        // the picked trip lives in the address
  const setSelectedId = useCallback(
    (id) => setParams(id ? { trip: String(id) } : {}, { replace: true }),
    [setParams],
  );
  const [path, setPath] = useState(null);                       // route of the selected trip
  const [mapState, setMapState] = useState('loading');          // loading | ready | unavailable
  const [keyRejected, setKeyRejected] = useState(() => mapsAuthFailed());   // Google refused the key for this app's address
  const [follow, setFollow] = useState(true);                  // keep the picked person's pin in view
  const [query, setQuery] = useState('');                       // search box
  const [filter, setFilter] = useState('all');                  // all | moving | stopped | quiet | inactive
  const [shown, setShown] = useState(PAGE_SIZE);                // cards in the list (grows with "Show more")
  const [, setTick] = useState(0);

  const mapDivRef = useRef(null);
  const mapRef = useRef(null);                                  // { map, libs }
  const markersRef = useRef(new Map());                         // trip id -> Marker
  const lineRef = useRef([]);                                   // route overlays
  const circleRef = useRef(null);                               // accuracy circle of the picked trip
  const fittedRef = useRef(false);
  const followRef = useRef(true);
  const routeFitRef = useRef(null);                             // trip id whose route the map was already fitted to

  /* ───────── data ───────── */
  const load = useCallback(async () => {
    try {
      const res = await expenseAPI('/tracking/live');
      setTrips(res?.trips || []);
      setNotSharing(res?.not_sharing || 0);
      setFetchedAt(Date.now());
      setError('');
      return true;
    } catch (err) {
      const msg = err?.message || '';
      setError(/^not found$/i.test(msg)
        ? 'The server does not have live tracking yet. Update and restart (redeploy) the backend, then press Refresh.'
        : (msg || 'Could not load live trips.'));
      return false;
    } finally {
      setLoading(false);
    }
  }, []);

  // Refresh button: ask the server now, re-fetch the picked trip's route, put the map back to its fitted view
  // (all pins, or the whole route of the picked trip) and show that something happened.
  const refresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const [ok, route] = await Promise.all([
        load(),
        selectedId ? expenseAPI(`/tracking/trips/${selectedId}/path`).catch(() => null) : null,
        new Promise((r) => setTimeout(r, 600)),                 // min. 600 ms so the spinner is visible
      ]);
      if (route) setPath(route);
      followRef.current = true;
      setFollow(true);                                          // following was switched off by dragging: switch it on again
      setRefitNonce((n) => n + 1);                              // the effect below re-fits the map once the new data is drawn
      setTick((n) => n + 1);
      if (ok) toast('Live locations updated', 'success');
      else toast('Could not refresh. Please try again.', 'error');
    } finally {
      setRefreshing(false);
    }
  }, [load, refreshing, selectedId, toast]);

  useEffect(() => {
    let stopped = false;
    let timer;
    const loop = async () => {
      if (document.visibilityState === 'visible') await load();
      if (!stopped) timer = setTimeout(loop, POLL_MS);
    };
    loop();
    const onVisible = () => { if (document.visibilityState === 'visible') { load(); setTick((n) => n + 1); } };
    document.addEventListener('visibilitychange', onVisible);
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [load]);

  // "2 min ago" keeps moving between polls.
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const selected = useMemo(() => trips.find((t) => t.expense_id === selectedId) || null, [trips, selectedId]);
  const selectedLastAt = selected?.last?.at || '';
  const routePoints = path && path.expense_id === selectedId ? path.points : null;
  const analysis = useMemo(() => (routePoints ? cleanRoute(routePoints) : null), [routePoints]);          // GPS noise removed
  const line = useMemo(() => (analysis ? routeLine(analysis, selected?.last) : []), [analysis]);           // eslint-disable-line react-hooks/exhaustive-deps
  const heading = useMemo(() => headingOf(line), [line]);
  useEffect(() => { followRef.current = follow; }, [follow]);

  // Age of the newest points = the server's age + the time since this page last asked.
  const extra = Math.max(0, (Date.now() - fetchedAt) / 1000);
  const nowMs = Date.now();
  const healthOf = (t) => silenceOf({ trip: t, extraSeconds: extra, nowMs });
  const movementFor = (t) => movementOf({
    last: t.last,
    ageS: t.last ? t.last.age_seconds + extra : 0,
    analysis: t.expense_id === selectedId ? analysis : null,         // only the picked trip has its route loaded
  });
  const selectedHealth = selected ? healthOf(selected) : null;
  const selectedMove = selected ? movementFor(selected) : null;
  const arrowOn = heading != null && selectedMove?.state === 'moving' && selectedHealth?.level === 'ok';   // arrow only while really moving
  const inactiveKey = trips.filter((t) => healthOf(t).level === 'inactive').map((t) => t.expense_id).join(',');   // silent for hours: pin is faded

  // Search + filter: decides which trips the list on the right and the pins on the map show.
  const statusById = new Map(trips.map((t) => {
    const h = healthOf(t);
    const mv = h.level === 'ok' ? movementFor(t).state : '';
    return [t.expense_id, h.level === 'inactive' ? 'inactive' : h.level !== 'ok' ? 'quiet' : mv === 'moving' ? 'moving' : mv === 'stopped' ? 'stopped' : 'other'];
  }));
  const counts = { all: trips.length, moving: 0, stopped: 0, quiet: 0, inactive: 0 };
  statusById.forEach((st) => { if (counts[st] !== undefined) counts[st] += 1; });
  const needle = query.trim().toLowerCase().replace(/^#/, '');
  const matchesSearch = (t) => !needle
    || String(t.expense_id).includes(needle)
    || (t.employee_name || '').toLowerCase().includes(needle)
    || (t.from || '').toLowerCase().includes(needle);
  const orderedTrips = [...trips].sort((a, b) => Number(statusById.get(a.expense_id) === 'inactive') - Number(statusById.get(b.expense_id) === 'inactive'));   // inactive trips last
  const filteredTrips = orderedTrips.filter((t) => matchesSearch(t) && (filter === 'all' || statusById.get(t.expense_id) === filter));
  const selIdx = selectedId ? filteredTrips.findIndex((t) => t.expense_id === selectedId) : -1;
  const visibleTrips = filteredTrips.slice(0, Math.max(shown, selIdx + 1));                // the picked trip is always in the visible part
  const pinnable = filteredTrips.filter((t) => t.last);
  const pinsCapped = !selected && pinnable.length > MAP_PIN_LIMIT;
  const mapTripsNow = selected
    ? (selected.last ? [selected] : [])
    : pinsCapped ? [...pinnable].sort((a, b) => a.last.age_seconds - b.last.age_seconds).slice(0, MAP_PIN_LIMIT) : pinnable;
  const mapKey = mapTripsNow.map((t) => t.expense_id).join(',');
  const mapTrips = useMemo(() => mapTripsNow, [trips, mapKey]);                            // eslint-disable-line react-hooks/exhaustive-deps

  const addrItems = useMemo(
    () => trips.filter((t) => t.last).map((t) => ({ id: t.expense_id, lat: t.last.lat, lng: t.last.lng })),
    [trips],
  );
  const addresses = useAddresses(addrItems, selectedId, fetchedAt);

  // Picked from somewhere else (the alert list, the dropdown, a link)? Scroll its card into view in the list on the right.
  useEffect(() => {
    if (!selectedId) return;
    document.querySelector('.live-item.is-active')?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [selectedId, loading]);

  // The route of the picked trip; fetched again whenever a newer point arrives.
  useEffect(() => {
    if (!selectedId) { setPath(null); return undefined; }
    let cancelled = false;
    expenseAPI(`/tracking/trips/${selectedId}/path`)
      .then((res) => { if (!cancelled) setPath(res); })
      .catch((err) => { if (!cancelled) console.warn('[live] could not load the route:', err?.message || err); });
    return () => { cancelled = true; };
  }, [selectedId, selectedLastAt]);

  // The picked trip finished (it left the live list): drop the selection.
  useEffect(() => {
    if (selectedId && !loading && !trips.some((t) => t.expense_id === selectedId)) setSelectedId(null);
  }, [trips, selectedId, loading]);

  // Google shows its own "Oops! Something went wrong" box when it refuses the key for this address; explain it here.
  useEffect(() => {
    const onRejected = () => setKeyRejected(true);
    window.addEventListener('maps-auth-failed', onRejected);
    return () => window.removeEventListener('maps-auth-failed', onRejected);
  }, []);

  /* ───────── map ───────── */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const maps = await loadGoogleMaps();
        const [mapsLib, markerLib, core] = await Promise.all([
          maps.importLibrary('maps'), maps.importLibrary('marker'), maps.importLibrary('core'),
        ]);
        if (cancelled || !mapDivRef.current) return;
        const map = new mapsLib.Map(mapDivRef.current, {
          center: { lat: 20.5937, lng: 78.9629 }, zoom: 5,
          mapTypeControl: false, streetViewControl: false, clickableIcons: false, gestureHandling: 'greedy',
        });
        map.addListener('dragstart', () => { followRef.current = false; setFollow(false); });   // the person is looking around: stop following
        mapRef.current = { map, Marker: markerLib.Marker || maps.Marker, Polyline: mapsLib.Polyline, Circle: mapsLib.Circle, Bounds: core.LatLngBounds };
        setMapState('ready');
      } catch (err) {
        console.warn('[live] map unavailable:', err?.message || err);
        if (!cancelled) setMapState('unavailable');
      }
    })();
    const markers = markersRef.current;
    return () => {
      cancelled = true;
      markers.forEach((m) => m.setMap(null));
      markers.clear();
      lineRef.current.forEach((o) => o.setMap(null));
      lineRef.current = [];
      circleRef.current?.setMap(null);
      circleRef.current = null;
      mapRef.current = null;
    };
  }, []);

  const fitAll = useCallback(() => {
    const m = mapRef.current;
    if (!m) return;
    const withPoint = mapTrips;                       // the pins that are drawn (after search / filter)
    if (!withPoint.length) return;
    if (withPoint.length === 1) {
      m.map.setCenter({ lat: withPoint[0].last.lat, lng: withPoint[0].last.lng });
      m.map.setZoom(15);
      return;
    }
    const b = new m.Bounds();
    withPoint.forEach((t) => b.extend({ lat: t.last.lat, lng: t.last.lng }));
    m.map.fitBounds(b, 60);
  }, [mapTrips]);

  // Fit the map to a route, but never zoom in further than a street (a 2-point route would otherwise fill the screen).
  const fitRoute = useCallback((points) => {
    const m = mapRef.current;
    if (!m || !points.length) return;
    if (points.length === 1) { m.map.setCenter(points[0]); m.map.setZoom(16); return; }
    const b = new m.Bounds();
    points.forEach((p) => b.extend(p));
    m.map.fitBounds(b, 60);
    window.google?.maps?.event?.addListenerOnce(m.map, 'idle', () => {
      if ((m.map.getZoom() || 0) > MAX_FIT_ZOOM) m.map.setZoom(MAX_FIT_ZOOM);
    });
  }, []);

  // One marker per trip that has reported a location. When a user is picked, only that user's pin is drawn.
  useEffect(() => {
    const m = mapRef.current;
    if (mapState !== 'ready' || !m) return;
    const markers = markersRef.current;
    const live = new Set();
    for (const t of mapTrips) {
      if (!t.last) continue;
      if (selectedId && t.expense_id !== selectedId) continue;
      live.add(t.expense_id);
      const pos = { lat: t.last.lat, lng: t.last.lng };
      const active = t.expense_id === selectedId;
      let marker = markers.get(t.expense_id);
      if (!marker) {
        marker = new m.Marker({ position: pos, map: m.map, title: t.employee_name });
        marker.addListener('click', () => setSelectedId(t.expense_id));
        markers.set(t.expense_id, marker);
      } else {
        marker.setPosition(pos);
      }
      if (active && arrowOn && window.google?.maps?.SymbolPath) {
        // The picked person: an arrow that points the way the phone is moving.
        marker.setLabel(null);
        marker.setIcon({
          path: window.google.maps.SymbolPath.FORWARD_CLOSED_ARROW,
          scale: 7, rotation: heading,
          fillColor: '#dc2626', fillOpacity: 1, strokeColor: '#ffffff', strokeWeight: 2,
        });
      } else {
        marker.setIcon(null);
        marker.setLabel({ text: initials(t.employee_name), color: '#ffffff', fontWeight: '700', fontSize: '12px' });
      }
      marker.setZIndex(active ? 1000 : 1);
      marker.setOpacity(!active && inactiveKey && inactiveKey.split(',').includes(String(t.expense_id)) ? 0.4 : 1);
    }
    for (const [id, marker] of markers) {
      if (!live.has(id)) { marker.setMap(null); markers.delete(id); }
    }
    if (!fittedRef.current && live.size) { fittedRef.current = true; fitAll(); }
  }, [mapTrips, selectedId, mapState, fitAll, heading, arrowOn, inactiveKey]);

  // Searching or filtering changes which pins are drawn: bring them all into view.
  useEffect(() => {
    if (mapState === 'ready' && !selectedId) fitAll();
  }, [filter, needle, mapState]); // eslint-disable-line react-hooks/exhaustive-deps

  // Accuracy circle around the picked user's current position.
  useEffect(() => {
    const m = mapRef.current;
    if (mapState !== 'ready' || !m) return;
    circleRef.current?.setMap(null);
    circleRef.current = null;
    const last = selected?.last;
    if (!last || !Number.isFinite(last.accuracy) || last.accuracy <= 0) return;
    circleRef.current = new m.Circle({
      map: m.map, center: { lat: last.lat, lng: last.lng }, radius: Math.min(last.accuracy, CIRCLE_MAX_M),
      strokeColor: '#2563eb', strokeOpacity: 0.5, strokeWeight: 1, fillColor: '#2563eb', fillOpacity: 0.12, clickable: false,
    });
  }, [selected, mapState]);

  // A user was picked: go to their pin straight away (the route fits the view once it arrives).
  useEffect(() => {
    const m = mapRef.current;
    if (mapState !== 'ready' || !m || !selectedId) return;
    const last = trips.find((t) => t.expense_id === selectedId)?.last;
    if (last && routeFitRef.current !== selectedId) {
      m.map.setCenter({ lat: last.lat, lng: last.lng });
      m.map.setZoom(16);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, mapState, loading]);

  // Follow: whenever a newer point arrives, bring the picked person back to the middle of the map.
  useEffect(() => {
    const m = mapRef.current;
    const last = selected?.last;
    if (mapState !== 'ready' || !m || !last || !follow) return;
    m.map.panTo({ lat: last.lat, lng: last.lng });
  }, [selectedLastAt, follow, mapState]); // eslint-disable-line react-hooks/exhaustive-deps

  // After Refresh: undo zooming / panning. Picked trip -> fit its whole route again; nobody picked -> fit all pins.
  useEffect(() => {
    const m = mapRef.current;
    if (!refitNonce || mapState !== 'ready' || !m) return;
    if (selectedId) {
      const pts = line.length ? line : (selected?.last ? [{ lat: selected.last.lat, lng: selected.last.lng }] : []);
      routeFitRef.current = selectedId;
      fitRoute(pts);
    } else {
      fitAll();
    }
  }, [refitNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const showAll = useCallback(() => {
    routeFitRef.current = null;
    setSelectedId(null);
    fitAll();
  }, [setSelectedId, fitAll]);

  // The route of the picked trip as a line.
  useEffect(() => {
    const m = mapRef.current;
    if (mapState !== 'ready' || !m) return;
    lineRef.current.forEach((o) => o.setMap(null));
    lineRef.current = [];
    if (!selectedId) { routeFitRef.current = null; return; }
    if (line.length === 0) return;

    const pts = line;                                  // the cleaned route, ending at the phone's current position
    const arrow = window.google?.maps?.SymbolPath
      ? [{
        icon: { path: window.google.maps.SymbolPath.FORWARD_CLOSED_ARROW, scale: 2.5, strokeColor: '#1e3a8a', fillColor: '#1e3a8a', fillOpacity: 1 },
        offset: '40px', repeat: '80px',                        // arrows along the line show which way the phone travelled
      }]
      : undefined;
    const poly = new m.Polyline({ path: pts, map: m.map, strokeColor: '#2563eb', strokeOpacity: 0.9, strokeWeight: 4, icons: arrow });   // (not named `line`: that is the cleaned route above)
    const start = pts.length > 1 ? new m.Marker({ position: pts[0], map: m.map, label: 'S', title: 'Where tracking began' }) : null;
    lineRef.current = start ? [poly, start] : [poly];
    if (routeFitRef.current !== selectedId) {        // fit once per user, so the refresh never fights the person's panning
      routeFitRef.current = selectedId;
      fitRoute(pts);
    }
  }, [line, selectedId, mapState, fitRoute]);

  /* ───────── render ───────── */
  const reporting = trips.filter((t) => t.last).length;
  const classified = trips.map((t) => ({ t, h: healthOf(t) }));
  const bySilence = (x, y) => x.h.quietS - y.h.quietS;                  // shortest silence first = the ones you can still act on
  const quietTrips = classified.filter((x) => ['warn', 'lost', 'never'].includes(x.h.level)).sort(bySilence);
  const inactiveTrips = classified.filter((x) => x.h.level === 'inactive').sort(bySilence);
  const anyLost = quietTrips.some((x) => x.h.level === 'lost' || x.h.level === 'never');
  const overflowNote = (total, filterKey) => (total > ALERT_LIST_MAX ? (
    <li key="more">
      …and {total - ALERT_LIST_MAX} more.{' '}
      <button type="button" className="live-alert-link" onClick={() => { setFilter(filterKey); setQuery(''); setShown(PAGE_SIZE); }}>
        Show them in the list
      </button>
    </li>
  ) : null);
  const onSearchKey = (e) => {
    if (e.key === 'Enter' && filteredTrips[0]) { e.preventDefault(); setSelectedId(filteredTrips[0].expense_id); }
    if (e.key === 'Escape') { setQuery(''); setShown(PAGE_SIZE); }
  };
  const clearFilters = () => { setQuery(''); setFilter('all'); setShown(PAGE_SIZE); };
  const renderQuiet = ({ t, h }) => (
    <li key={t.expense_id}>
      <button type="button" className="live-alert-link" onClick={() => setSelectedId(t.expense_id)}>
        {t.employee_name} #{t.expense_id}
      </button>
      {' — '}{h.text}
    </li>
  );
  const empty = !loading && !trips.length && !error;

  // The map stays mounted while the list is empty (it is only hidden); tell it to re-measure when it comes back.
  useEffect(() => {
    if (!empty && mapState === 'ready') window.google?.maps?.event?.trigger(mapRef.current?.map, 'resize');
  }, [empty, mapState]);

  const headerRight = (
    <button
      type="button"
      className={`btn btn-outline${refreshing ? ' is-loading' : ''}`}
      onClick={refresh}
      disabled={refreshing}
      aria-busy={refreshing}
      title="Get the latest locations now"
    >
      <svg className="icon" aria-hidden="true"><use href="#i-refresh" /></svg>
      <span className="btn-text">{refreshing ? 'Refreshing…' : 'Refresh'}</span>
    </button>
  );

  return (
    <Layout
      title="Live tracking"
      subtitle={loading ? 'Loading…' : `${trips.length} ${trips.length === 1 ? 'trip' : 'trips'} sharing their location · ${reporting} reporting a position${quietTrips.length ? ` · ${quietTrips.length} quiet` : ''}${inactiveTrips.length ? ` · ${inactiveTrips.length} inactive` : ''}`}
      headerRight={headerRight}
    >
      {error && (
        <div className="form-banner banner-error" role="alert" style={{ margin: '0 0 var(--sp-3)' }}>
          <svg className="icon" aria-hidden="true"><use href="#i-alert" /></svg>
          <span>{error}</span>
        </div>
      )}

      {keyRejected && (
        <div className="form-banner banner-warn" role="alert" style={{ margin: '0 0 var(--sp-3)' }}>
          <svg className="icon" aria-hidden="true"><use href="#i-alert" /></svg>
          <span>
            Google Maps did not accept this app&apos;s address (<strong>{window.location.origin}</strong>), so the map cannot show.
            In Google Cloud, open APIs &amp; Services → Credentials → your Maps key → Website restrictions and add
            {' '}<strong>{window.location.origin}/*</strong>, then wait a few minutes. Until then, use the arrow button on a trip to open it in Google Maps.
          </span>
        </div>
      )}

      {quietTrips.length > 0 && (
        <details className={`live-fold ${anyLost ? 'is-error' : 'is-warn'}`} role="alert">
          <summary>
            <svg className="icon" aria-hidden="true"><use href="#i-alert" /></svg>
            <strong>{quietTrips.length === 1 ? '1 trip has gone quiet' : `${quietTrips.length} trips have gone quiet`}</strong>
          </summary>
          <div className="live-fold-body">
            <ul className="live-alert-list">{quietTrips.slice(0, ALERT_LIST_MAX).map(renderQuiet)}{overflowNote(quietTrips.length, 'quiet')}</ul>
            <span className="live-alert-hint">
              The phone may be switched off, without signal, short of battery, or the employee closed the app or stopped tracking.
              Call the employee to check.
            </span>
          </div>
        </details>
      )}

      {inactiveTrips.length > 0 && (
        <details className="live-inactive">
          <summary>
            {inactiveTrips.length === 1 ? '1 trip has' : `${inactiveTrips.length} trips have`} been silent for {durationText(SILENCE.inactiveS)} or more
            {' — '}probably not ended
          </summary>
          <ul className="live-alert-list">{inactiveTrips.slice(0, ALERT_LIST_MAX).map(renderQuiet)}{overflowNote(inactiveTrips.length, 'inactive')}</ul>
          <p className="live-note">
            These are most likely trips the employee forgot to end. Ask them to tap End trip (the trip then leaves this page),
            or check whether the phone is switched off. If the phone sends a location again, the trip returns to the normal list by itself.
          </p>
        </details>
      )}

      {empty && (
        <div className="card">
          <EmptyState
            icon="i-route"
            title="No trips are sharing their location"
            text="A trip appears here after the employee submits it and taps “Allow tracking”."
          />
        </div>
      )}

      <div className="live-grid" hidden={empty}>
          <div className="live-map-col">
            <div className="live-toolbar">
              <div className="live-filter">
                <div className="form-group live-search">
                  <label htmlFor="live-search" className="sr-only">Find a trip</label>
                  <span className="input-affix">
                    <svg className="icon affix" aria-hidden="true"><use href="#i-search" /></svg>
                    <input
                      id="live-search"
                      type="search"
                      value={query}
                      placeholder="Find an employee, trip number or place…"
                      autoComplete="off"
                      onChange={(e) => { setQuery(e.target.value); setShown(PAGE_SIZE); }}
                      onKeyDown={onSearchKey}
                    />
                  </span>
                </div>
                <div className="chip-row live-chips" role="group" aria-label="Filter trips by status">
                  {FILTERS.map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      className="chip live-chip"
                      aria-pressed={filter === f.key}
                      onClick={() => { setFilter(f.key); setShown(PAGE_SIZE); }}
                    >
                      {f.label} <span className="live-chip-count">{counts[f.key]}</span>
                    </button>
                  ))}
                </div>
                {(needle || filter !== 'all' || pinsCapped) && (
                  <p className="live-note live-filter-summary" role="status">
                    {filteredTrips.length} of {trips.length} {trips.length === 1 ? 'trip' : 'trips'}
                    {pinsCapped ? ` · the map shows the ${MAP_PIN_LIMIT} most recently updated` : ''}
                    {(needle || filter !== 'all') && (
                      <button type="button" className="live-alert-link" onClick={clearFilters}>Clear</button>
                    )}
                  </p>
                )}
              </div>
            </div>
            <div className="live-map" ref={mapDivRef} hidden={mapState === 'unavailable'} />
            {mapState === 'unavailable' && (
              <p className="live-note">The map could not load. Use “Open in Google Maps” on a trip to see where it is.</p>
            )}
            <div className="live-map-actions">
              <button type="button" className="btn btn-outline btn-sm" onClick={showAll}>
                Show all trips
              </button>
              {selected && (
                <>
                  <button
                    type="button"
                    className={`btn btn-sm ${follow ? 'btn-primary' : 'btn-outline'}`}
                    onClick={() => setFollow((v) => !v)}
                    aria-pressed={follow}
                  >
                    {follow ? 'Following live position' : 'Follow live position'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() => { setFollow(false); fitRoute(line); }}
                    disabled={!line.length}
                  >
                    Fit whole route
                  </button>
                  <span className="live-note" style={{ margin: 0 }}>Showing only <strong>{selected.employee_name}</strong>.</span>
                </>
              )}
            </div>

            {selected && (() => {
              const f = freshness(selected, extra, selectedHealth);
              const hasPath = path && path.expense_id === selected.expense_id;
              const last = selected.last;
              const speedKmh = last && last.speed != null && last.speed >= 0.5 ? Math.round(last.speed * 3.6) : null;
              const thinned = hasPath && path.count > path.points.length;      // the server thinned a very long route: use its own total
              const distanceText = !hasPath
                ? '…'
                : thinned ? `${formatDistance(path.distance_km * 1000)} (approx.)` : `${formatDistance(analysis.distanceM)} (GPS noise removed)`;
              const headingText = arrowOn ? `${compassName(heading)} (${Math.round(heading)}°)` : selectedMove.state === 'stopped' ? 'Stopped' : '—';
              const address = addresses[selected.expense_id];
              return (
                <section className="live-detail" aria-label={`Details for ${selected.employee_name}`}>
                  <div className="live-detail-head">
                    <span className="avatar avatar-sm" aria-hidden="true">{initials(selected.employee_name)}</span>
                    <div>
                      <div className="live-item-name">{selected.employee_name}</div>
                      <div className="live-item-sub">#{selected.expense_id} · {selected.type}{selected.from ? ` · from ${selected.from}` : ''}</div>
                    </div>
                    <span className={`live-badge is-${f.tone}`}><span className="live-dot" aria-hidden="true" />{last ? `Last update ${f.label}` : f.label}</span>
                  </div>
                  <dl className="live-stats">
                    <div><dt>Status</dt><dd><StatusChip move={selectedMove} health={selectedHealth} speed={speedKmh} /></dd></div>
                    <div><dt>Started</dt><dd>{formatDateTime(selected.started_at)}</dd></div>
                    <div><dt>Distance so far</dt><dd>{distanceText}</dd></div>
                    <div><dt>Points</dt><dd>{hasPath ? `${path.count} (${analysis.kept.length} on the route)` : selected.points}</dd></div>
                    <div><dt>Speed</dt><dd>{speedKmh != null ? `${speedKmh} km/h` : last ? '0 km/h' : '—'}</dd></div>
                    <div><dt>Heading</dt><dd>{headingText}</dd></div>
                    <div><dt>Accuracy</dt><dd>{(last && formatAccuracy(last.accuracy)) || '—'}</dd></div>
                    <div>
                      <dt>Position</dt>
                      <dd>{last ? <a href={mapUrl(last.lat, last.lng)} target="_blank" rel="noopener noreferrer">Open in Google Maps</a> : 'Waiting for first location'}</dd>
                    </div>
                    {last && (
                      <div className="live-stats-wide">
                        <dt>Near</dt>
                        <dd className="live-near" title={address?.full || ''}>{address ? address.short : 'Looking up the address…'}</dd>
                      </div>
                    )}
                  </dl>
                  {selectedHealth.level !== 'ok' && (
                    <p className={`live-note${selectedHealth.level === 'inactive' ? '' : ' live-item-warn'}`} role="status">
                      {capFirst(selectedHealth.text)}{selectedHealth.level === 'inactive' ? ' — probably a trip that was never ended' : ''}.
                    </p>
                  )}
                </section>
              );
            })()}
          </div>

          <ul className="live-list" aria-label="Trips in progress">
            {loading && <li className="live-item is-loading"><span className="skeleton" style={{ width: '60%' }} /></li>}
            {visibleTrips.map((t) => {
              const h = healthOf(t);
              const mv = movementFor(t);
              const f = freshness(t, extra, h);
              const active = t.expense_id === selectedId;
              const addr = addresses[t.expense_id];
              const kmh = t.last && t.last.speed != null && t.last.speed >= 0.5 ? Math.round(t.last.speed * 3.6) : null;
              return (
                <li key={t.expense_id}>
                  <button
                    type="button"
                    className={`live-item${active ? ' is-active' : ''}`}
                    onClick={() => setSelectedId(active ? null : t.expense_id)}
                    aria-expanded={active}
                  >
                    <span className="avatar avatar-sm" aria-hidden="true">{initials(t.employee_name)}</span>
                    <span className="live-item-main">
                      <span className="live-item-name">{t.employee_name}</span>
                      <span className="live-item-sub">
                        #{t.expense_id} · {t.type}{active && t.from ? ` · from ${t.from}` : ''}
                      </span>
                      {active && <span className="live-item-sub">Started {formatDateTime(t.started_at)}</span>}
                      <span className={`live-badge is-${f.tone}`}>
                        <span className="live-dot" aria-hidden="true" />
                        {t.last ? `Last update ${f.label}` : f.label}
                      </span>
                      {(h.level !== 'ok' || mv.state === 'moving' || mv.state === 'stopped') && (
                        <span className="live-item-flags">
                          <StatusChip move={mv} health={h} speed={kmh} />
                        </span>
                      )}
                      {active && h.level !== 'ok' && (
                        <span className={h.level === 'inactive' ? 'live-item-sub' : 'live-item-warn'}>
                          {capFirst(h.text)}{h.level === 'inactive' ? ' — probably not ended' : ''}
                        </span>
                      )}
                      {active && addr && <span className="live-item-sub live-near" title={addr.full}>Near {addr.short}</span>}
                      {active && t.last && (
                        <span className="live-item-sub">
                          {formatAccuracy(t.last.accuracy) || 'accuracy unknown'}
                          {t.last.speed != null && t.last.speed >= 0.5 ? ` · ${Math.round(t.last.speed * 3.6)} km/h` : ''}
                          {` · ${t.points} ${t.points === 1 ? 'point' : 'points'}`}
                        </span>
                      )}
                    </span>
                    {t.last && (
                      <a
                        className="live-item-link"
                        href={mapUrl(t.last.lat, t.last.lng)}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        title="Open in Google Maps"
                      >
                        <svg className="icon" aria-hidden="true"><use href="#i-external" /></svg>
                        <span className="sr-only">Open in Google Maps</span>
                      </a>
                    )}
                  </button>
                </li>
              );
            })}
            {!loading && trips.length > 0 && filteredTrips.length === 0 && (
              <li className="live-list-empty">
                No trips match{needle ? ` “${query.trim()}”` : ''}{filter !== 'all' ? ` in “${FILTERS.find((f) => f.key === filter).label}”` : ''}.{' '}
                <button type="button" className="live-alert-link" onClick={clearFilters}>Clear search and filters</button>
              </li>
            )}
            {filteredTrips.length > visibleTrips.length && (
              <li className="live-list-more">
                <button type="button" className="btn btn-outline btn-sm" onClick={() => setShown((n) => n + PAGE_SIZE)}>
                  Show {Math.min(PAGE_SIZE, filteredTrips.length - visibleTrips.length)} more
                </button>
                <span className="live-note" style={{ margin: 0 }}>{filteredTrips.length - visibleTrips.length} not shown</span>
              </li>
            )}
          </ul>
      </div>

      {notSharing > 0 && (
        <p className="live-note" role="status" style={{ marginTop: 'var(--sp-3)' }}>
          {notSharing === 1
            ? '1 other trip is in progress but is not sharing its location.'
            : `${notSharing} other trips are in progress but are not sharing their location.`}
        </p>
      )}

      {trips.length > 0 && reporting === 0 && (
        <p className="live-note" role="status" style={{ marginTop: 'var(--sp-3)' }}>
          No trip has sent a location yet. The employee has to open the app (or the website) while the trip is in progress,
          tap “Allow tracking”, and allow location on the phone or browser.
        </p>
      )}

      <p className="live-note" style={{ marginTop: 'var(--sp-3)' }}>
        A phone sends a new point after it moves about 10 metres, plus a short “still here” message every few minutes while it is parked.
        If neither arrives for 12 minutes (5 minutes if the phone was moving), the trip is flagged as quiet. After 3 hours of silence it is treated as a trip nobody ended. Distance and status ignore GPS drift, so a phone lying still stays at 0 m.
      </p>
    </Layout>
  );
}