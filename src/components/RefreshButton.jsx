import { useEffect, useRef, useState } from 'react';
import './refreshButton.css';

/*
 * Refresh button for the filter rows (Dashboard, All expenses, Manage users, Location log). It replaces the old "Clear"
 * button and appears in the same situation: only while a filter is chosen (`show`). One click puts the screen back to the
 * regular view (every filter off) AND loads the latest data; the page passes that in as `onRefresh`.
 *
 * It shows only the icon, no text. The name is still there for screen readers (aria-label) and as a tooltip (title).
 * While loading, the icon turns.
 *
 *   <RefreshButton onRefresh={refresh} busy={refreshing} show={filtersOn} />
 *
 * Clicking resets the filters, so `show` turns false at once. The button stays on screen as "Refreshing…" until the data
 * has loaded (so there is feedback), then goes away. It does NOT appear for the quiet background reload a page does when it
 * opens: it only stays for a refresh that this button started.
 */

// Circular arrow (filled, like the other icons of the app). Drawn here so the button does not depend on the icon sprite.
const REFRESH_PATH = 'M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z';

export default function RefreshButton({ onRefresh, busy = false, show = true, label = 'Refresh' }) {
  const [pending, setPending] = useState(false);   // a refresh started by this button is still running
  const started = useRef(false);                   // ...and the page has reported "busy" for it

  useEffect(() => {
    if (!pending) return undefined;
    if (busy) { started.current = true; return undefined; }
    if (started.current) { started.current = false; setPending(false); return undefined; }   // loading finished
    const t = setTimeout(() => setPending(false), 800);    // the page never reported busy: do not stay on screen
    return () => clearTimeout(t);
  }, [pending, busy]);

  if (!show && !pending) return null;

  const handleClick = () => {
    setPending(true);
    onRefresh();
  };

  return (
    <button
      type="button"
      className={`btn btn-outline btn-sm refresh-btn${busy ? ' is-busy' : ''}`}
      onClick={handleClick}
      disabled={busy}
      aria-busy={busy}
      aria-label={busy ? 'Refreshing…' : label}
      title={busy ? 'Refreshing…' : `${label}: reset the filters and load the latest data`}
    >
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={REFRESH_PATH} /></svg>
    </button>
  );
}
