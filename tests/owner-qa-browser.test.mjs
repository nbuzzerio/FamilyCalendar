import test from "node:test";
import assert from "node:assert/strict";
import { approve, button, chromium, connect, device, expect, login, pull, state, status } from "./browser-household.mjs";
import { ownerFixture } from "./owner-qa.mjs";

test("seeded restaurant QA uses the normal connection flow and a shared poll across two profiles", async t => {
  const f = await ownerFixture();
  t.after(() => f.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  assert.equal(new URL(f.url).hostname, "127.0.0.1");
  const clients = [];
  for (const mobile of [false, true]) {
    const { p } = await device(browser, f, { mobile });
    await expect(status(p)).toHaveText("Sign in required");
    await login(p);
    await connect(p, f);
    await approve(p);
    const { s, rows } = await state(p);
    assert.deepEqual(s.mappings.map(([,id]) => id).sort(), f.people.map(person => person.id).sort());
    assert.equal(rows.filter(r => r.kind === "restaurant").length, 5);
    assert.equal(rows.find(r => r.kind === "dinner-plan" && r.id === f.tomorrow).value.name, "Taco night");
    await button(p, "Restaurants").click();
    await expect(button(p, "Edit home")).toBeVisible();
    await expect(p.getByRole("article", { name: /Oak Table/ })).toHaveCount(2);
    await button(p, "Week").click();
    clients.push(p);
  }
  const [desktop, phone] = clients;
  await button(desktop, "Plan dinner out for " + f.today).click();
  for (const name of ["Alex", "Sam"]) await expect(desktop.getByLabel("Include " + name)).toBeChecked();
  for (const name of ["Casey", "Riley"]) await expect(desktop.getByLabel("Include " + name)).not.toBeChecked();
  await button(desktop, "Confirm participants").click();
  await expect(desktop.getByRole("heading", { name: "Shortlist (3)" })).toBeVisible();
  await button(desktop, "Start poll").click();
  await expect(desktop.getByLabel("I am", { exact: true })).toBeVisible();
  await expect(status(desktop)).toHaveText("Synced", { timeout: 12000 });
  await pull(phone);
  await button(phone, "Review poll for " + f.today).click();
  await phone.getByLabel("I am", { exact: true }).selectOption({ label: "Sam" });
  await expect(phone.getByRole("heading", { name: "Your ballot · Sam" })).toBeVisible();
  await expect(phone.getByRole("checkbox", { name: /^Approve / })).toHaveCount(3);
  await button(phone, "Back to calendar").click();
  if (!await button(phone, "Edit dinner for " + f.tomorrow).count()) await button(phone, "Next dinner week").click();
  await expect(phone.getByRole("checkbox", { name: /Pinto beans for dinner week/ })).toBeChecked();
});
