import test from "node:test";
import assert from "node:assert/strict";
import {
  addressNeedsReview, anotherLocation, distanceMiles, exclusionReasons, filterDirectory, isExternalUrl,
  isPlace, isPoint, isPreference, isRestaurant, isWilling, mapLink, parsePoint, placeName, placeOf, pointText,
  possibleDuplicates, requestLocation,
} from "./restaurants.ts";

const restaurant = {
  id: crypto.randomUUID(), name: "Oak & Pine", archived: false, branch: "East", notes: "Try the special.",
  address: "21 Main St, New York", cuisines: ["Italian", "Greek"], category: "Takeout",
  coordinates: { lat: 40.7128, lng: -74.006 }, website: "https://example.com", menu: "https://example.com/menu",
};
const home = { lat: 40.7, lng: -74 };
const [a, b, c] = Array.from({ length: 3 }, () => crypto.randomUUID());
const key = (r, id) => r.id + ":" + id;

test("restaurant locations, duplicate hints and snapshots remain independent through edits and archival", () => {
  assert.ok(isRestaurant(restaurant));
  const snapshot = placeOf(restaurant);
  assert.ok(isPlace(snapshot));
  assert.equal("notes" in snapshot || "archived" in snapshot, false);
  const copy = anotherLocation(restaurant);
  assert.ok(isRestaurant(copy));
  assert.notEqual(restaurant.id, copy.id);
  assert.deepEqual(copy.cuisines, restaurant.cuisines);
  assert.equal(copy.website, restaurant.website);
  assert.equal(copy.menu, restaurant.menu);
  assert.equal(copy.archived, false);
  for (const field of ["coordinates", "address", "branch", "notes"]) assert.equal(field in copy, false);
  copy.cuisines.push("French");
  copy.branch = "West";
  assert.notEqual(placeName(copy), placeName(snapshot));
  assert.deepEqual(snapshot.cuisines, ["Italian", "Greek"]);
  assert.deepEqual(possibleDuplicates([restaurant, copy], copy.id, "  OAK &  pine ", ""), [restaurant]);
  assert.deepEqual(possibleDuplicates([restaurant], copy.id, "Chestnut", "21 main st, NEW YORK"), [restaurant]);
  const archived = { ...restaurant, name: "Renamed", archived: true };
  assert.ok(isRestaurant(archived));
  assert.equal(snapshot.name, "Oak & Pine");
  assert.equal(isPlace(archived), false);
  for (const bad of [{ id: "x" }, { name: " " }, { archived: 1 }, { notes: {} }, { cuisines: ["", 1] },
    { cuisines: ["Greek", "Greek"] }, { menu: "javascript:alert(1)" }, { extra: true }, { coordinates: null }]) {
    assert.equal(isRestaurant({ ...restaurant, ...bad }), false);
  }
});

test("restaurant links only admit credential-free HTTP(S) and encode a single destination", () => {
  for (const good of ["https://example.com/a?x=a%20b&y=c#menu", "HTTP://example.com"]) assert.ok(isExternalUrl(good));
  for (const bad of ["", "file:///private", "javascript:alert(1)", "//example.com", "https:///wrong",
    "http://name:p@example.com", "http://user@example.com", "https://example.com/x y", "https://ex\\ample.com",
    "https://example.com/\n", "https://example.com/\0", null]) assert.equal(isExternalUrl(bad), false);
  for (const [action, field] of [["dir", "destination"], ["search", "query"]]) {
    const destination = "A&B ? #2, Café + Main &origin=home";
    const url = new URL(mapLink(action, destination));
    assert.equal(url.origin, "https://www.google.com");
    assert.deepEqual([...url.searchParams], [["api", "1"], [field, destination]]);
  }
  assert.equal(mapLink("dir", "x".repeat(2050)), undefined);
});

test("decimal paste, coordinate bounds and unchanged coordinates under a new address", () => {
  assert.equal(parsePoint(" "), undefined);
  assert.deepEqual(parsePoint("( 40.7128,  -74.006 )"), restaurant.coordinates);
  assert.deepEqual(parsePoint("90 -180"), { lat: 90, lng: -180 });
  assert.deepEqual(parsePoint("-0.1, +0.5"), { lat: -.1, lng: .5 });
  for (const point of [home, { lat: 0, lng: 0 }, { lat: 5e-7, lng: 180 }, { lat: -90, lng: -180 }]) {
    assert.deepEqual(parsePoint(pointText(point)), point);
  }
  for (const point of ["91,0", "0,-180.01", "80", "1,", ",1", "1,2,3", "0x10,20", "NaN,0", "0,Infinity", "a,b"]) {
    assert.throws(() => parsePoint(point));
  }
  for (const value of [null, {}, 1, [0,0], { lat: NaN, lng: 0 }, { lat: 1, lng: "-2" }, { lat: 0, lng: Infinity },
    { ...home, other: 1 }]) assert.equal(isPoint(value), false);
  assert.equal(addressNeedsReview(restaurant, "new address", parsePoint("40.71280,-74.0060")), true);
  assert.equal(addressNeedsReview(restaurant, "", restaurant.coordinates), true);
  assert.equal(addressNeedsReview(restaurant, restaurant.address, restaurant.coordinates), false);
  assert.equal(addressNeedsReview(restaurant, "new address", home), false);
  assert.equal(addressNeedsReview(restaurant, "new address", undefined), false);
});

test("straight-line miles handle zero, absent points, known distances and the antimeridian", () => {
  assert.equal(distanceMiles(home, home), 0);
  assert.equal(distanceMiles(undefined, home), undefined);
  assert.equal(distanceMiles(home, undefined), undefined);
  const ny = restaurant.coordinates, la = { lat: 34.0522, lng: -118.2437 };
  assert.ok(Math.abs(distanceMiles(ny, la) - 2446) < 1);
  assert.equal(distanceMiles(ny, la), distanceMiles(la, ny));
  assert.ok(Math.abs(distanceMiles({ lat: 0, lng: 179 }, { lat: 0, lng: -179 }) - 138.19) < .01);
  assert.ok(Number.isFinite(distanceMiles({ lat: 90, lng: 0 }, { lat: -90, lng: 180 })));
});

test("location explicitly requests one fresh reading and handles unsupported, denied, failed or timed-out requests", async () => {
  let calls = 0;
  const device = { getCurrentPosition(ok, fail, options) {
    calls++;
    assert.equal(options.maximumAge, 0);
    assert.ok(options.timeout > 0 && options.timeout < 60000);
    ok({ coords: { latitude: 1, longitude: 2, accuracy: 3 } });
  } };
  await assert.rejects(requestLocation(false, device), /HTTPS/);
  await assert.rejects(requestLocation(true, undefined), /unavailable/);
  assert.equal(calls, 0);
  assert.deepEqual(await requestLocation(true, device), { lat: 1, lng: 2 });
  assert.equal(calls, 1);
  for (const [code, explanation] of [[1, /denied/], [2, /unavailable/], [3, /timed out/]]) {
    await assert.rejects(requestLocation(true, { getCurrentPosition(ok, fail) { fail({ code }); } }), explanation);
  }
});

test("willingness uses each selected person's stable id, counts likes and distinguishes unknown and unwilling", () => {
  const prefs = new Map([[key(restaurant, a), "likes"], [key(restaurant, c), "unwilling"]]);
  const eligibility = members => exclusionReasons(restaurant, members, prefs);
  assert.ok(isWilling("likes") && isWilling("willing"));
  assert.ok(!isWilling("unknown") && !isWilling("unwilling") && !isWilling());
  assert.ok(["likes", "willing", "unknown", "unwilling"].every(isPreference));
  assert.ok(!isPreference("toString") && !isPreference("available"));
  assert.deepEqual(eligibility([a]), []);
  assert.equal(eligibility([]).length, 1);
  assert.match(eligibility([a, b])[0], /unknown/);
  assert.match(eligibility([a, c])[0], /not willing/);
  prefs.set(key(restaurant, b), "willing");
  assert.deepEqual(eligibility([a, b]), []);
  const names = new Map([[a, "Renamed"], [b, "Syd"]]);
  prefs.set(key(restaurant, a), "unknown");
  assert.match(exclusionReasons(restaurant, [a, b], prefs, id => names.get(id))[0], /^Renamed.*unknown/);
  assert.deepEqual(eligibility([b]), []);
  prefs.set(key(restaurant, a), "likes");
  assert.deepEqual(eligibility([a, b]), []);
  assert.deepEqual(exclusionReasons({ ...restaurant, archived: true }, [a, b], prefs), ["Archived"]);
  assert.ok(exclusionReasons(undefined, [a], prefs).length);
});

test("directory filters, preference transitions, archive, radius and predictable missing-distance ordering", () => {
  const nearby = { ...anotherLocation(restaurant), name: "Zed", coordinates: home };
  const unknown = { ...anotherLocation(restaurant), name: "Auburn", category: "Diner", cuisines: ["Local"] };
  const archived = { ...anotherLocation(restaurant), name: "Bistro", archived: true };
  const list = [restaurant, nearby, unknown, archived];
  const prefs = new Map([[key(restaurant, a), "likes"], [key(restaurant, b), "willing"], [key(nearby, b), "unwilling"]]);
  const names = (filters, origin = home) => filterDirectory(list, [a, b], prefs, origin, filters).map(i => i.restaurant.name);
  assert.deepEqual(names({}), ["Auburn", "Oak & Pine", "Zed"]);
  for (const search of ["oak", " east ", "21 MAIN", "new york"]) assert.deepEqual(names({ search }), ["Oak & Pine"]);
  assert.deepEqual(names({ search: "Greek" }), ["Oak & Pine", "Zed"]);
  assert.deepEqual(names({ search: "diner" }), ["Auburn"]);
  assert.deepEqual(names({ cuisine: "Italian", category: "takeout" }), ["Oak & Pine", "Zed"]);
  assert.deepEqual(names({ status: "archived" }), ["Bistro"]);
  assert.deepEqual(names({ status: "all", sort: "distance" }), ["Zed", "Oak & Pine", "Auburn", "Bistro"]);
  assert.deepEqual(names({ radius: 0 }), ["Zed"]);
  assert.deepEqual(names({ radius: 100 }), ["Oak & Pine", "Zed"]);
  assert.deepEqual(filterDirectory(list, [a, b], prefs, undefined, { radius: 10 }), []);
  assert.deepEqual(names({ preference: "everyone" }), ["Oak & Pine"]);
  assert.deepEqual(names({ person: a, preference: "willing" }), ["Oak & Pine"]);
  assert.deepEqual(names({ person: b, preference: "likes" }), []);
  assert.deepEqual(names({ person: a, preference: "unknown" }), ["Auburn", "Zed"]);
  assert.deepEqual(names({ preference: "unwilling" }), ["Zed"]);
  prefs.set(key(nearby, b), "likes");
  assert.deepEqual(names({ person: b, preference: "likes" }), ["Zed"]);
  assert.deepEqual(names({ preference: "everyone" }), ["Oak & Pine"]);
});
