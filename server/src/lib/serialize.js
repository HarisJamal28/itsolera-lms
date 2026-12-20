/** Firestore Timestamps/Dates -> ISO strings, recursively. undefined -> null. */
export function serialize(v) {
  if (v === null || v === undefined) return null;
  if (typeof v.toDate === 'function') return v.toDate().toISOString();
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(serialize);
  if (typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, serialize(x)]));
  return v;
}
export const snapToJson = (snap) => ({ id: snap.id, ...serialize(snap.data()) });
