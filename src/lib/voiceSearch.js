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
  // Remove leading order-number lead-ins ("order number 3757", "order #3757", "hash 3757")
  s = s.replace(/^(?:find|search|show|open)\s+(?:me\s+)?/i, '');
  s = s.replace(/^(?:order\s*(?:number|no\.?|id|#)?|hash|hashtag|number|#)\s*(\d[\d\s-]*)$/i, (_, digits) => digits.replace(/[\s-]+/g, ''));
  // Collapse spaced phone/order digit runs like "9 8 2 2 1 1" or "37 57"
  if (/^\+?\d(?:[\s-]*\d){2,}$/.test(s)) {
    s = s.replace(/[\s-]+/g, '');
  }
  return s.trim();
}
