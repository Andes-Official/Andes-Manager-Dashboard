/**
 * Shared plain-English error classifier for Andes Manager Dashboard.
 * Turns raw Firebase / network / permission errors into clear titles,
 * explanations, and actionable suggestions staff can actually follow.
 */

export function classifyError(err, contextLabel = '') {
  const raw =
    typeof err === 'string'
      ? err
      : String(err?.message || err?.code || err || 'Unknown error');
  const code = String(err?.code || '').toLowerCase();
  const s = `${code} ${raw}`.toLowerCase();
  const prefix = contextLabel ? `${contextLabel}: ` : '';

  if (
    s.includes('unavailable') ||
    s.includes('network-request-failed') ||
    s.includes('failed to fetch') ||
    s.includes('networkerror') ||
    s.includes('offline') ||
    s.includes('timeout') ||
    s.includes('econnreset')
  ) {
    return {
      kind: 'network',
      title: 'Connection dropped',
      explanation: `${prefix}Could not reach the server. Your internet may be weak or temporarily offline.`,
      suggestions: [
        'Check your Wi-Fi or mobile hotspot connection.',
        'Wait 5 seconds and click Retry.',
        'Avoid closing the tab until the save succeeds.',
      ],
      raw,
    };
  }

  if (
    s.includes('permission-denied') ||
    s.includes('permission denied') ||
    s.includes('403') ||
    s.includes('forbidden') ||
    s.includes('unauthorized')
  ) {
    return {
      kind: 'permission',
      title: 'Access blocked for your role',
      explanation: `${prefix}Your account does not have permission to perform this action.`,
      suggestions: [
        'Confirm you are logged in with the right manager or admin account.',
        'Ask an admin to check your staff permissions under Staff Accounts.',
        'If your access was just updated, sign out and sign back in.',
      ],
      raw,
    };
  }

  if (
    s.includes('unauthenticated') ||
    s.includes('401') ||
    s.includes('requires-recent-login') ||
    s.includes('auth/user-token-expired') ||
    s.includes('session expired')
  ) {
    return {
      kind: 'auth',
      title: 'Session expired',
      explanation: `${prefix}Your login session needs to be refreshed before saving.`,
      suggestions: [
        'Sign out and sign back in to refresh your credentials.',
        'Keep cookies enabled for this browser tab.',
        'Retry the action after logging back in.',
      ],
      raw,
    };
  }

  if (s.includes('not-found') || s.includes('not found') || s.includes('404')) {
    return {
      kind: 'not_found',
      title: 'Record not found',
      explanation: `${prefix}The order, bag, or record may have been removed, merged, or reassigned.`,
      suggestions: [
        'Refresh the list to sync the latest records.',
        'Double-check the order number or 4-character bag code.',
        'Check Deletion Reports if the record seems missing.',
      ],
      raw,
    };
  }

  if (s.includes('slot full') || s.includes('3/3') || s.includes('capacity')) {
    return {
      kind: 'capacity',
      title: 'Rack slot is full (3/3)',
      explanation: `${prefix}This rack slot already holds the maximum of 3 bags.`,
      suggestions: [
        'Choose an open slot in the same rack zone.',
        'Verify no delivered bags are still linked to this slot.',
      ],
      raw,
    };
  }

  const cleanRaw = raw
    .replace(/^functions\/[a-z-]+:\s*/i, '')
    .replace(/^firebaseerror:\s*/i, '')
    .trim();
  const isIndexError =
    s.includes('requires an index') ||
    s.includes('create_composite') ||
    (s.includes('failed-precondition') &&
      !code.startsWith('functions/') &&
      (s.includes('index') || !cleanRaw || cleanRaw.toLowerCase() === 'failed-precondition'));

  if (isIndexError) {
    return {
      kind: 'index',
      title: 'Query setup needed',
      explanation: `${prefix}The database needs a moment or an index update to finish this view.`,
      suggestions: [
        'Refresh the page and try again.',
        'Share the technical detail below with an admin if this repeats.',
      ],
      raw,
    };
  }

  if (code.includes('failed-precondition') || s.includes('failed-precondition')) {
    const msg = cleanRaw || 'This action cannot be completed right now.';
    return {
      kind: 'precondition',
      title: contextLabel ? `${contextLabel} blocked` : 'Action blocked',
      explanation: msg,
      suggestions: [],
      raw,
    };
  }

  if (s.includes('invalid-argument') || s.includes('invalid')) {
    return {
      kind: 'validation',
      title: 'Invalid input',
      explanation: `${prefix}One of the entered fields is missing or in an unexpected format.`,
      suggestions: [
        'Check dates, phone numbers, bag codes, and required fields.',
        'Reload the panel and retry.',
      ],
      raw,
    };
  }

  return {
    kind: 'generic',
    title: contextLabel ? `${contextLabel} failed` : 'Something went wrong',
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
  return `${info.title}. ${info.explanation}${tip}`;
}

/** Formats callable errors from managerAssignOrder / mass reassignment without mislabelling non-cap errors. */
export function formatAssignError(err) {
  const raw = String(err?.message || 'Could not assign the rider.')
    .replace(/^functions\/[a-z-]+:\s*/i, '')
    .replace(/^FirebaseError:\s*/i, '')
    .trim();
  if (!raw) return 'Could not assign the rider.';
  if (/daily\s*(limit|cap)|orders\/day|daily\s*rider\s*order\s*cap/i.test(raw)) {
    return raw;
  }
  return raw;
}
