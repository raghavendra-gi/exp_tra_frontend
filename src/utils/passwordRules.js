/*
 * Rules and small helpers for the "forgot password" screens.
 * The password rules are the same ones the server enforces (app/password_reset.py), so a person is told
 * about a problem before anything is sent.
 */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX_BYTES = 72;        // bcrypt ignores everything after 72 bytes

/** '' when the password is fine, otherwise what is wrong with it. */
export function passwordProblem(password) {
  const s = String(password ?? '');
  if (s.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters for the password.`;
  if (new TextEncoder().encode(s).length > PASSWORD_MAX_BYTES) return 'The password is too long (72 characters at most).';
  return '';
}

/** "123 456", "123-456" and pasted text all become digits only (at most 6). */
export function cleanCode(value) {
  return String(value ?? '').replace(/\D/g, '').slice(0, 6);
}

/**
 * The text to show for a failed request. The API client puts the server's `detail` in err.message;
 * for validation errors that is an object, which would print as "[object Object]".
 */
export function friendlyError(err, fallback) {
  const message = String(err?.message ?? '').trim();
  if (!message || /\[object Object\]/.test(message)) return fallback;
  return message;
}
