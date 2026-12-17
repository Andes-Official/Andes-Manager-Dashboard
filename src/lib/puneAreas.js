export const STORE_HQ = Object.freeze({
  lat: 18.4916667,
  lng: 73.8190278,
  radiusKm: 10,
  label: 'Andes Dark Store (HQ)',
});

export const WEBSITE_PUNE_AREAS = Object.freeze([
  { name: 'Kothrud', lat: 18.5074, lng: 73.8077, pincode: '411038', aliases: ['kothrud', 'dahanukar', 'mayur colony', 'paud road', 'vanaz', 'karve road', 'mit college', 'bhusari', 'hingne'], isWebsiteArea: true },
  { name: 'Karve Nagar', lat: 18.4896, lng: 73.8165, pincode: '411052', aliases: ['karve nagar', 'karvenagar', 'cummins college'], isWebsiteArea: true },
  { name: 'Warje', lat: 18.4865, lng: 73.7968, pincode: '411058', aliases: ['warje', 'warje malwadi'], isWebsiteArea: true },
  { name: 'Chandani Chowk', lat: 18.5082, lng: 73.7798, pincode: '411021', aliases: ['chandani chowk', 'chandni chowk'], isWebsiteArea: true },
  { name: 'Erandwane', lat: 18.5089, lng: 73.8313, pincode: '411004', aliases: ['erandwane', 'erandwana', 'law college', 'nal stop', 'prabhat road'], isWebsiteArea: true },
  { name: 'Deccan', lat: 18.5158, lng: 73.8414, pincode: '411004', aliases: ['deccan', 'deccan gymkhana', 'garware', 'goodluck'], isWebsiteArea: true },
  { name: 'Shivajinagar', lat: 18.5308, lng: 73.8475, pincode: '411005', aliases: ['shivajinagar', 'shivaji nagar', 'bmcc'], isWebsiteArea: true },
  { name: 'Model Colony', lat: 18.5293, lng: 73.8364, pincode: '411016', aliases: ['model colony'], isWebsiteArea: true },
  { name: 'Gokhale Nagar', lat: 18.5284, lng: 73.8295, pincode: '411016', aliases: ['gokhale nagar', 'gokhalenagar'], isWebsiteArea: true },
  { name: 'SB Road', lat: 18.5314, lng: 73.8286, pincode: '411016', aliases: ['sb road', 'senapati bapat', 'jw marriott', 'pavillion'], isWebsiteArea: true },
  { name: 'FC Road', lat: 18.5229, lng: 73.8412, pincode: '411004', aliases: ['fc road', 'fergusson college', 'fergusson'], isWebsiteArea: true },
  { name: 'JM Road', lat: 18.5214, lng: 73.8458, pincode: '411004', aliases: ['jm road', 'jangli maharaj'], isWebsiteArea: true },
  { name: 'Bavdhan', lat: 18.5135, lng: 73.7795, pincode: '411021', aliases: ['bavdhan'], isWebsiteArea: true },
]);

export const EXTRA_OPERATIONAL_AREAS = Object.freeze([
  { name: 'Burhani Colony', lat: 18.4810, lng: 73.8065, pincode: '411052', aliases: ['burhani colony', 'burhani'], isWebsiteArea: false },
  { name: 'Nanded', lat: 18.4582, lng: 73.7885, pincode: '411041', aliases: ['nanded', 'nanded city'], isWebsiteArea: false },
  { name: 'Shivane', lat: 18.4682, lng: 73.7825, pincode: '411023', aliases: ['shivane'], isWebsiteArea: false },
  { name: 'NDA Road', lat: 18.4775, lng: 73.7760, pincode: '411023', aliases: ['nda road', 'nda'], isWebsiteArea: false },
  { name: 'Sadashiv Peth', lat: 18.5078, lng: 73.8468, pincode: '411030', aliases: ['sadashiv peth'], isWebsiteArea: false },
  { name: 'Sinhagad Road', lat: 18.4748, lng: 73.8224, pincode: '411041', aliases: ['sinhagad road', 'sinhgad road'], isWebsiteArea: false },
]);

export const ALL_PUNE_AREAS = Object.freeze([
  ...WEBSITE_PUNE_AREAS,
  ...EXTRA_OPERATIONAL_AREAS,
]);

export const ALL_AREA_NAMES = Object.freeze(ALL_PUNE_AREAS.map((a) => a.name));

const PINCODE_FALLBACK_AREAS = Object.freeze({
  '411038': 'kothrud',
  '411052': 'karve nagar',
  '411058': 'warje',
  '411021': 'bavdhan',
  '411004': 'deccan',
  '411005': 'shivajinagar',
  '411016': 'sb road',
  '411041': 'nanded',
  '411023': 'shivane',
  '411030': 'sadashiv peth',
});

export function normalizeAreaKey(raw) {
  const clean = String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!clean) return '';
  for (const area of ALL_PUNE_AREAS) {
    if (area.name.toLowerCase() === clean) return area.name.toLowerCase();
    if ((area.aliases || []).some((al) => clean === al || clean.includes(al))) {
      return area.name.toLowerCase();
    }
  }
  for (const [pin, canon] of Object.entries(PINCODE_FALLBACK_AREAS)) {
    if (clean.includes(pin)) return canon;
  }
  return clean;
}

export function areaMatches(a, b) {
  const normA = normalizeAreaKey(a);
  const normB = normalizeAreaKey(b);
  if (!normA || !normB) return false;
  return normA === normB || normA.includes(normB) || normB.includes(normA);
}
