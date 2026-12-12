import { test } from "node:test";
import assert from "node:assert/strict";
import {
  approve, backup, button, connect, device, expect, findRow, legacy, pull, settings, state, status, suite, week,
} from "./browser-household.mjs";

const main = p => p.getByRole("region", { name: "Restaurants", exact: true });
const dialog = p => p.getByRole("dialog");
const field = (p, name) => dialog(p).getByLabel(name, { exact: true });
const choice = (p, letter) => dialog(p).getByLabel("Preference for Robin " + letter);
const branch = (p, where) => main(p).getByRole("article", { name: "Oak & Pine · " + where, exact: true });
const filter = (p, name) => main(p).getByRole("combobox", { name, exact: true });
const synced = p => expect(status(p)).toHaveText("Synced", { timeout: 15000 });
async function save(p) {
  await button(dialog(p), "Save restaurant").click();
  await expect(dialog(p)).toHaveCount(0);
}
async function openDirectory(p) {
  await button(p, "Restaurants").click();
  await expect(main(p)).toBeVisible();
}
async function sample(p) {
  await button(p, "Add restaurant").click();
  await field(p, "Restaurant name").fill("Oak & Pine");
  await field(p, "Branch").fill("East");
  await field(p, "Street address, city and postal code").fill("24 Pearl St & 1st, Brooklyn");
  await field(p, "Cuisines (comma separated)").fill("Greek, Italian");
  await field(p, "Category").fill("Local cafés");
  await field(p, "Website URL").fill("https://example.com/");
  await field(p, "Menu URL").fill("https://example.com/menu");
  await field(p, "Notes").fill("<img src=x onerror=alert()> Try the special");
  await field(p, "Restaurant coordinates").fill("40.7005, -73.99");
}
async function setHome(p) {
  await button(p, "Set home").click();
  await field(p, "Home coordinates").fill("40.7005, -73.99");
  await button(p, "Save home").click();
  await expect(dialog(p)).toHaveCount(0);
}

test("directory editing, branch copies, filters, archive and independent offline household preferences", async t => suite(t, async (f,browser) => {
  const { p } = await device(browser, f, { sharedSession: true, raw: legacy });
  p.setDefaultTimeout(8000);
  await connect(p, f, true); await approve(p);
  await openDirectory(p);
  await sample(p);
  await choice(p, "a").selectOption("likes");
  await choice(p, "b").selectOption("willing");
  await field(p, "Menu URL").fill("javascript:alert(1)");
  await button(p, "Save restaurant").click();
  await expect(dialog(p).getByRole("alert")).toContainText("http or https");
  await field(p, "Menu URL").fill("https://example.com/menu");
  await save(p);
  const east = branch(p, "East"), west = branch(p, "West");
  await expect(east).toContainText("Straight-line distance unknown");
  await expect(east.getByRole("link", { name: "Menu" })).toHaveAttribute("href", "https://example.com/menu");
  await east.getByText("Notes", { exact: true }).click();
  await expect(east).toContainText("<img src=x onerror=alert()>");
  await expect(east.locator("img")).toHaveCount(0);
  await setHome(p);
  await expect(east).toContainText("0.0 mi straight-line");
  await button(east, "Add another location").click();
  await expect(dialog(p)).toContainText("Possible duplicate");
  await expect(field(p, "Restaurant name")).toHaveValue("Oak & Pine");
  await expect(field(p, "Restaurant coordinates")).toHaveValue("");
  await expect(field(p, "Branch")).toHaveValue("");
  await expect(choice(p, "a")).toHaveValue("unknown");
  await button(p, "Copy preferences").click();
  await expect(choice(p, "a")).toHaveValue("likes");
  await button(p, "Reset preferences").click();
  await expect(choice(p, "a")).toHaveValue("unknown");
  await choice(p, "b").selectOption("unwilling");
  await field(p, "Branch").fill("West");
  await save(p);
  await expect(west).toContainText("Not willing");
  await expect(west).toContainText("Unknown");
  await button(east, "Edit").click();
  await field(p, "Street address, city and postal code").fill("25 Pearl St, Brooklyn");
  await button(p, "Save restaurant").click();
  await expect(dialog(p).getByRole("alert")).toContainText("Verify, replace or clear");
  await dialog(p).getByLabel("I verified these coordinates").check();
  await save(p);
  await expect(east).toContainText("25 Pearl St");
  await main(p).getByLabel("Search restaurants").fill("25 pearl");
  await expect(west).toHaveCount(0);
  await main(p).getByLabel("Search restaurants").fill("");
  await main(p).getByText("More filters").click();
  await filter(p, "Cuisine").selectOption("Greek");
  await filter(p, "Category").selectOption("Local cafés");
  await filter(p, "Sort by").selectOption("distance");
  await main(p).getByLabel("Radius (miles)").fill("30");
  await expect(east).toBeVisible(); await expect(west).toHaveCount(0);
  await main(p).getByLabel("Radius (miles)").fill("");
  await filter(p, "Preference").selectOption("unwilling");
  await expect(west).toBeVisible(); await expect(east).toHaveCount(0);
  await button(p, "Reset filters").click();
  await button(west, "Archive").click(); await expect(west).toHaveCount(0);
  await filter(p, "Status").selectOption("archived");
  await button(west, "Restore").click(); await expect(west).toHaveCount(0);
  await filter(p, "Status").selectOption("active");
  await expect(west).toBeVisible();
  await synced(p);
  const shared = f.rows().filter(r => r.kind === "restaurant");
  assert.equal(shared.length, 2);
  const id = shared.find(r => JSON.parse(r.payload).branch === "East").id;
  const pref = index => "restaurant-preference:" + id + ":" + f.people[index].id;
  const { p: phone, ctx: mobile } = await device(browser, f, { sharedSession: true, mobile: true });
  await connect(phone, f); await approve(phone);
  await openDirectory(phone);
  const phoneEast = branch(phone, "East");
  await expect(phoneEast).toContainText("0.0 mi straight-line");
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mobile.setOffline(true);
  await button(phoneEast, "Edit").click();
  assert.equal(await dialog(phone).evaluate(d => d.scrollWidth <= d.clientWidth), true);
  await choice(phone, "b").selectOption("likes");
  await save(phone);
  assert.deepEqual((await state(phone)).rows.filter(r => r.queue.length).map(r => r.key), [pref(1)]);
  await button(east, "Edit").click();
  await choice(p, "a").selectOption("unwilling");
  await save(p); await synced(p);
  await mobile.setOffline(false); await synced(phone); await pull(p);
  for (const page of [p, phone]) {
    assert.equal((await findRow(page, pref(0))).value.preference, "unwilling");
    assert.equal((await findRow(page, pref(1))).value.preference, "likes");
  }
  // An overlapping edit to a single member stays visible until reviewed.
  await mobile.setOffline(true);
  await button(phoneEast, "Edit").click(); await choice(phone, "b").selectOption("unknown"); await save(phone);
  await button(east, "Edit").click(); await choice(p, "b").selectOption("willing"); await save(p); await synced(p);
  await mobile.setOffline(false); await settings(phone);
  await expect(phoneEast).toContainText("conflicting entries", { timeout: 12000 });
  const conflict = await findRow(phone, pref(1));
  assert.equal(conflict.value.preference, "unknown");
  assert.equal(conflict.server.value.preference, "willing");
  await button(phone, "Use shared choice").click(); await synced(phone);
  assert.equal((await findRow(phone, pref(1))).value.preference, "willing");

  f.renamePerson(); await pull(p);
  await expect(east.locator("dl")).toContainText("Robin renamed");
  for (const kind of ["Category", "Person"]) {
    await button(p, "Week").click(); await button(p, "Edit label Robin a").click();
    await p.getByRole("combobox", { name: "Label type" }).selectOption(kind);
    await button(p, "Save label").click(); await synced(p);
    await openDirectory(p);
    if (kind === "Category") await expect(east.locator("dl")).not.toContainText("Robin renamed");
    else await expect(east.locator("dl")).toContainText("Robin renamed");
    assert.equal((await findRow(p, pref(0))).value.preference, "unwilling");
  }
  await button(p, "Week").click(); await button(p, "Delete label Robin a").click(); await synced(p);
  await openDirectory(p);
  await expect(east.locator("dl")).not.toContainText("Robin renamed");
  assert.equal((await findRow(p, pref(0))).value.preference, "unwilling");
}));

test("one opt-in reading follows the planner and directory in memory only, until Use home or reload", async t => suite(t, async (f,browser) => {
  const { p, ctx } = await device(browser, f, { sharedSession: true, mobile: true, raw: legacy });
  await connect(p, f, true); await approve(p);
  await ctx.grantPermissions(["geolocation"], { origin: f.origin });
  await ctx.setGeolocation({ latitude: 40.811111, longitude: -73.922222 });
  await p.addInitScript(() => {
    window.lookups = 0;
    const geo = navigator.geolocation;
    const locate = geo.getCurrentPosition.bind(geo);
    geo.getCurrentPosition = (ok, fail, options) => {
      window.lookups++;
      if (window.failureCode) fail({ code: window.failureCode });
      else locate(ok, fail, options);
    };
    geo.watchPosition = () => { window.lookups += 100; };
  });
  await p.reload();
  await openDirectory(p);
  await setHome(p); await sample(p); await choice(p, "a").selectOption("willing"); await save(p); await synced(p);
  await button(p, "Week").click(); await openDirectory(p);
  await pull(p);
  assert.equal(await p.evaluate(() => window.lookups), 0);
  const east = branch(p, "East");
  await expect(east).toContainText("0.0 mi straight-line");
  await button(p, "Use current location").click();
  await expect(button(p, "Refresh current location")).toBeVisible();
  await expect(east).not.toContainText("0.0 mi straight-line");
  assert.equal(await p.evaluate(() => window.lookups), 1);
  const link = new URL(await east.getByRole("link", { name: "Directions" }).getAttribute("href"));
  assert.deepEqual([...link.searchParams], [["api", "1"], ["destination", "40.7005, -73.99"]]);
  const distance = await east.locator(".place-distance").textContent();
  await button(p, "Week").click();
  await button(p, "Plan dinner out for " + week).click();
  await p.getByRole("checkbox", { name: /^Include Robin a/ }).check();
  await button(p, "Confirm participants").click();
  const candidate = p.locator(".dinner-planner .place-distance");
  await expect(candidate).toHaveText(distance);
  assert.equal(await p.evaluate(() => window.lookups), 1);
  await ctx.setGeolocation({ latitude: 41.133333, longitude: -74.244444 });
  await button(p, "Refresh current location").click();
  await expect(candidate).not.toHaveText(distance);
  const refreshed = await candidate.textContent();
  await button(p, "Manage restaurants").click();
  await expect(east.locator(".place-distance")).toHaveText(refreshed);
  assert.equal(await p.evaluate(() => window.lookups), 2);
  await pull(p); await settings(p);
  const exported = await backup(p);
  for (const saved of [exported, await state(p), f.rows(), f.requests, await p.evaluate(() => [{ ...localStorage }, { ...sessionStorage }])]) {
    assert.doesNotMatch(JSON.stringify(saved), /40\.811111|-73\.922222|41\.133333|-74\.244444/);
  }
  assert.deepEqual(exported.calendar.records.find(r => r.kind === "restaurant-home").value.coordinates, { lat: 40.7005, lng: -73.99 });
  await button(p, "Use home").click();
  await expect(east).toContainText("0.0 mi straight-line");
  await p.getByRole("button", { name: /^Return to dinner/ }).click();
  await expect(candidate).toHaveText("0.0 mi straight-line");
  await button(p, "Manage restaurants").click();
  for (const [code, error] of [[1, "permission denied"], [2, "unavailable"], [3, "timed out"]]) {
    await p.evaluate(n => { window.failureCode = n; }, code);
    await button(p, "Use current location").click();
    await expect(main(p).getByRole("alert")).toContainText(error);
    await expect(east).toContainText("0.0 mi straight-line");
  }
  assert.equal(await p.evaluate(() => window.lookups), 5);
  await p.evaluate(() => { window.failureCode = 0; });
  await button(p, "Use current location").click();
  await expect(east.locator(".place-distance")).toHaveText(refreshed);
  await p.reload(); await openDirectory(p);
  assert.equal(await p.evaluate(() => window.lookups), 0);
  await expect(east).toContainText("0.0 mi straight-line");
}));
