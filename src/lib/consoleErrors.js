/**
 * Structured ANDES-* error codes, readable message extraction, and diagnostic normalization.
 */

export const ERROR_CATALOG = {
  'ANDES-FS-400': {
    severity: 'warn',
    title: 'Invalid request data',
    message: 'One or more fields were rejected before saving.',
    hint: 'Check highlighted values and try again.',
  },
  'ANDES-FS-403': {
    severity: 'error',
    title: 'Permission blocked',
    message: 'Your current role does not allow this database action.',
    hint: 'Confirm your access level or contact an administrator.',
  },
  'ANDES-FS-404': {
    severity: 'warn',
    title: 'Record not found',
    message: 'This order, bag, or record may have been deleted or moved.',
    hint: 'Refresh the view to sync the latest records.',
  },
  'ANDES-FS-409': {
    severity: 'warn',
    title: 'Database index or state check failed',
    message: 'This database query needs an index update or refreshed state.',
    hint: 'Refresh the page. If this repeats, share the error code with the admin.',
  },
  'ANDES-FS-500': {
    severity: 'error',
    title: 'Save failed',
    message: 'Could not commit this update to Firestore.',
    hint: 'Wait a moment and retry. If this repeats, copy diagnostics JSON.',
  },
  'ANDES-FS-503': {
    severity: 'warn',
    title: 'Database temporarily unavailable',
    message: 'Firestore could not be reached right now.',
    hint: 'Check your internet connection and retry in a few seconds.',
  },
  'ANDES-AUTH-401': {
    severity: 'error',
    title: 'Session expired',
    message: 'You need to sign in again before making this change.',
    hint: 'Sign out and sign back in, then repeat the action.',
  },
  'ANDES-AUTH-429': {
    severity: 'warn',
    title: 'Too many attempts',
    message: 'Rate limit hit temporarily to protect the account.',
    hint: 'Wait a minute before trying again.',
  },
  'ANDES-FN-400': {
    severity: 'warn',
    title: 'Invalid input',
    message: 'The server rejected one or more fields for this action.',
    hint: 'Check the details you entered and try again.',
  },
  'ANDES-FN-403': {
    severity: 'error',
    title: 'Access blocked',
    message: 'Your account is not allowed to run this action.',
    hint: 'Check your role permissions under Staff Accounts.',
  },
  'ANDES-FN-404': {
    severity: 'warn',
    title: 'Not found',
    message: 'The requested order, bag, or rider could not be found.',
    hint: 'Refresh the view to sync the latest records.',
  },
  'ANDES-FN-409': {
    severity: 'warn',
    title: 'Already exists or conflict',
    message: 'A conflicting update or duplicate record blocked this action.',
    hint: 'Refresh to see the latest state before trying again.',
  },
  'ANDES-FN-412': {
    severity: 'warn',
    title: 'Action blocked',
    message: 'A store or order rule prevented this action.',
    hint: 'Review the message and update the order or bags first.',
  },
  'ANDES-FN-429': {
    severity: 'warn',
    title: 'Limit reached',
    message: 'Too many requests or a quota limit blocked this action.',
    hint: 'Wait a moment before trying again.',
  },
  'ANDES-FN-500': {
    severity: 'error',
    title: 'Backend function error',
    message: 'A cloud function encountered an unexpected failure.',
    hint: 'Copy diagnostics JSON for the developer.',
  },
  'ANDES-FN-504': {
    severity: 'warn',
    title: 'Request timed out',
    message: 'The server took too long to respond.',
    hint: 'Refresh to verify whether the action completed before retrying.',
  },
  'ANDES-RIDER-CAP': {
    severity: 'warn',
    title: 'Rider daily limit reached',
    message: 'This rider has hit the daily order limit.',
    hint: 'Pick another active rider or reassign later.',
  },
  'ANDES-RACK-FULL': {
    severity: 'warn',
    title: 'Rack slot is full (3/3)',
    message: 'This rack slot already holds the maximum of 3 bags.',
    hint: 'Pick an open slot in the same rack zone.',
  },
  'ANDES-NET-000': {
    severity: 'warn',
    title: 'Connection lost',
    message: 'Network request failed before reaching Andes servers.',
    hint: 'Verify Wi-Fi or mobile data and try again.',
  },
  'ANDES-OPS-422': {
    severity: 'warn',
    title: 'Validation needed',
    message: 'Please complete the required details before continuing.',
    hint: 'Check the customer name, bag code, or reason field.',
  },
  'ANDES-LOCK-403': {
    severity: 'error',
    title: 'Screen unlock denied',
    message: 'Verification failed or account lacks developer override permission.',
    hint: 'Re-enter the 4-digit PIN or sign in with a Developer account.',
  },
  'ANDES-UI-CHUNK': {
    severity: 'warn',
    title: 'App updated, reload needed',
    message: 'A newer version of the dashboard is live.',
    hint: 'Reload the page to load the latest version.',
  },
  'ANDES-UI-500': {
    severity: 'error',
    title: 'Screen error',
    message: 'A display error happened on this screen.',
    hint: 'Reload if the view looks stuck, or copy diagnostics JSON.',
  },
};

export const CHUNK_ERROR_RE =
  /chunkloaderror|loading chunk|loading css chunk|failed to fetch dynamically imported module|importing a module script failed/i;
export const RIDER_CAP_RE =
  /daily\s*(?:limit|cap)|orders\/day|daily\s*rider\s*order\s*cap|\d+-order\s+daily\s+limit/i;
export const RACK_FULL_RE =
  /slot\s*(?:is\s*)?full|\b3\/3\b|already\s+(?:holds|has)\s+3|rack\s+[a-j0-9]+\s+is\s+full/i;
export const INDEX_ERROR_RE = /requires an index|create_composite/i;
export const NETWORK_TRANSPORT_RE =
  /network-request-failed|failed to fetch|networkerror|network error|client is offline|no internet|socketexception|failed host lookup|connection refused|connection reset|connection closed|econnreset|etimedout|handshakeexception|unable to resolve host/i;
export const ENTITY_AVAILABILITY_RE = /\b(rider|worker|camera|gps|location|printer|scanner)\b/i;
export const RUNTIME_JS_RE =
  /\b(typeerror|referenceerror|syntaxerror|rangeerror)\b|cannot read propert|cannot access '|is not a function|is not defined/i;

const TECHNICAL_MSG_RE =
  /typeerror|referenceerror|syntaxerror|rangeerror|cannot read propert|cannot access '|is not a function|is not defined|socketexception|handshakeexception|clientexception|formatexception|xmlhttprequest|failed to fetch|networkerror|load failed|chunkloaderror|loading chunk|dynamically imported module|missing or insufficient permissions|the query requires an index|create_composite|internal server error|^\s*(internal|unknown|unavailable|failed-precondition|permission-denied|unauthenticated|not-found|invalid-argument|deadline-exceeded|resource-exhausted|already-exists|aborted)\s*$|\n\s+at\s+/i;

const PREFIX_RE =
  /^(?:firebaseerror:|managercallableexception:|exception:|error:|functions\/[a-z-]+:|\[(?:cloud_firestore|firebase_functions|firebase_auth)\/[a-z-]+\]|\[[A-Za-z0-9_-]+\](?=\s))\s*/i;

export function extractReadableMessage(err) {
  let msg = '';
  if (typeof err === 'string') {
    msg = err;
  } else if (err && typeof err === 'object') {
    msg = String(err.message || err.statusText || err.code || '');
  } else if (err != null) {
    msg = String(err);
  }
  let clean = msg.trim();
  for (let i = 0; i < 4; i += 1) {
    const next = clean.replace(PREFIX_RE, '').trim();
    if (next === clean) break;
    clean = next;
  }
  return clean;
}

export function isHumanReadableMessage(text) {
  const t = String(text || '').trim();
  if (t.length < 4 || t.length > 280) return false;
  if (!/\s/.test(t)) return false;
  return !TECHNICAL_MSG_RE.test(t);
}

function sanitizeStack(stack) {
  if (!stack) return '';
  return String(stack).slice(0, 1200);
}

export function inferErrorCode(err, explicitCode = '') {
  if (explicitCode && String(explicitCode).startsWith('ANDES-')) {
    return String(explicitCode);
  }

  const rawCode = String(err?.code || '').toLowerCase();
  const httpStatus = Number(err?.status || err?.httpStatus || 0);
  const rawMsg = typeof err === 'string' ? err : String(err?.message || err?.details || '');
  const cleanMsg = extractReadableMessage(err);
  const combined = `${rawCode} ${rawMsg}`.toLowerCase();
  const isFn = rawCode.startsWith('functions/');

  if (CHUNK_ERROR_RE.test(combined)) {
    return 'ANDES-UI-CHUNK';
  }
  if (NETWORK_TRANSPORT_RE.test(combined)) {
    return 'ANDES-NET-000';
  }
  if (
    rawCode.includes('deadline-exceeded')
    || /\btimed?\s*out\b/i.test(combined)
    || /\btimeout\b/i.test(combined)
  ) {
    return 'ANDES-FN-504';
  }
  if (
    rawCode.includes('unauthenticated')
    || rawCode.includes('requires-recent-login')
    || rawCode.includes('user-token-expired')
    || combined.includes('session expired')
    || /\b(?:http|status)\s*401\b/i.test(rawMsg)
    || httpStatus === 401
  ) {
    return 'ANDES-AUTH-401';
  }
  if (
    rawCode.includes('permission-denied')
    || combined.includes('missing or insufficient permissions')
    || combined.includes('permission denied')
    || combined.includes('forbidden')
    || /\b(?:http|status)\s*403\b/i.test(rawMsg)
    || httpStatus === 403
  ) {
    return isFn ? 'ANDES-FN-403' : 'ANDES-FS-403';
  }
  if (RIDER_CAP_RE.test(cleanMsg)) {
    return 'ANDES-RIDER-CAP';
  }
  if (RACK_FULL_RE.test(cleanMsg)) {
    return 'ANDES-RACK-FULL';
  }
  if (INDEX_ERROR_RE.test(combined)) {
    return 'ANDES-FS-409';
  }
  if (rawCode.includes('already-exists') || rawCode.includes('aborted')) {
    return 'ANDES-FN-409';
  }
  if (rawCode.includes('failed-precondition')) {
    if (isFn || isHumanReadableMessage(cleanMsg)) {
      return 'ANDES-FN-412';
    }
    return 'ANDES-FS-409';
  }
  if (
    rawCode.includes('not-found')
    || combined.includes('no document to update')
    || /\b(?:http|status)\s*404\b/i.test(rawMsg)
    || httpStatus === 404
  ) {
    return isFn ? 'ANDES-FN-404' : 'ANDES-FS-404';
  }
  if (rawCode.includes('invalid-argument')) {
    return isFn ? 'ANDES-FN-400' : 'ANDES-FS-400';
  }
  if (
    rawCode.includes('resource-exhausted')
    || rawCode.includes('too-many-requests')
    || combined.includes('quota exceeded')
    || /\b(?:http|status)\s*429\b/i.test(rawMsg)
    || httpStatus === 429
  ) {
    return isFn ? 'ANDES-FN-429' : 'ANDES-AUTH-429';
  }
  if (rawCode.includes('unavailable') && !ENTITY_AVAILABILITY_RE.test(cleanMsg)) {
    return 'ANDES-FS-503';
  }
  if (
    rawCode.includes('functions/internal')
    || rawCode === 'internal'
    || combined.includes('internal server error')
  ) {
    return 'ANDES-FN-500';
  }
  if (RUNTIME_JS_RE.test(`${err?.name || ''} ${rawMsg}`)) {
    return 'ANDES-UI-500';
  }
  if (explicitCode) {
    return String(explicitCode);
  }
  if (isHumanReadableMessage(cleanMsg)) {
    return 'ANDES-OPS-422';
  }

  return 'ANDES-UI-500';
}

export function normalizeConsoleError(err, ctx = {}) {
  const code = inferErrorCode(err, ctx.code);
  const meta = ERROR_CATALOG[code] || ERROR_CATALOG['ANDES-UI-500'];
  const rawCode = String(err?.code || ctx.rawCode || '');
  const rawMessage =
    typeof err === 'string'
      ? err
      : String(err?.message || err?.statusText || rawCode || 'Unknown error');
  const cleanMsg = extractReadableMessage(err);
  const readable = isHumanReadableMessage(cleanMsg);
  const stack = sanitizeStack(err?.stack || ctx.stack || '');
  const timestamp = ctx.timestamp || new Date().toISOString();
  const route =
    ctx.route
    || (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '');
  const action = String(ctx.action || '');
  const actorRole = String(ctx.actorRole || '');
  const actorEmail = String(ctx.actorEmail || '');
  const buildId = typeof __APP_BUILD_ID__ !== 'undefined' ? String(__APP_BUILD_ID__) : 'dev';

  const payload = {
    code,
    severity: ctx.severity || meta.severity,
    title: ctx.title || meta.title,
    message: ctx.message || (readable ? cleanMsg : meta.message),
    hint: ctx.hint || meta.hint,
    rawCode,
    rawMessage,
    stack,
    route,
    action,
    actorRole,
    actorEmail,
    timestamp,
    buildId,
  };

  payload.diagnosticsJson = JSON.stringify(
    {
      code: payload.code,
      title: payload.title,
      action: payload.action || undefined,
      route: payload.route || undefined,
      actorRole: payload.actorRole || undefined,
      actorEmail: payload.actorEmail || undefined,
      rawCode: payload.rawCode || undefined,
      rawMessage: payload.rawMessage,
      buildId: payload.buildId,
      timestamp: payload.timestamp,
      stack: payload.stack || undefined,
    },
    null,
    2,
  );

  return payload;
}
