import assert from "node:assert/strict";
import test from "node:test";
import {
  approve, backup, button, connect, date, device, expect, findRow, keys, legacy, meal, pull, series, settings,
  state, status, suite, week,
} from "./browser-household.mjs";

const tuesday = new Date(Date.parse(week) + 86400000).toISOString().slice(0, 10);
const soup = { ...meal, notes: "After rehearsal", utensils: "Ladle" };
const rice = { name: "Stir fry", ingredients: [{ name: "Brown rice", amount: "2 cups" }] };
const raw = {
  ...legacy,
  [keys.dinners]: JSON.stringify({ [week]: soup, [tuesday]: rice }),
  [keys.roll]: JSON.stringify({
    [week]: { "robin-a": "Unknown" },
    [tuesday]: { "robin-a": "Available", "robin-b": "Unavailable" },
  }),
};
const put = (kind, recordId, value, people = [], baseServerVersion = null) => ({
  operationId: crypto.randomUUID(), type: "put", kind, recordId, value, schemaVersion: 1, people, baseServerVersion,
});
const preference = (place, personId, preference, version) =>
  put("restaurant-preference", place.id + ":" + personId, { preference }, [{ personId, role: "diner" }], version);
function exchange(f, changes) {
  const page = f.exchange(changes);
  assert.deepEqual(page.rejected, []); assert.deepEqual(page.conflicts, []);
}
function seed(f) {
  const places = ["East", "West", "Pier", "Hill", "Ridge", "Market"].map((branch, i) => ({
    id: crypto.randomUUID(), name: "Maple", branch, address: (i + 1) + " Main St", cuisines: ["Thai"], category: "Diner",
    menu: "https://example.test/menu", website: "https://example.test/", coordinates: { lat: 40 + i / 100, lng: -74 },
    archived: i === 5,
  }));
  exchange(f, places.flatMap((place, i) => [
    put("restaurant", place.id, place),
    preference(place, f.people[0].id, "likes"),
    preference(place, f.people[1].id, i === 3 ? "unwilling" : i === 4 ? "unknown" : "willing"),
  ]));
  return places;
}
async function connected(browser, f, primary) {
  const client = await device(browser, f, { sharedSession: true, mobile: primary, raw: primary ? raw : undefined });
  await connect(client.p, f, primary); await approve(client.p);
  return client;
}
const planner = p => p.locator(".dinner-planner");
const actions = p => planner(p).locator(".dp-grid > li");
const selectionRows = async p => (await state(p)).rows.filter(r => r.kind === "dinner-selection");
const synced = p => expect(status(p)).toHaveText("Synced", { timeout: 15000 });
const open = (p, day) => button(p, "Plan dinner out for " + day).click();
const name = r => r.name + " · " + r.branch;
async function fits(p) {
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "planner fits the viewport");
}

test("an acknowledged dinner resumes checklist reconciliation after an interrupted download", async t => suite(t, async (f, browser) => {
  const { p, ctx } = await connected(browser, f, true);
  const url = "**/apps/family-calendar/exchange";
  let edited = false;
  await ctx.route(url, route => {
    if (edited) return route.abort();
    edited = route.request().postDataJSON().changes.some(op => op.kind === "dinner-plan");
    return route.continue();
  });
  await button(p, "Edit dinner for " + week).click();
  await p.getByLabel("Ingredients (optional)").fill("Corn");
  await button(p, "Save dinner").click();
  await expect.poll(async () => (await state(p)).s.groceryCleanup?.[week]).toEqual(["beans"]);
  const checks = () => f.rows().find(r => r.kind === "grocery-checks");
  assert.equal(checks().revision, 1);
  assert.equal((await findRow(p, "dinner-plan:" + week)).queue.length, 0);
  await p.reload();
  await expect(status(p)).toHaveText("Offline", { timeout: 15000 });
  exchange(f, [
    put("dinner-plan", tuesday, { ...rice, ingredients: [...rice.ingredients, { name: "Carrots" }] }, [], "1"),
    put("grocery-checks", week, { checked: ["beans", "brown rice", "carrots"] }, [], "1"),
  ]);
  await ctx.unroute(url);
  await pull(p);
  await synced(p);
  assert.deepEqual(JSON.parse(checks().payload).checked, ["brown rice", "carrots"]);
  assert.equal(checks().revision, 3);
  assert.equal((await state(p)).s.groceryCleanup, undefined);
}));

test("a rejected dinner edit leaves checks alone and a reviewed retry uses the latest week", async t => suite(t, async (f, browser) => {
  const { p, ctx } = await connected(browser, f, true);
  // Send one invalid meal to the real service. The on-device edit stays valid for a deliberate retry.
  const url = "**/apps/family-calendar/exchange";
  let rejected;
  await ctx.route(url, route => {
    const page = route.request().postDataJSON();
    const op = page.changes.find(change => change.kind === "dinner-plan");
    if (!op || rejected) return route.continue();
    rejected = op.operationId;
    op.value.name = "";
    return route.continue({ postData: JSON.stringify(page) });
  });
  await button(p, "Edit dinner for " + week).click();
  await p.getByLabel("Ingredients (optional)").fill("Corn");
  await button(p, "Save dinner").click();
  await settings(p);
  const card = p.getByRole("group", { name: "Conflicting entries" }).locator("article");
  await expect(card).toContainText("INVALID_PAYLOAD", { timeout: 15000 });
  const checks = () => f.rows().find(r => r.kind === "grocery-checks");
  assert.equal(checks().revision, 1);
  assert.deepEqual(JSON.parse(checks().payload).checked, ["beans", "brown rice"]);
  assert.deepEqual(JSON.parse(f.rows().find(r => r.kind === "dinner-plan" && r.id === week).payload), soup);
  assert.equal((await findRow(p, "dinner-plan:" + week)).queue[0].id, rejected);

  // Another device now needs Beans on Tuesday and checks a separate item.
  const checked = ["beans", "brown rice", "carrots"];
  exchange(f, [
    put("dinner-plan", tuesday, { ...rice, ingredients: [...rice.ingredients, { name: "BEANS" }, { name: "Carrots" }] }, [], "1"),
    put("grocery-checks", week, { checked }, [], "1"),
  ]);
  await button(card, "Keep device choice").click();
  await synced(p);
  const saved = f.rows().find(r => r.kind === "dinner-plan" && r.id === week);
  assert.equal(saved.revision, 2);
  assert.equal(JSON.parse(saved.payload).ingredients[0].name, "Corn");
  assert.equal(checks().revision, 2);
  assert.deepEqual((await findRow(p, "grocery-checks:" + week)).value.checked, checked);
  assert.deepEqual(JSON.parse(checks().payload).checked, checked);
}));

test("local dates, attendance and shortlist lead to deliberate dinner replacement with history", async t => suite(t, async (f, browser) => {
  const [east, west, pier] = seed(f);
  const { p } = await connected(browser, f, true);
  for (const view of ["Month", "3 Months", "Week"]) {
    await button(p, view).click();
    await p.locator('[data-calendar-date="' + date + '"]').click();
    await button(p, "Plan dinner out").click();
    await expect(planner(p).locator("header time")).toHaveAttribute("datetime", date);
    await button(p, "Back to calendar").click();
  }
  const occurrence = p.locator("[aria-labelledby=upcoming-events-heading] .eat-out").first();
  const occurrenceDate = (await occurrence.getAttribute("aria-label")).slice(-10);
  await occurrence.click();
  await expect(planner(p).locator("header time")).toHaveAttribute("datetime", occurrenceDate);
  await button(p, "Back to calendar").click();

  await open(p, week);
  const inputs = planner(p).getByRole("checkbox");
  await expect(inputs).toHaveCount(2);
  await expect(inputs.nth(0)).not.toBeChecked(); await expect(inputs.nth(1)).not.toBeChecked();
  await expect(planner(p)).toContainText("Unknown"); await expect(planner(p)).toContainText("No reply");
  await expect(button(p, "Confirm participants")).toBeDisabled();
  await inputs.nth(0).check(); await inputs.nth(1).check();
  await expect(planner(p).locator(".dp-warning")).toContainText("confirmed availability");
  await button(p, "Confirm participants").click();
  await expect(actions(p)).toHaveCount(3);
  await fits(p);
  const reasons = planner(p).locator("details").filter({ hasText: "Not eligible" });
  await reasons.locator("summary").click();
  for (const reason of ["is not willing", "unknown preference", "Archived"]) await expect(reasons).toContainText(reason);
  for (const place of [east, west, pier]) await button(p, "Exclude " + name(place)).click();
  for (const action of ["Start poll", "Randomize order", "Choose directly"]) await expect(button(p, action)).toBeDisabled();
  for (const place of [east, west, pier]) await button(p, "Restore " + name(place)).click();
  await button(p, "Choose directly").click();
  await button(p, "Choose " + name(east)).click();
  await expect(planner(p).getByLabel("Dinner notes")).toHaveValue(soup.notes);
  await expect(planner(p)).toContainText("checks clear");
  let warning;
  p.once("dialog", d => { warning = d.message(); return d.dismiss(); });
  await button(p, "Save dinner plan").click();
  assert.match(warning, /Replace Soup/);
  assert.deepEqual((await findRow(p, "dinner-plan:" + week)).value, soup);
  assert.deepEqual((await findRow(p, "grocery-checks:" + week)).value.checked, ["beans", "brown rice"]);
  await synced(p);
  // A change from another writer after choosing a restaurant invalidates the proposal.
  exchange(f, [
    put("restaurant", east.id, { ...east, archived: true }, [], "1"),
    preference(west, f.people[1].id, "unwilling", "1"),
  ]);
  await pull(p);
  await expect(button(p, "Save dinner plan")).toBeDisabled();
  await expect(planner(p).locator("[role=alert]")).toContainText("Archived");
  await button(p, "Back to choices").click();
  await expect(button(p, "Choose " + name(west))).toBeDisabled();
  await button(p, "Choose " + name(pier)).click();
  await fits(p);
  const startWrite = f.requests.length;
  f.faults.loseNextWrite = true;
  p.once("dialog", d => d.accept());
  await button(p, "Save dinner plan").click();
  await expect(planner(p).locator(".dp-plan")).toContainText(name(pier));
  await synced(p);
  assert.ok(f.requests.some(r => r.lost));
  const writes = f.requests.slice(startWrite).filter(r => r.body?.changes?.length);
  const meals = writes.filter(r => r.body.changes.some(op => op.kind === "dinner-plan"));
  assert.equal(meals[0].lost, true);
  assert.deepEqual(meals[0].body.changes, meals[1].body.changes);
  assert.ok(writes.findIndex(r => r.body.changes.some(op => op.kind === "grocery-checks")) > writes.indexOf(meals[1]));
  const plan = (await findRow(p, "dinner-plan:" + week)).value;
  assert.equal(plan.name, name(pier)); assert.equal(plan.notes, soup.notes); assert.equal(plan.utensils, soup.utensils);
  assert.equal(plan.cook, undefined); assert.deepEqual(plan.ingredients, []);
  assert.deepEqual(plan.outing.participants, f.people.map(person => person.id));
  assert.equal(plan.outing.selectionId, (await selectionRows(p))[0].id);
  const { archived, ...snapshot } = pier;
  assert.deepEqual(plan.outing.restaurant, snapshot);
  assert.deepEqual((await findRow(p, "grocery-checks:" + week)).value.checked, ["brown rice"]);
  assert.deepEqual((await findRow(p, "dinner-plan:" + tuesday)).value, rice);
  const rows = f.rows();
  assert.equal(rows.filter(r => r.kind === "dinner-plan" && r.id === week).length, 1);
  assert.equal(rows.find(r => r.kind === "dinner-plan" && r.id === week).revision, 2);
  assert.deepEqual(rows.filter(r => r.kind === "event").map(r => JSON.parse(r.payload)), [series]);
  assert.equal(rows.filter(r => r.kind === "roll-call").length, 3);
  assert.equal(JSON.parse(rows.find(r => r.kind === "roll-call" && r.id.startsWith(week)).payload).availability, "Unknown");
  await settings(p);
  const evidence = (await backup(p)).calendar.evidence.find(e => e.reason === "Dinner and grocery checks before eating out");
  assert.deepEqual(evidence.data.dinner, soup); assert.deepEqual(evidence.data.checks.checked, ["beans", "brown rice"]);
  exchange(f, [put("restaurant", pier.id, { ...pier, name: "Renamed", archived: true }, [], "1")]);
  await pull(p);
  await button(p, "Back to calendar").click();
  const card = p.locator(".dinner-days > li").filter({ has: button(p, "Edit dinner for " + week) });
  await expect(card).toContainText(name(pier)); await expect(card.getByText("Menu")).toHaveAttribute("href", pier.menu);
  await expect(p.locator(".grocery-checklist").getByRole("checkbox")).toBeChecked();
  await button(p, "Edit dinner for " + week).click();
  await expect(p.locator(".dinner-form").getByLabel("Ingredients")).toHaveCount(0);
  await p.locator(".dinner-form").getByLabel("Dinner notes").fill("Keep this dinner");
  await button(p, "Save dinner").click();
  await expect(card).toContainText("Keep this dinner");
  await synced(p);
  assert.deepEqual((await findRow(p, "dinner-plan:" + week)).value.outing, plan.outing);
}));

test("review checks both devices' synced preferences and flags a saved offline outing on reconnect", async t => suite(t, async (f, browser) => {
  const [east, west] = seed(f);
  const { p, ctx } = await connected(browser, f, true);
  const { p: other } = await connected(browser, f, false);
  await button(other, "Restaurants").click();
  async function decline(place) {
    await button(other.getByRole("article", { name: name(place), exact: true }), "Edit").click();
    const form = other.getByRole("dialog");
    await form.getByLabel("Preference for Robin a").selectOption("unwilling");
    await button(form, "Save restaurant").click();
    await expect(form).toHaveCount(0);
    await synced(other);
  }
  await open(p, tuesday);
  await button(p, "Confirm participants").click();
  await button(p, "Choose directly").click();
  await expect(button(p, "Choose " + name(east))).toBeVisible();
  await synced(p);
  await button(p, "Choose " + name(east)).click();
  const check = button(p, "Sync and review"), save = button(p, "Save dinner plan");
  const review = planner(p).locator(".dp-review");
  await expect(review).toContainText("Local eligibility only");
  await expect(review).toContainText("Last completed sync");
  await planner(p).getByLabel("Dinner notes").fill("Meet outside");
  const gate = Promise.withResolvers();
  await p.route("**/family-calendar/exchange", async route => {
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  await check.click();
  try {
    await expect(review).toContainText("Syncing and checking eligibility");
    await expect(save).toBeDisabled();
  } finally { gate.resolve(); }
  await expect(review).toContainText("Eligibility checked against household sync");
  await expect(planner(p).getByLabel("Dinner notes")).toHaveValue("Meet outside");
  await fits(p);
  await settings(p); await button(p, "Pause sync").click();
  await expect(review).toContainText("Sync paused");
  await expect(check).toBeDisabled(); await expect(save).toBeEnabled();
  await decline(east);
  await button(p, "Resume sync").click();
  await check.click();
  await expect(review).toContainText("Eligibility checked against household sync");
  await expect(planner(p).getByRole("alert")).toContainText("is not willing");
  await expect(save).toBeDisabled();
  assert.deepEqual((await findRow(p, "dinner-plan:" + tuesday)).value, rice);
  await button(p, "Back to choices").click();
  await button(p, "Choose " + name(west)).click();
  // A failed forced exchange must not reuse a previous success as confirmation.
  await p.route("**/family-calendar/exchange", route => route.fulfill({ status: 503 }), { times: 1 });
  await check.click();
  await expect(review).toContainText("Couldn’t complete sync");
  await expect(review).toContainText("Local eligibility only");
  await check.click();
  await expect(review).toContainText("Eligibility checked against household sync");
  await ctx.setOffline(true);
  await expect(review).toContainText("Local eligibility only · Offline");
  await expect(check).toBeDisabled();
  await decline(west);
  await expect(save).toBeEnabled();
  p.once("dialog", d => d.accept());
  await save.click();
  const current = planner(p).locator(".dp-plan");
  await expect(current).toContainText(name(west));
  const pending = await findRow(p, "dinner-plan:" + tuesday);
  assert.equal(pending.queue.length, 1);
  assert.equal(f.rows().find(r => r.kind === "dinner-plan" && r.id === tuesday).revision, 1);
  await ctx.setOffline(false);
  await synced(p); await pull(other);
  await expect(current).toContainText("is not willing");
  await expect(current).toContainText("Your saved plan is unchanged");
  for (const client of [p, other]) {
    assert.deepEqual((await findRow(client, "dinner-plan:" + tuesday)).value, pending.value);
    assert.equal((await findRow(client, "restaurant-preference:" + west.id + ":" + f.people[0].id)).value.preference, "unwilling");
  }
  assert.equal(f.rows().find(r => r.kind === "dinner-plan" && r.id === tuesday).revision, 2);
}));

test("offline randomized order survives restart and a competing selection on a second device", async t => suite(t, async (f, browser) => {
  const places = seed(f);
  const { p, ctx } = await connected(browser, f, true);
  const { p: desktop, ctx: other } = await connected(browser, f, false);
  await p.evaluate(async () => { await navigator.serviceWorker.ready; });
  await ctx.setOffline(true); await other.setOffline(true);
  for (const client of [p, desktop]) {
    await open(client, tuesday);
    const diners = planner(client).getByRole("checkbox");
    await expect(diners.nth(0)).toBeChecked(); await expect(diners.nth(1)).not.toBeChecked();
    await expect(planner(client)).toContainText("Unavailable");
    await button(client, "Confirm participants").click();
    // The nonparticipant’s willingness does not restrict this shortlist.
    await expect(actions(client)).toHaveCount(5);
  }
  await button(desktop, "Choose directly").click();
  await expect(button(desktop, "Cancel selection")).toBeVisible();
  await button(p, "Exclude " + name(places[4])).click();
  await button(p, "Randomize order").click();
  await expect(button(p, "Reshuffle")).toBeVisible();
  const row = (await selectionRows(p))[0];
  assert.deepEqual(row.value.order.toSorted(), places.slice(0, 4).map(x => x.id).toSorted());
  assert.equal(row.queue.length, 1);
  const rendered = client => actions(client).locator(".place-details h4").allTextContents();
  const ordered = row.value.order.map(id => name(places.find(r => r.id === id)));
  assert.deepEqual(await rendered(p), ordered);
  await fits(p);
  await button(p, "Back to calendar").click(); await open(p, tuesday);
  assert.deepEqual(await rendered(p), ordered);
  await p.reload(); await expect(status(p)).toHaveText("Offline");
  await open(p, tuesday); await expect(button(p, "Reshuffle")).toBeVisible();
  assert.deepEqual(await rendered(p), ordered);
  await ctx.grantPermissions(["geolocation"], { origin: f.origin });
  await ctx.setGeolocation({ latitude: 41, longitude: -75 });
  await button(p, "Use current location").click();
  await expect(button(p, "Refresh current location")).toBeVisible();
  assert.deepEqual(await rendered(p), ordered);
  await button(p, "Reshuffle").click();
  await expect(planner(p)).toContainText("Order reshuffled");
  const shuffled = await findRow(p, row.key);
  assert.equal(shuffled.queue.length, 2);
  assert.deepEqual(shuffled.value.order.toSorted(), row.value.order.toSorted());
  assert.deepEqual((await findRow(p, "dinner-plan:" + tuesday)).value, rice);
  await other.setOffline(false); await synced(desktop);
  await ctx.setOffline(false); await synced(p); await pull(desktop);
  for (const client of [p, desktop]) {
    await expect(planner(client).locator(".dp-options button")).toHaveCount(2);
    assert.deepEqual((await findRow(client, row.key)).value, shuffled.value);
  }
  desktop.once("dialog", d => d.accept());
  await button(desktop, "Cancel selection").click();
  await expect(planner(desktop)).toContainText("Cancelled selections (1)");
  await synced(desktop); await pull(p);
  await expect(planner(p)).toContainText("Cancelled selections (1)");
  await planner(desktop).locator(".dp-options button").filter({ hasText: "Randomized order" }).click();
  assert.deepEqual(await rendered(desktop), await rendered(p));
  const last = places.find(r => r.id === shuffled.value.order.at(-1));
  await button(desktop, "Choose " + name(last)).click();
  assert.deepEqual((await findRow(desktop, "dinner-plan:" + tuesday)).value, rice);
  desktop.once("dialog", d => d.accept());
  await button(desktop, "Save dinner plan").click();
  await expect(planner(desktop).locator(".dp-plan")).toContainText(name(last));
  await synced(desktop); await pull(p);
  assert.equal((await findRow(p, "dinner-plan:" + tuesday)).value.outing.restaurant.id, last.id);
  assert.deepEqual((await findRow(p, row.key)).value.order, shuffled.value.order);
  assert.equal((await selectionRows(p)).length, 2);
  await expect(button(p, "New selection")).toBeVisible();
}));

test("competing offline dinner choices retain both plans until the household reviews the dated decision", async t => suite(t, async (f, browser) => {
  const [east, west] = seed(f);
  const a = await connected(browser, f, true);
  const b = await connected(browser, f, false);
  await Promise.all([a.ctx.setOffline(true), b.ctx.setOffline(true)]);
  for (const [p, place] of [[a.p, east], [b.p, west]]) {
    await open(p, tuesday);
    await button(p, "Confirm participants").click();
    await button(p, "Choose directly").click();
    await button(p, "Choose " + name(place)).click();
    p.once("dialog", dialog => dialog.accept());
    await button(p, "Save dinner plan").click();
    await expect(planner(p).locator(".dp-plan")).toContainText(name(place));
  }
  const key = "dinner-plan:" + tuesday;
  const alternate = (await findRow(b.p, key)).value;
  await a.ctx.setOffline(false); await synced(a.p);
  await b.ctx.setOffline(false);
  await button(b.p, "Back to calendar").click(); await settings(b.p);
  const review = b.p.getByRole("group", { name: "Conflicting entries" }).locator("article").filter({ hasText: name(east) });
  await expect(review).toContainText(name(west), { timeout: 15000 });
  assert.deepEqual((await findRow(b.p, key)).value, alternate);
  assert.equal((await findRow(b.p, key)).server.value.outing.restaurant.id, east.id);
  await review.getByRole("button", { name: "Use shared choice", exact: true }).click();
  await synced(b.p); await pull(a.p);
  for (const { p } of [a, b]) assert.equal((await findRow(p, key)).value.outing.restaurant.id, east.id);
  const evidence = (await backup(b.p)).calendar.evidence;
  assert.ok(evidence.some(entry => entry.reason === "Before conflict decision" &&
    entry.data.key === key && entry.data.value.outing.restaurant.id === west.id));
}));

test("keeping offline dinner notes republishes the original outing and its attendees on both devices", async t => suite(t, async (f, browser) => {
  const [east, west] = seed(f);
  const a = await connected(browser, f, true);
  const b = await connected(browser, f, false);
  const key = "dinner-plan:" + tuesday;
  const notes = "Meet outside after rehearsal";
  const participants = index => [{ personId: f.people[index].id, role: "participant" }];
  const currentPlan = p => planner(p).getByRole("region", { name: "Current dinner plan" });
  async function saveOuting(place) {
    await button(a.p, "Confirm participants").click();
    await button(a.p, "Choose directly").click();
    await button(a.p, "Choose " + name(place)).click();
    a.p.once("dialog", dialog => dialog.accept());
    await button(a.p, "Save dinner plan").click();
    await expect(currentPlan(a.p)).toContainText(name(place));
    await synced(a.p);
  }

  await open(a.p, tuesday);
  await saveOuting(east);
  await pull(b.p);
  const original = await findRow(b.p, key);
  assert.equal(original.value.outing.restaurant.id, east.id);
  assert.deepEqual(original.people, participants(0));

  await b.ctx.setOffline(true);
  await button(b.p, "Edit dinner for " + tuesday).click();
  const form = b.p.locator(".dinner-form");
  await form.getByLabel("Dinner notes").fill(notes);
  await button(form, "Save dinner").click();
  await expect(form).toHaveCount(0);
  const saved = await findRow(b.p, key);
  assert.deepEqual(saved.value, { ...original.value, notes });
  assert.deepEqual(saved.people, original.people);
  assert.equal(saved.queue.length, 1);

  await button(a.p, "New selection").click();
  await planner(a.p).getByRole("checkbox", { name: "Include Robin a (Robin)", exact: true }).uncheck();
  await planner(a.p).getByRole("checkbox", { name: "Include Robin b (Robin)", exact: true }).check();
  await saveOuting(west);
  const replacement = await findRow(a.p, key);
  assert.deepEqual(replacement.value.outing.participants, [f.people[1].id]);
  assert.deepEqual(replacement.people, participants(1));

  await b.ctx.setOffline(false);
  await settings(b.p);
  const review = b.p.getByRole("group", { name: "Conflicting entries" }).locator("article").filter({ hasText: notes });
  await expect(review).toContainText(name(west), { timeout: 15000 });
  await expect(review).toContainText(name(east));
  await button(review, "Keep device choice").click();
  await expect(review).toHaveCount(0);
  await synced(b.p);
  await pull(a.p);
  assert.deepEqual(JSON.parse(f.rows().find(row => row.kind === "dinner-plan" && row.id === tuesday).payload), saved.value);

  await open(b.p, tuesday);
  for (const { p } of [a, b]) {
    const syncedDinner = await findRow(p, key);
    assert.deepEqual(syncedDinner.value, saved.value);
    assert.deepEqual(syncedDinner.people, participants(0));
    assert.deepEqual(syncedDinner.server.people, participants(0));
    await expect(currentPlan(p)).toContainText(name(east));
    await expect(currentPlan(p)).toContainText(notes);
    await expect(currentPlan(p)).toContainText("Robin a (Robin)");
    await expect(currentPlan(p)).not.toContainText("Robin b (Robin)");
  }
}));
