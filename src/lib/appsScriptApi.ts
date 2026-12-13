import { WEB_APP_URL } from '../data/initialData';

// =============================================================
// SHARED GOOGLE APPS SCRIPT CLIENT (main e-Accounts backend)
//
// One fixed, known endpoint for every authenticated call. There
// is deliberately no way to override it from the UI or from
// browser storage: any endpoint saved by an older version is
// purged on load and again before every request.
//
// Every authenticated action is a single POST with a text/plain
// JSON body of the shape { pin, action, command: action, data }.
// The PIN therefore never appears in a URL, and every action
// parameter travels inside the nested `data` object (the Apps
// Script doPost rule: parameters outside `data` arrive blank).
// Requests are never retried automatically — a mutation whose
// outcome is unknown must not be sent a second time.
// =============================================================

/** Fixed production endpoint for the main Apps Script backend. */
export const APPS_SCRIPT_ENDPOINT = WEB_APP_URL;

const STORED_ENDPOINT_KEY = 'gvtiw_admin_web_app_url';

/** Remove any endpoint override persisted by an older version. */
export function purgeStoredAppsScriptEndpoint(): void {
  try {
    localStorage.removeItem(STORED_ENDPOINT_KEY);
  } catch {
    // Safe fallback in restricted environments
  }
}

// Purge on load, before any module can act on a stored override.
purgeStoredAppsScriptEndpoint();

export function getSessionPin(): string {
  try {
    return sessionStorage.getItem('gvtiw_active_session_pin') || '';
  } catch {
    return '';
  }
}

export function isGuestSession(): boolean {
  try {
    return sessionStorage.getItem('gvtiw_session_role') === 'guest';
  } catch {
    return false;
  }
}

export interface AppsScriptResult {
  ok: boolean;
  status: number;
  // Parsed JSON body, or null when the response was not usable JSON.
  json: any;
}

/**
 * Single authenticated Apps Script call: POST-only, PIN in the body,
 * all parameters nested inside `data`, no retries.
 *
 * `options.pin` lets a caller pass the PIN it already holds (for
 * example the PIN just typed at the lock screen); when it is empty
 * the active session PIN is used. Network failures reject, exactly
 * as the underlying fetch did, so callers keep their error handling.
 */
export async function appsScriptPost(
  action: string,
  data: Record<string, unknown> = {},
  options: { pin?: string; signal?: AbortSignal } = {}
): Promise<AppsScriptResult> {
  purgeStoredAppsScriptEndpoint();
  const pin = options.pin && options.pin.trim() ? options.pin : getSessionPin();
  const res = await fetch(APPS_SCRIPT_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ pin, action, command: action, data }),
    signal: options.signal,
  });
  const json = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, json };
}

/**
 * Public connectivity ping: a plain GET on the fixed endpoint with
 * no action and no PIN. This is the only GET to the main backend.
 */
export async function pingAppsScriptEndpoint(): Promise<AppsScriptResult> {
  purgeStoredAppsScriptEndpoint();
  const res = await fetch(APPS_SCRIPT_ENDPOINT, { method: 'GET' });
  // A non-JSON OK reply rejects, as the old inline ping did.
  const json = res.ok ? await res.json() : null;
  return { ok: res.ok, status: res.status, json };
}

// -------------------------------------------------------------
// LOCK: sensitive-cache clearing
//
// Locking the session must not leave financial data or payee
// identifiers behind in browser storage. The prefixes below
// cover every financial/CNIC cache the app writes (live vouchers,
// cashbooks, accounts and head maps, the dashboard stores, TFC
// challans, audits, backup timestamps and the old endpoint/PIN
// keys), including older versioned keys. Theme and logos are
// preferences, not data, and are preserved.
//
// Deliberately NOT cleared: reconciliation manual working,
// bank-statement figures, as-on dates, custom receipts, deleted
// serials and voucher draft. Those are local-only working data,
// not refetchable cache; deleting them on Lock could irreversibly
// lose Kashif's working and change displayed figures. They remain
// in this browser's storage after lock until a later approved
// shared-backend phase moves them off the browser.
// -------------------------------------------------------------

const PRESERVED_LOCAL_KEYS = new Set([
  'gvtiw_theme',
  'gvtiw_custom_logo',
  'tevta_custom_logo',
  'gop_custom_logo',
]);

const SENSITIVE_LOCAL_PREFIXES = [
  'gvtiw_live_', // live vouchers / cashbooks / accounts / head openings & budgets / sync ts
  'gvtiw_tevta_live_cashbooks',
  'gvtiw_accounts_store',
  'gvtiw_vouchers_store',
  'gvtiw_audits_store',
  'gvtiw_tfc_', // TFC challans
  'gvtiw_latest_activity_ts',
  'gvtiw_spotlight_code',
  'gvtiw_last_backup_ts',
  'gvtiw_backup_enabled',
  'gvtiw_admin_web_app_url',
  'gvtiw_admin_custom_pin',
  'gvtiw_admin_session',
];

/**
 * Clear the session PIN/role and every sensitive local cache.
 * Theme and logo preferences survive. Callers also reset their
 * in-memory copies (payee list, payment evidence, dashboard data).
 */
export function clearSensitiveCachesOnLock(): void {
  try {
    sessionStorage.removeItem('gvtiw_active_session_pin');
    sessionStorage.removeItem('gvtiw_session_role');
    sessionStorage.removeItem('gvtiw_admin_session');
  } catch {
    // Safe fallback in restricted environments
  }
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || PRESERVED_LOCAL_KEYS.has(key)) continue;
      if (SENSITIVE_LOCAL_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        doomed.push(key);
      }
    }
    doomed.forEach((key) => localStorage.removeItem(key));
  } catch {
    // Safe fallback in restricted environments
  }
}
