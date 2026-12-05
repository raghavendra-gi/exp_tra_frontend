import { useEffect, useMemo, useRef, useState } from 'react';
import Modal from './Modal';
import { expenseAPI } from '../api/client';
import { loadGoogleMaps } from '../utils/mapsLoader';
import { formatDateTime } from '../utils/format';
import { durationText, formatDistance } from '../utils/tripAnalysis';
import { summarizeTrail } from '../utils/tripTrail';
import './tripTrailModal.css';

/*
 * The route a trip REALLY travelled: the GPS points the employee's phone sent while the trip was In Progress.
 * (The "Route" button next to it shows the PLANNED road route from the start to the destination instead.)
 *
 *   trip = { id, title, employee, claimedKm }
 *
 * Shows the cleaned path with direction arrows, where the employee stopped and for how long, stretches where the phone sent
 * nothing (dashed: the path there is unknown), and the claimed distance against the tracked one. Works without the map:
 * the numbers and lists are still shown if Google Maps cannot load.
 */
const BLUE = '#2563eb';
const AMBER = '#d97706';

const clock = (ms) => formatDateTime(new Date(ms).toISOString());

export default function TripTrailModal({ trip, onClose }) {
  const mapDivRef = useRef(null);
  const mapRef = useRef(null);          // { map, Marker, Polyline, Bounds, symbols }
  const overlaysRef = useRef([]);

  const [loadState, setLoadState] = useState('loading');     // loading | ready | error
  const [error, setError] = useState('');
  const [data, setData] = useState(null);
  const [mapState, setMapState] = useState('loading');       // loading | ready | unavailable

  /* 1. The trail from the server. */
  useEffect(() => {
    let cancelled = false;
    setLoadState('loading');
    expenseAPI(`/tracking/trips/${trip.id}/path`)
      .then((res) => { if (!cancelled) { setData(res); setLoadState('ready'); } })
      .catch((err) => {
        if (cancelled) return;
        console.error('[TripTrailModal] could not load the trail:', err);
        setError(err?.message || 'The GPS trail could not be loaded.');
        setLoadState('error');
      });
    return () => { cancelled = true; };
  }, [trip.id]);

  const summary = useMemo(
    () => (data ? summarizeTrail(data.points, { claimedKm: trip.claimedKm, count: data.count }) : null),
    [data, trip.claimedKm],
  );
  const hasTrail = !!summary?.usable;

  /* 2. The map (created once, before the data arrives). */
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
          center: { lat: 20.5937, lng: 78.9629 },
          zoom: 5,
          mapTypeControl: false,
          streetViewControl: false,
          clickableIcons: false,
          gestureHandling: 'cooperative',
        });
        mapRef.current = {
          map,
          Marker: markerLib.Marker || maps.Marker,
          Polyline: mapsLib.Polyline,
          Bounds: core.LatLngBounds,
          symbols: core.SymbolPath || window.google?.maps?.SymbolPath,
        };
        setMapState('ready');
      } catch (err) {
        console.warn('[TripTrailModal] map unavailable:', err?.message || err);
        if (!cancelled) setMapState('unavailable');
      }
    })();
    return () => {
      cancelled = true;
      overlaysRef.current.forEach((o) => o.setMap?.(null));
      overlaysRef.current = [];
      mapRef.current = null;
    };
  }, []);

  /* 3. Draw the trail when both the map and the data are ready. */
  useEffect(() => {
    const m = mapRef.current;
    if (mapState !== 'ready' || !m || !hasTrail) return;
    overlaysRef.current.forEach((o) => o.setMap?.(null));
    overlaysRef.current = [];
    const { map, Marker, Polyline, Bounds, symbols } = m;
    const add = (o) => { overlaysRef.current.push(o); return o; };

    const arrow = symbols
      ? [{ icon: { path: symbols.FORWARD_CLOSED_ARROW, scale: 2.5, strokeColor: '#1e3a8a', fillColor: '#1e3a8a', fillOpacity: 1 }, offset: '40px', repeat: '90px' }]
      : undefined;
    summary.sections.forEach((section) => {
      if (section.length > 1) add(new Polyline({ path: section, map, strokeColor: BLUE, strokeOpacity: 0.95, strokeWeight: 5, icons: arrow }));
    });
    summary.gaps.forEach((g) => {                       // dashed: nothing was recorded here, so this is NOT the road taken
      add(new Polyline({
        path: [g.from, g.to], map, strokeOpacity: 0,
        icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: AMBER, scale: 3 }, offset: '0', repeat: '12px' }],
      }));
    });
    summary.stops.forEach((s) => {
      add(new Marker({
        position: { lat: s.lat, lng: s.lng }, map, zIndex: 5,
        title: `Stopped ${durationText(s.seconds)}`,
        label: { text: 'P', color: '#ffffff', fontSize: '10px', fontWeight: '700' },
        icon: symbols ? { path: symbols.CIRCLE, scale: 9, fillColor: AMBER, fillOpacity: 1, strokeColor: '#ffffff', strokeWeight: 2 } : undefined,
      }));
    });
    add(new Marker({ position: { lat: summary.start.lat, lng: summary.start.lng }, map, label: 'A', title: 'Start (first GPS point)', zIndex: 10 }));
    if (summary.moved) add(new Marker({ position: { lat: summary.end.lat, lng: summary.end.lng }, map, label: 'B', title: 'End (last position)', zIndex: 10 }));

    if (!summary.moved) { map.setCenter({ lat: summary.start.lat, lng: summary.start.lng }); map.setZoom(16); return; }
    const bounds = new Bounds();
    summary.kept.forEach((p) => bounds.extend({ lat: p.lat, lng: p.lng }));
    map.fitBounds(bounds, 40);
  }, [mapState, summary, hasTrail]);

  const showOnMap = (lat, lng) => {
    const m = mapRef.current;
    if (!m) return;
    m.map.panTo({ lat, lng });
    m.map.setZoom(16);
  };

  const claim = summary?.claim;
  const claimLower = claim && claim.diffPct < 0;
  const gapNote = summary && summary.gaps.length > 0;

  return (
    <Modal isOpen onClose={onClose} title={trip.title} size="lg">
      <div className="modal-body trail">
        <p className="field-hint trail-intro">
          <strong>{trip.employee}</strong> · the route the phone actually recorded during the trip. The <strong>Route</strong> button shows the
          planned road route instead.
        </p>

        {loadState === 'loading' && (
          <div className="route-status is-loading">
            <svg className="icon"><use href="#i-spinner" /></svg>
            <span>Loading the GPS trail…</span>
          </div>
        )}
        {loadState === 'error' && (
          <div className="route-status is-error" role="alert">
            <svg className="icon"><use href="#i-alert" /></svg>
            <span>{error}</span>
          </div>
        )}

        {loadState === 'ready' && !hasTrail && (
          <div className="trail-empty" role="status">
            <strong>{data?.count ? 'The recorded GPS points were too inaccurate to draw a route.' : 'No GPS trail was recorded for this trip.'}</strong>
            <span>
              A trail exists only when the employee allowed live tracking while the trip was in progress and the phone could send its
              location. Trails are kept for 60 days after the trip.
            </span>
          </div>
        )}

        {hasTrail && (
          <>
            <div className="route-stats trail-stats">
              <div className="route-stat rs-primary">
                <div className="rs-label"><svg className="icon"><use href="#i-road" /></svg> Distance travelled</div>
                <div className="rs-value">{summary.moved ? formatDistance(summary.distanceM) : 'Did not move'}</div>
                {summary.gapMetres > 0 && (
                  <div className="field-hint">includes {formatDistance(summary.gapMetres)} straight across a gap with no data</div>
                )}
              </div>
              <div className="route-stat">
                <div className="rs-label"><svg className="icon"><use href="#i-clock" /></svg> Tracked for</div>
                <div className="rs-value">{summary.trackedS != null ? durationText(summary.trackedS) : '—'}</div>
                {summary.firstMs != null && <div className="field-hint">{clock(summary.firstMs)} → {clock(summary.lastMs)}</div>}
              </div>
              <div className="route-stat">
                <div className="rs-label"><svg className="icon"><use href="#i-gauge" /></svg> Moving</div>
                <div className="rs-value">{summary.movingS >= 60 ? durationText(summary.movingS) : '—'}</div>
                {summary.avgKmh != null && <div className="field-hint">average {Math.round(summary.avgKmh)} km/h</div>}
              </div>
              <div className="route-stat">
                <div className="rs-label"><svg className="icon"><use href="#i-pin" /></svg> Stops</div>
                <div className="rs-value">{summary.stops.length}</div>
                {summary.stops.length > 0 && (
                  <div className="field-hint">{durationText(summary.stops.reduce((n, s) => n + s.seconds, 0))} in total</div>
                )}
              </div>
            </div>

            {claim && (
              <div className={`form-banner trail-claim ${claim.level === 'ok' ? '' : 'banner-warn'}`} role="status">
                <svg className="icon" aria-hidden="true"><use href={claim.level === 'ok' ? '#i-check' : '#i-alert'} /></svg>
                <span>
                  {claim.level === 'ok' ? (
                    <>Matches the expense: <strong>{claim.claimedKm.toFixed(1)} km</strong> claimed, <strong>{claim.trackedKm.toFixed(1)} km</strong> tracked
                      ({claim.diffPct > 0 ? '+' : ''}{Math.round(claim.diffPct)}%).</>
                  ) : (
                    <>Tracked distance is <strong>{Math.abs(Math.round(claim.diffPct))}% {claimLower ? 'lower' : 'higher'}</strong> than the expense:{' '}
                      <strong>{claim.claimedKm.toFixed(1)} km</strong> claimed, <strong>{claim.trackedKm.toFixed(1)} km</strong> tracked.
                      {claimLower && gapNote ? ' Stretches with no GPS data (below) may explain part of the difference.' : ''}
                      {claimLower && !gapNote ? ' The claimed distance may come from the planned route rather than the road actually driven.' : ''}</>
                  )}
                </span>
              </div>
            )}
          </>
        )}

        {/* Always mounted so the map can attach to it. */}
        <div className="route-map trail-map" ref={mapDivRef} hidden={mapState === 'unavailable' || !hasTrail} />
        {mapState === 'unavailable' && hasTrail && (
          <p className="route-note" style={{ marginLeft: 0 }}>The map preview is unavailable here (Google Maps could not load), but the details below are complete.</p>
        )}

        {hasTrail && (
          <>
            <ul className="trail-legend" aria-label="Map key">
              <li><span className="trail-swatch is-line" /> route followed</li>
              <li><span className="trail-swatch is-dash" /> no GPS data (straight line, not the road taken)</li>
              <li><span className="trail-swatch is-stop">P</span> stop</li>
              <li><span className="trail-swatch is-pin">A</span> start <span className="trail-swatch is-pin">B</span> end</li>
            </ul>

            {summary.stops.length > 0 && (
              <section className="trail-section">
                <h3>Stops</h3>
                <ul className="trail-list">
                  {summary.stops.map((s) => (
                    <li key={`${s.fromMs}-${s.atEnd ? 'end' : 'mid'}`}>
                      <span>
                        <strong>{durationText(s.seconds)}</strong>
                        {s.atEnd ? ' at the end of the trip' : ''} · {clock(s.fromMs)} – {clock(s.toMs)}
                      </span>
                      {mapState === 'ready' && (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => showOnMap(s.lat, s.lng)}>Show on map</button>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {summary.gaps.length > 0 && (
              <section className="trail-section">
                <h3>No GPS data</h3>
                <ul className="trail-list">
                  {summary.gaps.map((g) => (
                    <li key={g.fromMs}>
                      <span>
                        <strong>{durationText(g.seconds)}</strong> with nothing received · {clock(g.fromMs)} – {clock(g.toMs)} ·
                        the position changed by {formatDistance(g.metres)}
                      </span>
                      {mapState === 'ready' && (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => showOnMap((g.from.lat + g.to.lat) / 2, (g.from.lng + g.to.lng) / 2)}>
                          Show on map
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
                <p className="field-hint">The phone may have been switched off, without signal, or the app was closed during these stretches.</p>
              </section>
            )}

            {(summary.thinned || summary.ignored > 0) && (
              <p className="field-hint trail-notes">
                {summary.thinned ? 'This was a long trip, so the map shows a simplified version of the route. ' : ''}
                {summary.ignored > 0 ? `${summary.ignored} GPS readings were ignored as noise (the phone standing still, or a weak signal).` : ''}
              </p>
            )}
          </>
        )}

        <div className="route-actions" style={{ padding: '12px 0 0' }}>
          <button type="button" className="btn btn-outline" onClick={onClose} style={{ marginLeft: 'auto' }}>Close</button>
        </div>
      </div>
    </Modal>
  );
}