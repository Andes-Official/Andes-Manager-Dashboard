/**
 * OS-aware keyboard shortcut labels for Andes Manager Cockpit.
 * Shows Command glyphs on macOS/iOS and Ctrl/Shift keycaps on Windows/Linux.
 */

export function isMacPlatform(navOverride) {
  const nav =
    navOverride !== undefined
      ? navOverride
      : typeof navigator !== 'undefined'
        ? navigator
        : null;
  if (!nav) return false;

  const platformHint = String(nav.userAgentData?.platform || nav.platform || '').trim();
  if (platformHint) {
    return /mac|iphone|ipad|ipod/i.test(platformHint);
  }

  const ua = String(nav.userAgent || '');
  return /macintosh|mac os x|iphone|ipad|ipod/i.test(ua);
}

export function getShortcutLabels(isMacInput) {
  const isMac = typeof isMacInput === 'boolean' ? isMacInput : isMacPlatform();

  if (isMac) {
    return {
      isMac: true,
      mod: '⌘',
      shift: '⇧',
      searchKeys: ['⌘', 'K'],
      searchText: '⌘K',
      lockKeys: ['⌘', '⇧', 'L'],
      lockText: '⌘⇧L',
    };
  }

  return {
    isMac: false,
    mod: 'Ctrl',
    shift: 'Shift',
    searchKeys: ['Ctrl', 'K'],
    searchText: 'Ctrl+K',
    lockKeys: ['Ctrl', 'Shift', 'L'],
    lockText: 'Ctrl+Shift+L',
  };
}
