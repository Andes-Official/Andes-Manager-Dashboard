/**
 * Shared plain-English error classifier for Andes Manager Dashboard.
 * Preserves real server/business reasons and pairs every error with an accurate ANDES-* code.
 */

import {
  CHUNK_ERROR_RE,
  extractReadableMessage,
  INDEX_ERROR_RE,
  inferErrorCode,
  isHumanReadableMessage,
  NETWORK_TRANSPORT_RE,
  RACK_FULL_RE,
  RIDER_CAP_RE,
  RUNTIME_JS_RE,
} from './consoleErrors.js';

export function classifyError(err, contextLabel = '') {
  const raw =
    typeof err === 'string'
      ? err
      : String(err?.message || err?.code || err || 'Unknown error');
  const code = String(err?.code || '').toLowerCase();
  const s = `${code} ${raw}`.toLowerCase();
  const cleanRaw = extractReadableMessage(err);
  const readable = isHumanReadableMessage(cleanRaw);
  const andesCode = inferErrorCode(err);
  const label = String(contextLabel || '').trim();
  const prefix = label ? `${label}: ` : '';

  if (andesCode === 'ANDES-UI-CHUNK' || CHUNK_ERROR_RE.test(s)) {
    return {
      kind: 'chunk',
      code: 'ANDES-UI-CHUNK',
      title: 'App updated, reload needed',
      explanation: 'A newer version of the dashboard was deployed. Reload the page to continue.',
      suggestions: ['Reload the page and try again.'],
      raw,
    };
  }

  if (andesCode === 'ANDES-NET-000' || NETWORK_TRANSPORT_RE.test(s)) {
    return {
      kind: 'network',
      code: 'ANDES-NET-000',
      title: 'Connection dropped',
      explanation: `${prefix}Could not reach the server. Your internet may be weak or temporarily offline.`,
      suggestions: [
        'Check your Wi-Fi or mobile hotspot connection.',
        'Wait 5 seconds and click Retry.',
      ],
      raw,
    };
  }

  if (andesCode === 'ANDES-FN-504') {
    return {
      kind: 'timeout',
      code: 'ANDES-FN-504',
      title: 'Request timed out',
      explanation: `${prefix}The server took too long to respond.`,
      suggestions: [
        'Refresh to check if the update went through before retrying.',
      ],
      raw,
    };
  }

  if (andesCode === 'ANDES-AUTH-401') {
    return {
      kind: 'auth',
      code: 'ANDES-AUTH-401',
      title: 'Session expired',
      explanation: readable ? cleanRaw : `${prefix}Your login session needs to be refreshed before saving.`,
      suggestions: [
        'Sign out and sign back in to refresh your credentials.',
      ],
      raw,
    };
  }

  if (andesCode === 'ANDES-FS-403' || andesCode === 'ANDES-FN-403') {
    return {
      kind: 'permission',
      code: andesCode,
      title: 'Access blocked for your role',
      explanation: readable ? cleanRaw : `${prefix}Your account does not have permission to perform this action.`,
      suggestions: [
        'Confirm you are logged in with the right manager or admin account.',
        'Ask an admin to check your staff permissions under Staff Accounts.',
      ],
      raw,
    };
  }

  if (andesCode === 'ANDES-RIDER-CAP' || RIDER_CAP_RE.test(cleanRaw)) {
    return {
      kind: 'rider_cap',
      code: 'ANDES-RIDER-CAP',
      title: 'Rider daily limit reached',
      explanation: readable ? cleanRaw : `${prefix}This rider has reached the daily order limit.`,
      suggestions: ['Pick another active rider.'],
      raw,
    };
  }

  if (andesCode === 'ANDES-RACK-FULL' || RACK_FULL_RE.test(cleanRaw)) {
    return {
      kind: 'capacity',
      code: 'ANDES-RACK-FULL',
      title: 'Rack slot is full (3/3)',
      explanation: readable ? cleanRaw : `${prefix}This rack slot already holds the maximum of 3 bags.`,
      suggestions: [
        'Choose an open slot in the same rack zone.',
        'Verify no delivered bags are still linked to this slot.',
      ],
      raw,
    };
  }

  if (andesCode === 'ANDES-FS-409' || INDEX_ERROR_RE.test(s)) {
    return {
      kind: 'index',
      code: 'ANDES-FS-409',
      title: 'Database index needed',
      explanation: `${prefix}This database view needs an index update before it can load.`,
      suggestions: [
        'Refresh the page and try again.',
        'Share the technical detail below with an admin if this repeats.',
      ],
      raw,
    };
  }

  if (andesCode === 'ANDES-FN-412' || andesCode === 'ANDES-FN-409') {
    return {
      kind: 'precondition',
      code: andesCode,
      title: label ? `${label} blocked` : 'Action blocked',
      explanation: readable ? cleanRaw : 'This action cannot be completed right now.',
      suggestions: [],
      raw,
    };
  }

  if (andesCode === 'ANDES-FS-404' || andesCode === 'ANDES-FN-404') {
    return {
      kind: 'not_found',
      code: andesCode,
      title: label ? `${label} not found` : 'Record not found',
      explanation: readable
        ? cleanRaw
        : `${prefix}The order, bag, or record may have been removed, merged, or reassigned.`,
      suggestions: ['Refresh the list to sync the latest records.'],
      raw,
    };
  }

  if (andesCode === 'ANDES-FS-400' || andesCode === 'ANDES-FN-400') {
    return {
      kind: 'validation',
      code: andesCode,
      title: label ? `${label}: check input` : 'Invalid input',
      explanation: readable
        ? cleanRaw
        : `${prefix}One of the entered fields is missing or in an unexpected format.`,
      suggestions: readable ? [] : ['Check dates, phone numbers, bag codes, and required fields.'],
      raw,
    };
  }

  if (andesCode === 'ANDES-AUTH-429' || andesCode === 'ANDES-FN-429') {
    return {
      kind: 'rate_limit',
      code: andesCode,
      title: 'Limit reached',
      explanation: readable ? cleanRaw : `${prefix}Too many requests right now.`,
      suggestions: ['Wait a minute and try again.'],
      raw,
    };
  }

  if (andesCode === 'ANDES-FS-503') {
    return {
      kind: 'unavailable',
      code: 'ANDES-FS-503',
      title: 'Database temporarily unavailable',
      explanation: readable ? cleanRaw : `${prefix}Could not reach Firestore right now.`,
      suggestions: ['Wait a few seconds and click Retry.'],
      raw,
    };
  }

  if (andesCode === 'ANDES-FN-500') {
    return {
      kind: 'server',
      code: 'ANDES-FN-500',
      title: label ? `${label} hit a server error` : 'Server error',
      explanation: readable ? cleanRaw : 'The server hit an unexpected error while processing this action.',
      suggestions: ['Retry once, or copy diagnostics JSON for engineering if it repeats.'],
      raw,
    };
  }

  if (RUNTIME_JS_RE.test(`${err?.name || ''} ${raw}`)) {
    return {
      kind: 'runtime',
      code: 'ANDES-UI-500',
      title: label ? `${label} screen error` : 'Screen error',
      explanation: 'A display error happened on this screen. Reload to recover.',
      suggestions: ['Reload the page, or copy technical details if this repeats.'],
      raw,
    };
  }

  if (readable) {
    return {
      kind: 'rule',
      code: 'ANDES-OPS-422',
      title: label ? `${label} blocked` : 'Action could not finish',
      explanation: cleanRaw,
      suggestions: [],
      raw,
    };
  }

  return {
    kind: 'generic',
    code: andesCode,
    title: label ? `${label} failed` : 'Something went wrong',
    explanation: 'The action could not be completed due to an unexpected error.',
    suggestions: [
      'Check your internet connection and click Retry.',
      'Refresh the page to clear stale state.',
      'If this repeats, share a screenshot of the technical details with the admin.',
    ],
    raw,
  };
}

export function formatActionableError(err, contextLabel = '') {
  const info = classifyError(err, contextLabel);
  const tip = info.suggestions?.[0] ? ` Try: ${info.suggestions[0]}` : '';
  const codeTag = info.code ? ` (${info.code})` : '';
  return `${info.title}: ${info.explanation}${tip}${codeTag}`;
}

/** Formats callable errors from managerAssignOrder / mass reassignment without mislabelling non-cap errors. */
export function formatAssignError(err) {
  const raw = extractReadableMessage(err);
  return raw || 'Could not assign the rider.';
}
