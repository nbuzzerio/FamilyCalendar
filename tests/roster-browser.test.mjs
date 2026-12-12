import assert from "node:assert/strict";
import test from "node:test";
import {
  advanced, answer, approve, backup, button, connect, device, expect, findRow, keys, labels, legacy,
  pull, settings, state, status, suite, week,
} from "./browser-household.mjs";

const tuesday = new Date(Date.parse(week) + 86400000).toISOString().slice(0, 10);
const warning = scope => scope.locator(".household-warning");
const matches = p => p.getByRole("group", { name: "Match Calendar people" });
async function match(p, label, person) {
  const row = matches(p).locator(":scope > div").filter({ hasText: label.id });
  await row.locator("select").selectOption(person.id);
  await button(row, "Confirm match").click();
  await expect(row).toHaveCount(0);
}

test("unmatched labels stay visible, matching updates suggestions and dinner choices leave Roll Call intact", async t => suite(t, async (f, browser) => {
  const raw = {
    ...legacy,
    [keys.labels]: JSON.stringify([...labels, { ...labels[0], id: "trip", name: "Travel", kind: "Category" }]),
    [keys.roll]: JSON.stringify({ [week]: { "robin-a": "Unknown" }, [tuesday]: { "robin-a": "Unavailable", "robin-b": "Available" } }),
  };
  const { p } = await device(browser, f, { raw, sharedSession: true, mobile: true });
  await settings(p);
  await expect(button(p, "Sign out")).toBeVisible();
  await advanced(p).locator(":scope > summary").click();
  await button(p, "Restaurants").click();
  const directory = p.locator(".restaurants"), dialog = p.getByRole("dialog");
  await expect(warning(directory)).toContainText("Robin a");
  await expect(warning(directory)).toContainText("Robin b");
  await expect(warning(directory)).not.toContainText("Travel");
  await button(warning(directory), "Open Advanced sync settings").click();
  await expect(matches(p)).toBeFocused();
  await match(p, labels[0], f.people[0]);
  await expect(warning(directory)).not.toContainText("Robin a");
  await expect(warning(directory)).toContainText("Robin b");
  await button(p, "Add restaurant").click();
  await expect(warning(dialog)).toContainText("Robin b");
  await expect(warning(dialog)).toContainText("Match Calendar people");
  await expect(dialog.getByLabel(/^Preference for Robin a/)).toBeVisible();
  await expect(dialog.getByLabel(/^Preference for Robin b/)).toHaveCount(0);
  await button(dialog, "Cancel").click();
  await button(p, "Week").click();
  await button(p, "Plan dinner out for " + tuesday).click();
  const planner = p.locator(".dinner-planner"), members = planner.locator(".dp-members label");
  await expect(warning(planner)).toContainText("Robin b");
  await expect(members).toHaveCount(1);
  await button(warning(planner), "Open Advanced sync settings").click();
  await match(p, labels[1], f.people[1]);
  await expect(warning(planner)).toHaveCount(0);
  await expect(members).toHaveCount(2);
  await expect(members.nth(0)).toContainText("Unavailable");
  await expect(members.nth(0).getByRole("checkbox")).not.toBeChecked();
  await expect(members.nth(1)).toContainText("Available");
  await expect(members.nth(1).getByRole("checkbox")).toBeChecked();
  const attendance = async () => (await state(p)).rows.filter(r => r.kind === "roll-call");
  const before = await attendance();
  assert.equal(before.length, 3);
  await members.nth(0).getByRole("checkbox").check();
  await button(p, "Confirm participants").click();
  await button(p, "Back to calendar").click();
  await button(p, "Plan dinner out for " + week).click();
  await expect(members.nth(0)).toContainText("Unknown");
  await expect(members.nth(1)).toContainText("Available (default) · No reply");
  await expect(members.locator("input:checked")).toHaveCount(0);
  assert.deepEqual(await attendance(), before);

  await button(p, "Back to calendar").click();
  await answer(p, 0).selectOption("");
  await expect(answer(p, 0)).toHaveValue("");
  await button(p, "Plan dinner out for " + week).click();
  await expect(members.nth(0)).toContainText("Available (default) · No reply");
  await expect(members.locator("input:checked")).toHaveCount(0);
  assert.equal((await findRow(p, "roll-call:" + week + ":" + f.people[0].id)).value, null);
}));

test("recovered missing, archived, held and inconsistent links identify each affected label", async t => suite(t, async (f, browser) => {
  const { p } = await device(browser, f, { mobile: true });
  await settings(p);
  const file = await backup(p);
  const [active, archived] = f.people;
  Object.assign(file.calendar.settings, {
    directoryOwner: crypto.randomUUID(), people: [active, { ...archived, archived: true }], mappings: [],
  });
  function label(id, name, personId, link = personId, hold) {
    file.calendar.settings.mappings.push([id, personId]);
    file.calendar.records.push({
      kind: "label", id, value: { ...labels[0], id, name }, hold,
      people: [{ personId: link, role: "label-person" }],
    });
  }
  label("a", "Alex", active.id);
  label("b", "Sam", archived.id);
  label("c", "Sam", crypto.randomUUID());
  label("d", "Casey", active.id, archived.id);
  label("e", "Riley", active.id, active.id, "Review this label");
  await p.getByText("Recover a backup", { exact: true }).click();
  p.once("dialog", d => d.accept());
  await p.getByLabel("Calendar backup").setInputFiles({
    name: "roster.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)),
  });
  await expect(p.getByText("Recovered on this device.", { exact: false })).toBeVisible();
  await button(p, "Restaurants").click();
  const issues = warning(p.locator(".restaurants"));
  await expect(issues.locator("li")).toHaveCount(4);
  await expect(issues).toContainText("Sam · b — The directory Person is archived");
  await expect(issues).toContainText("Sam · c — Sync to refresh the missing directory Person");
  await expect(issues).toContainText("Casey — The saved match and label link disagree");
  await expect(issues).toContainText("Riley — Check Records needing review");
  await button(p, "Week").click();
  await button(p, "Plan dinner out for " + week).click();
  await expect(warning(p.locator(".dinner-planner")).locator("li")).toHaveCount(4);
  await expect(p.locator(".dp-members label")).toHaveCount(1);
  await expect(p.locator(".dp-members label")).toContainText("Alex");
}));

test("conflicting Person links warn before selection and aliases converge without transferring attendance", async t => suite(t, async (f, browser) => {
  const { p, ctx } = await device(browser, f, { raw: legacy, sharedSession: true });
  await connect(p, f, true); await approve(p);
  const second = await ctx.newPage();
  await second.goto(f.url); await expect(status(second)).toHaveText("Synced", { timeout: 12000 });
  await button(p, "Restaurants").click();
  await button(p, "Add restaurant").click();
  const dialog = p.getByRole("dialog");
  await expect(warning(dialog)).toHaveCount(0);
  const label = await findRow(p, "label:robin-a");
  f.exchange([{
    operationId: crypto.randomUUID(), type: "put", kind: "label", recordId: label.id,
    schemaVersion: 1, baseServerVersion: label.server.serverVersion, value: label.value,
    people: [{ role: "label-person", personId: f.people[1].id }],
  }]);
  await pull(second);
  await expect(warning(dialog)).toContainText("The roster changed");
  await expect(warning(dialog)).toContainText("Robin a");
  await button(dialog, "Cancel").click();
  const directory = p.locator(".restaurants");
  await expect(warning(directory)).toContainText("Robin a");
  await expect(warning(directory)).toContainText("Conflicting entries");
  await button(p, "Week").click();
  await button(p, "Plan dinner out for " + week).click();
  const planner = p.locator(".dinner-planner"), members = planner.locator(".dp-members label");
  await expect(warning(planner)).toContainText("Robin a");
  await expect(members).toHaveCount(1);
  await expect(members).toContainText("Robin b");
  await button(warning(planner), "Open Advanced sync settings").click();
  const conflicts = p.getByRole("group", { name: "Conflicting entries" });
  await expect(conflicts).toBeFocused();
  await button(conflicts, "Use shared choice").click();
  await expect(warning(planner)).toHaveCount(0);
  await expect(members).toHaveCount(1);
  await expect(members).toContainText("Robin a / Robin b");
  await expect(members).toContainText("No reply");
  assert.equal((await findRow(p, "roll-call:" + week + ":" + f.people[0].id)).value.availability, "Unknown");
}));
