/**
 * Normalizes spoken voice-search transcripts for Andes Manager search bars.
 * Examples:
 *  - "order number 3757" -> "3757"
 *  - "hash 3630." -> "3630"
 *  - "9 8 2 2 1 1 0 0 1 1" -> "9822110011"
 *  - "Kothrud" -> "Kothrud"
 */
export function normalizeVoiceSearchText(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  // Strip trailing sentence punctuation emitted by SpeechRecognition
  s = s.replace(/[.!?,;:\u2026]+$/g, '').trim();
  // Remove leading voice verbs ("search for order number 3757", "find me hash 3630")
  s = s.replace(/^(?:find|search|show|open|lookup|look\s+up)\s+(?:for\s+)?(?:me\s+)?/i, '').trim();
  // Normalize spoken "plus 91 ..." prefix into "+91..."
  s = s.replace(/^\bplus\s+91\b[\s,-]*/i, '+91');
  // Remove leading order-number lead-ins ("order number 3757", "hashtag #3630", "hash 3757")
  s = s.replace(/^(?:order\s*(?:number|no\.?|id|#)?|hashtag\s*#?|hash\s*#?|number\s*#?|#)\s*(\d[\d\s,-]*)$/i, (_, digits) => digits.replace(/[\s,-]+/g, ''));
  // Collapse comma-grouped digit runs like "9,822,110,011"
  if (/^\+?\d{1,3}(?:,\d{2,4})+$/.test(s)) {
    s = s.replace(/,/g, '');
  }
  // Preserve ISO dates (YYYY-MM-DD) and short hyphenated ranges (e.g. 10-20)
  const isIsoDate = /^\d{4}-\d{2}-\d{2}$/.test(s);
  const isShortRange = /^\d{1,3}-\d{1,3}$/.test(s);
  // Collapse spaced phone/order digit runs like "9 8 2 2 1 1" or "37 57" or "+91 9822 110 011"
  if (!isIsoDate && !isShortRange && /^\+?\d(?:[\s-]*\d){2,}$/.test(s)) {
    s = s.replace(/[\s-]+/g, '');
  }
  return s.trim();
}
