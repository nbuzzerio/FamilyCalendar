export type Point = { lat: number; lng: number };
export type Place = {
  id: string; name: string; branch?: string; address?: string; cuisines: string[]; category?: string;
  website?: string; menu?: string; coordinates?: Point;
};
export type Restaurant = Place & { archived: boolean; notes?: string };
export type Preference = "unknown" | "unwilling" | "willing" | "likes";
export const preferenceLabels: Record<Preference, string> = {
  unknown: "Unknown", unwilling: "Not willing", willing: "Willing", likes: "Particularly likes",
};
export function isPreference(value: unknown): value is Preference {
  return typeof value === "string" && Object.hasOwn(preferenceLabels, value);
}
export function isWilling(preference?: Preference) {
  return preference === "willing" || preference === "likes";
}

function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
export function isPoint(value: unknown): value is Point {
  return record(value) && Object.keys(value).length === 2 &&
    typeof value.lat === "number" && Math.abs(value.lat) <= 90 &&
    typeof value.lng === "number" && Math.abs(value.lng) <= 180;
}
export function parsePoint(text: string): Point | undefined {
  if (!text.trim()) return;
  const normalized = text.trim().replace(/^\((.*)\)$/, "$1").trim();
  const parts = normalized.split(/\s*,\s*|\s+/);
  const point = { lat: Number(parts[0]), lng: Number(parts[1]) };
  if (parts.length !== 2 || !parts.every(s => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s)) || !isPoint(point)) {
    throw Error("Enter latitude from −90 to 90 and longitude from −180 to 180, separated by a comma.");
  }
  return point;
}
export function pointText(point?: Point) {
  return point ? [point.lat, point.lng].join(", ") : "";
}
export function addressNeedsReview(original: Restaurant | undefined, address: string, next?: Point) {
  const prior = original?.coordinates;
  return !!prior && (original.address ?? "") !== address.trim() && next?.lat === prior.lat && next.lng === prior.lng;
}

export function isExternalUrl(value: unknown): value is string {
  if (typeof value !== "string" || !/^https?:\/\/[^/\\\s]/i.test(value) || /[\s\\\u0000-\u001f\u007f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}
const uuid = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;
const text = (v: unknown) => typeof v === "string" && !!v && v === v.trim();
const fields = ["id", "name", "branch", "address", "cuisines", "category", "website", "menu", "coordinates"];
export function isPlace(value: unknown): value is Place {
  return record(value) && Object.keys(value).every(key => fields.includes(key)) &&
    typeof value.id === "string" && uuid.test(value.id) && text(value.name) &&
    ["branch", "address", "category"].every(key => !(key in value) || text(value[key])) &&
    Array.isArray(value.cuisines) && value.cuisines.every(text) && new Set(value.cuisines).size === value.cuisines.length &&
    ["website", "menu"].every(key => !(key in value) || isExternalUrl(value[key])) &&
    (!("coordinates" in value) || isPoint(value.coordinates));
}
export function isRestaurant(value: unknown): value is Restaurant {
  if (!record(value)) return false;
  const { archived, notes, ...place } = value;
  return typeof archived === "boolean" && (!("notes" in value) || text(notes)) && isPlace(place);
}
export function placeOf({ archived, notes, ...place }: Restaurant): Place {
  return structuredClone(place);
}
export function placeName(place: Place) {
  return [place.name, place.branch || place.address || pointText(place.coordinates)].filter(Boolean).join(" · ");
}
export function anotherLocation(source: Restaurant): Restaurant {
  const { address, branch, coordinates, ...shared } = placeOf(source);
  return { ...shared, id: crypto.randomUUID(), archived: false };
}
function normalize(text?: string) { return (text ?? "").trim().replace(/\s+/g, " ").toLowerCase(); }
export function possibleDuplicates(restaurants: Restaurant[], id: string, name: string, address: string) {
  return restaurants.filter(r => r.id !== id && (normalize(r.name) === normalize(name) ||
    (address.trim() && normalize(r.address) === normalize(address))));
}
export function mapLink(action: "search" | "dir", destination: string) {
  const url = new URL("https://www.google.com/maps/" + action + "/?api=1");
  url.searchParams.set(action === "search" ? "query" : "destination", destination);
  return url.href.length <= 2048 ? url.href : undefined;
}
export function distanceMiles(from?: Point, to?: Point): number | undefined {
  if (!from || !to) return;
  const radians = Math.PI / 180;
  const a = Math.sin((to.lat - from.lat) * radians / 2) ** 2 +
    Math.cos(from.lat * radians) * Math.cos(to.lat * radians) *
    Math.sin((to.lng - from.lng) * radians / 2) ** 2;
  return 2 * 3958.76 * Math.asin(Math.sqrt(Math.min(1, a)));
}

export function requestLocation(secure: boolean, service?: Pick<Geolocation, "getCurrentPosition">): Promise<Point> {
  return new Promise((resolve, reject) => {
    if (!secure) throw Error("Open Calendar over HTTPS to request your location.");
    const unavailable = () => reject(Error("Location is unavailable. Check device settings or use home."));
    if (!service) return unavailable();
    service.getCurrentPosition(({ coords }) => {
      const point = { lat: coords.latitude, lng: coords.longitude };
      if (isPoint(point)) resolve(point);
      else unavailable();
    }, error => {
      if (error.code === 1) reject(Error("Location permission denied. Check browser permissions or use home."));
      else if (error.code === 3) reject(Error("Location request timed out. Try again or use home."));
      else unavailable();
    }, { maximumAge: 0, timeout: 10000 });
  });
}

export function exclusionReasons(restaurant: Restaurant | undefined, participants: string[],
  preferences: Map<string, Preference>, nameFor = (id: string) => id): string[] {
  if (!restaurant) return ["Missing from the directory"];
  if (!participants.length) return ["No participants"];
  const reasons = restaurant.archived ? ["Archived"] : [];
  for (const id of participants) {
    const preference = preferences.get(restaurant.id + ":" + id);
    if (!isWilling(preference)) {
      reasons.push(nameFor(id) + (preference === "unwilling" ? " is not willing" : " has an unknown preference"));
    }
  }
  return reasons;
}

export type DirectoryFilters = {
  search?: string; cuisine?: string; category?: string; status?: "active" | "archived" | "all";
  preference?: Preference | "everyone"; person?: string; radius?: number; sort?: "distance" | "name";
};
export function filterDirectory(restaurants: Restaurant[], members: string[], preferences: Map<string, Preference>,
  origin: Point | undefined, filters: DirectoryFilters) {
  const { search, cuisine, category, status = "active", preference, person, radius, sort } = filters;
  const query = normalize(search);
  const ids = person ? members.filter(id => id === person) : members;
  return restaurants.filter(r => {
    if (status !== "all" && r.archived !== (status === "archived")) return false;
    if (cuisine && !r.cuisines.some(c => normalize(c) === normalize(cuisine))) return false;
    if (category && normalize(r.category) !== normalize(category)) return false;
    if (query && !normalize([r.name, r.branch, r.address, ...r.cuisines, r.category].join(" ")).includes(query)) return false;
    if (preference === "everyone") {
      return !!members.length && members.every(id => isWilling(preferences.get(r.id + ":" + id)));
    }
    return !preference || ids.some(id => {
      const state = preferences.get(r.id + ":" + id) ?? "unknown";
      return preference === "willing" ? isWilling(state) : state === preference;
    });
  }).map(restaurant => ({ restaurant, distance: distanceMiles(origin, restaurant.coordinates) }))
    .filter(item => radius === undefined || (item.distance !== undefined && item.distance <= radius))
    .sort((a, b) => (sort === "distance" ? (a.distance ?? Infinity) - (b.distance ?? Infinity) : 0) ||
      placeName(a.restaurant).localeCompare(placeName(b.restaurant)) || a.restaurant.id.localeCompare(b.restaurant.id));
}
