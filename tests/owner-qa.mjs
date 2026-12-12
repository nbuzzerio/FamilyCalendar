import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dateKey, localDate } from "../src/events.ts";
import { weekDays } from "../src/calendar.ts";
import { fixture, password } from "./local-service.mjs";

// Each launch gets a new household and database. Use the same validator and
// change log as browser writes, including the service's 32-operation limit.
function seed(f, today, tomorrow) {
  const changes = [];
  function put(kind, recordId, value, people = []) {
    changes.push({ kind, recordId, value, people, operationId: crypto.randomUUID(),
      type: "put", schemaVersion: 1, baseServerVersion: null });
  }
  for (const person of f.people) {
    const id = crypto.randomUUID();
    put("label", id, { id, name: person.displayName, kind: "Person", color: "#365c47" },
      [{ personId: person.id, role: "label-person" }]);
  }
  function reply(date, person, availability) {
    put("roll-call", date + ":" + person.id, { availability }, [{ personId: person.id, role: "attendee" }]);
  }
  const [alex, sam, casey, riley] = f.people;
  for (const date of [today, tomorrow]) {
    reply(date, alex, "Available");
    reply(date, sam, "Available");
  }
  reply(today, casey, "Unknown");
  reply(today, riley, "Unavailable");
  // Casey and Riley have no response tomorrow.
  put("restaurant-home", "home", { coordinates: { lat: 40.741, lng: -73.989 } });
  function place(listing, preferences) {
    const id = crypto.randomUUID();
    put("restaurant", id, { ...listing, id, archived: false });
    for (const [person, preference] of preferences) {
      put("restaurant-preference", id + ":" + person.id, { preference }, [{ personId: person.id, role: "diner" }]);
    }
  }
  const oak = { name: "Oak Table", cuisines: ["American", "Italian"], category: "Casual dining" };
  place({ ...oak, branch: "East", address: "10 Sample Lane", coordinates: { lat: 40.743, lng: -73.98 } },
    [[alex, "likes"], [sam, "willing"], [casey, "willing"], [riley, "willing"]]);
  place({ ...oak, branch: "West", address: "84 Sample Lane", coordinates: { lat: 40.736, lng: -74.012 } },
    [[alex, "willing"], [sam, "likes"], [casey, "unwilling"]]);
  place({ name: "Pine Noodles", cuisines: ["Thai"], category: "Takeout" },
    [[alex, "willing"], [sam, "willing"], [casey, "likes"]]);
  place({ name: "Cedar Café", cuisines: ["French"], category: "Café", coordinates: { lat: 40.75, lng: -73.991 } },
    [[alex, "willing"], [sam, "unknown"]]);
  place({ name: "Market Pizza", cuisines: ["Italian"], category: "Pizzeria", coordinates: { lat: 40.734, lng: -73.991 } },
    [[alex, "likes"], [sam, "unwilling"]]);
  put("dinner-plan", tomorrow, { name: "Taco night", cook: "Sam", notes: "Meet at six",
    ingredients: [{ name: "Pinto beans", amount: "1 can" }, { name: "Limes", amount: "2" }] });
  put("grocery-checks", dateKey(weekDays(localDate(tomorrow))[0]), { checked: ["pinto beans"] });
  for (let offset = 0; offset < changes.length; offset += 32) {
    const batch = changes.slice(offset, offset + 32);
    const result = f.exchange(batch);
    if (result.acceptedOperationIds.length !== batch.length) {
      throw Error("Fixture setup failed. Build Personal Sync Service with Calendar validators. " +
        result.results.filter(r => r.status !== "accepted").map(r => r.code).join(", "));
    }
  }
}

export async function ownerFixture() {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York",
    year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const next = localDate(today);
  next.setDate(next.getDate() + 1);
  const tomorrow = dateKey(next);
  const f = await fixture({ personNames: ["Alex", "Sam", "Casey", "Riley"] });
  try {
    seed(f, today, tomorrow);
    return { ...f, today, tomorrow };
  } catch (error) {
    await f.close();
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const f = await ownerFixture();
  console.log([
    "Restaurant QA · " + f.url,
    "Synthetic household password · " + password,
    "Use two clean browser profiles. In each, open Advanced sync settings, sign in and export a backup.",
    "Confirm Household Calendar, check consent, download the comparison and approve reconciliation.",
    f.today + " · Plan dinner out with Alex and Sam. Three places qualify. Try voting in both profiles.",
    f.tomorrow + " · Replace Taco night and check the groceries for its week.",
    "SQLite fixture · " + f.dir,
    "Press Ctrl+C to stop. Each launch creates a fresh test household.",
  ].join("\n"));
  process.once("SIGINT", () => void f.close());
}
