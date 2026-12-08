import { useState } from 'react';

/*
 * Shared pieces of the "forgot password" screens. They reuse the sign-in page's markup and CSS classes
 * (login-wrap, login-box, lf-field …) so the three screens look and behave the same.
 */

const svgProps = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': 'true',
};

export const UserIcon = () => (
  <svg className="lf-icon" {...svgProps}><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7" /></svg>
);
export const LockIcon = () => (
  <svg className="lf-icon" {...svgProps}><rect x="4.5" y="10.5" width="15" height="10" rx="2.5" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" /></svg>
);
export const CodeIcon = () => (
  <svg className="lf-icon" {...svgProps}><path d="M4 9h16M4 15h16M10 3L8 21M16 3l-2 18" /></svg>
);
export const EyeIcon = () => (
  <svg className="lf-eye-svg" {...svgProps}><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>
);
export const EyeOffIcon = () => (
  <svg className="lf-eye-svg" {...svgProps}><path d="M10.7 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7c1.7 0 3.2-.4 4.5-1" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18" /></svg>
);
export const ArrowIcon = () => (
  <svg className="lf-arrow" {...svgProps} strokeWidth={2}><path d="M5 12h14M13 6l6 6-6 6" /></svg>
);

/** The card the forgot / reset screens sit in: logo, title and an optional line of explanation (compact spacing). */
export function AuthShell({ label, title, subtitle, children }) {
  return (
    <section className="page active" aria-label={label}>
      <div className="login-wrap">
        <div className="login-box is-compact">
          <img className="login-logo" src="/login-logo.png" alt="" width="72" height="72" decoding="async" />
          <h1 className={subtitle ? undefined : 'login-title-only'}>{title}</h1>
          {subtitle && <p className="login-sub">{subtitle}</p>}
          {children}
        </div>
      </div>
    </section>
  );
}

/** kind: 'error' (red, announced at once) | 'info' (blue, polite). */
export function Banner({ kind = 'error', children }) {
  return (
    <div className={`form-banner banner-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <svg className="icon" aria-hidden="true"><use href={kind === 'error' ? '#i-alert' : '#i-info'} /></svg>
      <span>{children}</span>
    </div>
  );
}

/** A password box with a show / hide button. */
export function PasswordField({ id, label, value, onChange, disabled, placeholder, autoFocus, describedBy }) {
  const [show, setShow] = useState(false);
  return (
    <div className="form-group">
      <label htmlFor={id}>{label}</label>
      <div className="pw-wrap lf-field">
        <LockIcon />
        <input
          type={show ? 'text' : 'password'}
          id={id}
          name={id}
          required
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete="new-password"
          autoFocus={autoFocus}
          disabled={disabled}
          aria-describedby={describedBy}
        />
        <button
          type="button"
          className="pw-toggle"
          onClick={() => setShow((s) => !s)}
          aria-label={show ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={show}
        >
          {show ? <EyeOffIcon /> : <EyeIcon />}
        </button>
      </div>
    </div>
  );
}
