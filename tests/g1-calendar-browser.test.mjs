import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";

const approvedFingerprint = "48cb50e88b935e7f28d668b20ca0071be802106a4f3436525363cb51e232b228";
const { CALENDAR_G1_QUALIFICATION_ORIGIN: originValue, CALENDAR_G1_QUALIFICATION_FINGERPRINT: fingerprint,
  CALENDAR_G1_QUALIFICATION_PASSWORD: password, CALENDAR_G1_QUALIFICATION_SPACE: spaceName,
  CALENDAR_G1_QUALIFICATION_PATH: previewPath = "/apps/calendar/" } = process.env;
const supplied = Boolean(originValue || fingerprint || password || spaceName);
const endpoint = "/api/v1/apps/family-calendar";
const button = (p, name) => p.getByRole("button", { name, exact: true });
const summary = p => p.locator(".sync-summary [role=status]");
const editor = p => p.locator(".event-form");
const seen = (p, text) => p.getByText(text, { exact: true }).waitFor();

async function synced(page) {
  await page.waitForFunction(() => document.querySelector(".sync-summary [role=status]")?.textContent === "Synced");
}

async function advanced(page) {
  const panel = page.locator(".sync-settings");
  if (!await panel.evaluate(element => element.open)) await page.getByText("Advanced sync settings", { exact: true }).click();
}

async function connect(page) {
  await advanced(page);
  await page.getByLabel("Household password").fill(password);
  await button(page, "Sign in").click();
  const space = page.getByLabel("Shared Space", { exact: true });
  const option = space.locator("option").filter({ hasText: `${spaceName} · ` });
  await option.waitFor({ state: "attached" });
  await space.selectOption(await option.getAttribute("value"));
  const backup = page.waitForEvent("download");
  await button(page, "Export backup").click();
  await (await backup).delete();
  await page.getByLabel("I saved my backup", { exact: false }).check();
  await button(page, "Download for comparison").click();
  await button(page, "Approve reconciliation").click();
  await synced(page);
}

function exchanges(page, origin) {
  const transcript = [];
  page.on("response", response => {
    if (response.ok() && response.url() === origin + endpoint + "/exchange") {
      transcript.push(response.json().then(body => ({ body, request: response.request().postDataJSON() })));
    }
  });
  return () => Promise.all(transcript);
}

async function stored(page, id) {
  return page.evaluate(id => new Promise((resolve, reject) => {
    const open = indexedDB.open("family-calendar-sync");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(["records", "settings", "evidence"]);
      const row = tx.objectStore("records").get("event:" + id);
      const settings = tx.objectStore("settings").get("calendar");
      const evidence = tx.objectStore("evidence").getAll();
      tx.onabort = () => { db.close(); reject(tx.error); };
      tx.oncomplete = () => {
        db.close();
        resolve({ row: row.result, device: settings.result.device, space: settings.result.space,
          outcomes: evidence.result.filter(entry => entry.reason === "Sync operation outcome" && entry.data.recordId === id).map(entry => entry.data.outcome) });
      };
    };
  }), id);
}

async function edit(page, title, next, notes) {
  await button(page, "Edit " + title).first().click();
  await editor(page).getByLabel("Title", { exact: true }).fill(next);
  await editor(page).getByLabel("Notes (optional)").fill(notes);
  await button(page, "Save event").click();
  await seen(page, "Event updated.");
}

function receipt(pages, id, type) {
  for (const { request, body } of pages) {
    const op = request.changes.find(op => op.recordId === id && op.type === type && body.acceptedOperationIds.includes(op.operationId));
    if (!op) continue;
    assert.equal(request.protocolVersion, 2); assert.equal(request.reader, 2); assert.equal(request.writer, 2);
    const result = body.results.find(result => result.operationId === op.operationId);
    assert.equal(result.status, "accepted");
    return { request, op, result };
  }
  assert.fail(`No accepted application ${type} for ${id}`);
}

test("Studio G1: a signed-in Calendar writes, another device reads and reloads, and stale replay preserves a tombstone", {
  skip: supplied ? false : "Requires Studio's verified activated Calendar G1 fixture",
  timeout: 150_000,
}, async t => {
  assert.ok(originValue && fingerprint === approvedFingerprint && password && spaceName, "Supply the verified G1 fixture inputs");
  const origin = new URL(originValue);
  assert.equal(origin.hostname, "127.0.0.1");
  assert.equal(origin.protocol, "http:");
  assert.ok(origin.port);
  assert.equal(origin.href, origin.origin + "/");
  assert.ok(["/apps/calendar/", "/calendar/"].includes(previewPath));
  const url = origin.origin + previewPath;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const writer = await browser.newContext({ timezoneId: "America/New_York" });
  const reader = await browser.newContext({ timezoneId: "Europe/London", viewport: { width: 390, height: 844 } });
  const a = await writer.newPage(), b = await reader.newPage();
  for (const page of [a, b]) page.setDefaultTimeout(15_000);
  const writes = exchanges(a, origin.origin), reads = exchanges(b, origin.origin);
  const id = crypto.randomUUID();
  const value = { id, title: "G1 DST " + id.slice(0, 8), date: "2026-11-01", time: "01:30", notes: "Remove this note",
    extensions: { future: { opaque: [1, true] } } };
  const original = [value, ...Array.from({ length: 25 }, (_, i) => ({ id: crypto.randomUUID(), title: `G1 page sample ${i}`, date: value.date }))];
  await a.addInitScript(({ previewPath, original }) => {
    if (location.pathname === previewPath && !localStorage.getItem("family-calendar.events.v1")) {
      localStorage.setItem("family-calendar.events.v1", JSON.stringify(original));
    }
  }, { previewPath, original });
  await a.goto(url);
  await connect(a);
  const capabilities = await a.request.get(origin.origin + endpoint + "/sync-capabilities");
  assert.ok(capabilities.ok());
  const data = await capabilities.json(), floors = data.policy ?? data;
  assert.equal(floors.minReader, 2); assert.equal(floors.minWriter, 2);
  assert.equal(data.genericWrites, true); assert.ok(data.protocols.includes(2));
  const create = receipt(await writes(), id, "put");
  assert.equal(create.result.serverVersion, "1");

  await a.waitForFunction(() => navigator.serviceWorker.controller);
  await writer.setOffline(true);
  const edited = value.title + " after offline edit";
  await edit(a, value.title, edited, "");
  await a.reload(); await button(a, "Edit " + edited).first().waitFor();
  assert.equal(await summary(a).textContent(), "Offline");
  assert.equal((await stored(a, id)).row.queue.length, 1);
  await writer.setOffline(false);
  await synced(a);
  const patch = receipt(await writes(), id, "patch");
  assert.equal(patch.op.baseServerVersion, "1");
  assert.equal(patch.result.serverVersion, "2");
  assert.ok(patch.op.edits.some(edit => edit.op === "remove" && edit.path.join("/") === "notes"));

  await b.goto(url); await connect(b);
  const pages = await reads();
  assert.ok(pages.some(({ body }) => body.hasMore), "Independent read must paginate");
  const downloaded = pages.find(({ body }) => body.changes.some(s => s.recordId === id && s.serverVersion === "2"));
  assert.ok(downloaded, "Independent read must include the accepted patch revision");
  const remote = downloaded.body.changes.find(s => s.recordId === id && s.serverVersion === "2");
  const { notes, ...expected } = { ...value, title: edited };
  assert.deepEqual(remote.value, expected);
  assert.equal(remote.deviceId, patch.request.deviceId);
  assert.equal(downloaded.request.protocolVersion, 2);
  assert.equal(downloaded.request.spaceId, patch.request.spaceId);
  assert.notEqual(downloaded.request.deviceId, patch.request.deviceId);
  assert.deepEqual(downloaded.request.changes, []);
  await button(b, "Edit " + edited).first().waitFor();
  await b.waitForFunction(() => navigator.serviceWorker.controller);
  await reader.setOffline(true); await b.reload();
  await button(b, "Edit " + edited).first().waitFor();
  const persistedReader = await stored(b, id);
  assert.deepEqual(persistedReader.row.value, expected);
  assert.equal(persistedReader.device, downloaded.request.deviceId);
  assert.equal(persistedReader.space, patch.request.spaceId);
  assert.deepEqual((await stored(a, id)).outcomes, [create.result, patch.result]);

  await edit(b, edited, edited + " from a stale device", "Local copy");
  a.once("dialog", dialog => dialog.accept());
  await button(a, "Delete " + edited).first().click();
  await button(a, "Delete " + edited).first().waitFor({ state: "detached" });
  await synced(a);
  const removal = receipt(await writes(), id, "delete");
  assert.equal(removal.op.baseServerVersion, "2");
  assert.equal(removal.result.serverVersion, "3");
  await reader.setOffline(false);
  await advanced(b);
  const review = b.getByRole("group", { name: "Conflicting entries" }).locator("article").filter({ hasText: id });
  await review.getByText("Shared · No saved entry", { exact: true }).waitFor();
  assert.equal((await stored(b, id)).row.value.notes, "Local copy");
  await button(review, "Use shared choice").click();
  await synced(b);

  const session = await a.request.get(origin.origin + "/api/v1/auth/session");
  assert.ok(session.ok());
  const headers = { Origin: origin.origin, "X-CSRF-Token": (await session.json()).csrfToken };
  const resend = body => a.request.post(origin.origin + endpoint + "/exchange", { headers, data: body });
  const replay = await resend({ ...patch.request, cursor: null, changes: [patch.op] });
  assert.ok(replay.ok());
  assert.deepEqual((await replay.json()).results, [patch.result]);
  const stale = await resend({ ...patch.request, cursor: null, changes: [{ ...patch.op, operationId: crypto.randomUUID() }] });
  assert.ok(stale.ok());
  const [staleResult] = (await stale.json()).results;
  assert.equal(staleResult.status, "conflict");
  assert.equal(staleResult.current.deleted, true);
  assert.equal(staleResult.current.serverVersion, "3");
  const legacy = await resend({ protocolVersion: 1, appId: "family-calendar", deviceId: patch.request.deviceId,
    spaceId: patch.request.spaceId, cursor: null, changes: [{ ...create.op, operationId: crypto.randomUUID() }] });
  assert.equal(legacy.status(), 409);
  const legacyError = (await legacy.json()).error.code;
  assert.ok(["READER_UPDATE_REQUIRED", "WRITER_UPDATE_REQUIRED"].includes(legacyError));

  await Promise.all([writer.setOffline(true), reader.setOffline(true)]);
  for (const page of [a, b]) {
    await page.reload(); await button(page, "Sync").waitFor();
    const { row } = await stored(page, id);
    assert.equal(row.value, null); assert.equal(row.server.deleted, true); assert.equal(row.server.serverVersion, "3");
  }
  console.log(JSON.stringify({ evidence: "calendar-activated-g1-write-and-readback", fingerprint, floors,
    writer: patch.request.deviceId, reader: persistedReader.device, space: persistedReader.space,
    create: create.result, patch: { operation: patch.op, receipt: patch.result }, removal: removal.result,
    independent: { snapshot: remote, paginated: true, offlineReloadedRecord: persistedReader.row.value }, legacyError, staleReplay: staleResult.status }));
});
