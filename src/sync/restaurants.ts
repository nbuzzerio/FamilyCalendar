import { addressNeedsReview, isPoint, isPreference, isRestaurant, type Point, type Preference, type Restaurant } from "../restaurants";
import { editRow } from "./calendar-data";
import { access, view, type View } from "./database";
import { household } from "./household";
import { bytes, keyOf, same } from "./model";

export function homeLocation(v: View = view) {
  const home = v.rows.get("restaurant-home:home")?.value?.coordinates;
  return isPoint(home) ? home : undefined;
}

export function directory(v: View = view) {
  const restaurants: Restaurant[] = [];
  const preferences = new Map<string, Preference>();
  for (const row of v.rows.values()) {
    if (row.kind === "restaurant" && isRestaurant(row.value)) restaurants.push(row.value);
    if (row.kind === "restaurant-preference" && isPreference(row.value?.preference)) {
      preferences.set(row.id, row.value.preference);
    }
  }
  return { restaurants, preferences, home: homeLocation(v) };
}

function editable(v: View, key: string) {
  const row = v.rows.get(key);
  if (row?.conflict || row?.hold) throw Error("Review this entry in Advanced sync settings before editing.");
  return row?.value;
}
export function saveHome(expected: Point | undefined, home: Point | null) {
  return access("readwrite", d => {
    if (home !== null && !isPoint(home)) throw Error("Enter a valid home location.");
    if (!same(editable(d, "restaurant-home:home")?.coordinates ?? undefined, expected)) {
      throw Error("Home changed. Reopen the form to review the latest coordinates.");
    }
    editRow(d, "restaurant-home", "home", { coordinates: home });
  }, true);
}

type PreferenceEdit = { personId: string; prior: Preference; next: Preference };
/** Commit only the fields the editor actually changed, in one transaction with their outboxes. */
export function saveRestaurant(expected: Restaurant | undefined, restaurant: Restaurant, changes: PreferenceEdit[] = [],
  verified = false) {
  return access("readwrite", d => {
    if (!isRestaurant(restaurant)) throw Error("Check the restaurant name, links and coordinates.");
    if (bytes(restaurant) > 65536) throw Error("This entry is too large to share. Shorten the notes or links.");
    const current = editable(d, keyOf("restaurant", restaurant.id));
    if (!same(current ?? undefined, expected)) throw Error("This location changed. Reopen it to review the latest details.");
    if (!verified && addressNeedsReview(expected, restaurant.address ?? "", restaurant.coordinates)) {
      throw Error("Verify, replace or clear the coordinates for the new address.");
    }
    editRow(d, "restaurant", restaurant.id, restaurant);
    const active = new Set(household(d).map(p => p.id));
    for (const { personId, prior, next } of changes) {
      if (prior === next) continue;
      if (!active.has(personId) || !isPreference(next)) throw Error("This household changed. Reopen to review preferences.");
      const id = restaurant.id + ":" + personId;
      const saved = editable(d, keyOf("restaurant-preference", id))?.preference ?? "unknown";
      if (saved === next) continue;
      if (saved !== prior) throw Error("A preference changed. Reopen the editor to review it.");
      editRow(d, "restaurant-preference", id, { preference: next }, [{ role: "diner", personId }]);
    }
  }, true);
}
