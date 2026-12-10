export function openRequestListKey(query: string, city: string, type: string, sort: string) {
  return JSON.stringify([query, city, type, sort]);
}
