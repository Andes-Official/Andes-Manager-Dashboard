/**
 * Structured ANDES-* error codes and developer diagnostic normalization.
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
    title: 'Precondition or conflict',
    message: 'Required index, slot capacity, or bag state is not ready for this update.',
    hint: 'Refresh the view and verify bag or slot state before retrying.',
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
  'ANDES-UI-500': {
    severity: 'error',
    title: 'Unexpected console error',
    message: 'A runtime issue occurred in the interface.',
    hint: 'Reload if the view looks stuck, or copy diagnostics JSON.',
  },
};

function sanitizeStack(stack) {
  if (!stack) return '';
  return String(stack).slice(0, 1200);
}

export function inferErrorCode(err, explicitCode = '') {
  if (explicitCode && String(explicitCode).startsWith('ANDES-')) {
    return String(explicitCode);
  }

  const rawCode = String(err?.code || '').toLowerCase();
  const rawMsg = typeof err === 'string' ? err : String(err?.message || err?.details || '');
  const combined = `${rawCode} ${rawMsg}`.toLowerCase();

  if (
    rawCode.includes('permission-denied')
    || combined.includes('missing or insufficient permissions')
    || combined.includes('permission denied')
    || combined.includes('forbidden')
    || combined.includes('http 403')
  ) {
    return 'ANDES-FS-403';
  }
  if (
    rawCode.includes('unauthenticated')
    || rawCode.includes('requires-recent-login')
    || combined.includes('session expired')
    || combined.includes('http 401')
  ) {
    return 'ANDES-AUTH-401';
  }
  if (
    rawCode.includes('resource-exhausted')
    || rawCode.includes('too-many-requests')
    || combined.includes('quota exceeded')
    || combined.includes('http 429')
  ) {
    return 'ANDES-AUTH-429';
  }
  if (
    rawCode.includes('failed-precondition')
    || combined.includes('requires an index')
    || combined.includes('slot full')
    || combined.includes('3/3')
  ) {
    return 'ANDES-FS-409';
  }
  if (
    rawCode.includes('not-found')
    || combined.includes('no document to update')
    || combined.includes('http 404')
  ) {
    return 'ANDES-FS-404';
  }
  if (
    rawCode.includes('deadline-exceeded')
    || combined.includes('timed out')
    || combined.includes('timeout')
  ) {
    return 'ANDES-FN-504';
  }
  if (rawCode.includes('unavailable')) {
    return 'ANDES-FS-503';
  }
  if (rawCode.includes('invalid-argument')) {
    return 'ANDES-FS-400';
  }
  if (
    rawCode.includes('functions/internal')
    || rawCode === 'internal'
    || combined.includes('internal server error')
  ) {
    return 'ANDES-FN-500';
  }
  if (
    rawCode.includes('network-request-failed')
    || combined.includes('failed to fetch')
    || combined.includes('networkerror')
    || combined.includes('network error')
    || combined.includes('offline')
  ) {
    return 'ANDES-NET-000';
  }

  return explicitCode ? String(explicitCode) : 'ANDES-UI-500';
}

export function normalizeConsoleError(err, ctx = {}) {
  const code = inferErrorCode(err, ctx.code);
  const meta = ERROR_CATALOG[code] || ERROR_CATALOG['ANDES-UI-500'];
  const rawCode = String(err?.code || ctx.rawCode || '');
  const rawMessage =
    typeof err === 'string'
      ? err
      : String(err?.message || err?.statusText || rawCode || 'Unknown error');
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
    message: ctx.message || meta.message,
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
