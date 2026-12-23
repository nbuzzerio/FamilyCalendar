import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hook = registerHooks({
  resolve(specifier, context, next) {
    return next(context.parentURL?.endsWith(".ts") && /^\.\.?\//.test(specifier) && !specifier.endsWith(".ts")
      ? specifier + ".ts" : specifier, context);
  },
});
const { parseCapabilities, rejectedFloors, selectProtocol } = await import("./sync/policy.ts");
const { editsBetween, rebasedValue } = await import("./sync/mutations.ts");
const { initialSettings, rowFor, enqueue, participantLinks, supported } = await import("./sync/model.ts");
const { applyPage, rebaseLocalChoice, selectBatch } = await import("./sync/replication.ts");
hook.deregister();

const event = { id: "qa-event", date: "2026-11-01", time: "01:30", title: "Original", notes: "Remove this note",
  extensions: { future: { opaque: 1 } } };
const attendee = [{ personId: "12345678-1234-4123-8123-123456789003", role: "guest" }];
const owner = "12345678-1234-4123-8123-123456789001";
const otherDevice = "12345678-1234-4123-8123-123456789002";
const cap = (minReader, minWriter, genericWrites = false, protocols = [1, 2]) =>
  parseCapabilities({ appId: "family-calendar", protocols, genericWrites, policy: { minReader, minWriter } });
const snapshot = (value, serverVersion, people = attendee, deviceId = otherDevice) => ({
  kind: "event", recordId: event.id, schemaVersion: 1, deleted: value === null, value, people, serverVersion, deviceId, updatedBy: owner,
});
const page = (changes = [], results = [], hasMore = false) => ({ cursor: "next-page", changes, results, hasMore });

function fixture() {
  const records = new Map(), evidence = [];
  const row = rowFor("event", event.id, structuredClone(event), attendee);
  row.server = snapshot(row.value, "1");
  records.set(row.key, row);
  return { row, evidence, draft: {
    settings: { ...initialSettings(), phase: "ready", owner }, rows: records,
    put(row) { records.set(row.key, row); },
    archive(reason, data) { evidence.push({ reason, data: structuredClone(data) }); },
  } };
}
function revise(row, value) {
  row.value = value;
  row.revision++;
  enqueue(row);
  return row.queue.at(-1);
}

test("G1 uses V1 writes at 1/1, holds writes at 1/2 and requires advertised generic writes at 2/2", () => {
  const dual = selectProtocol(cap(1, 1));
  assert.deepEqual(dual, { read: true, write: 1, floors: { minReader: 1, minWriter: 1 } });
  const freeze = selectProtocol(cap(1, 2), dual.floors);
  assert.equal(freeze.read, true);
  assert.equal(freeze.write, null);
  assert.equal(selectProtocol(cap(1, 1), freeze.floors).write, null);
  assert.equal(selectProtocol(cap(2, 2), freeze.floors).write, null);
  const active = selectProtocol(cap(2, 2, true, [2]), freeze.floors);
  assert.equal(active.write, 2);
  assert.equal(selectProtocol(cap(1, 1), active.floors).write, null);
  assert.equal(selectProtocol(cap(1, 1, false, [1]), active.floors).read, false);
  assert.equal(selectProtocol(cap(3, 3, true), active.floors).read, false);
  assert.equal(selectProtocol(cap(2, 3, true), active.floors).write, null);
  assert.equal(selectProtocol(cap(1, 1), rejectedFloors("WRITER_UPDATE_REQUIRED", 1)).write, null);
  assert.equal(selectProtocol(cap(2, 2, true), rejectedFloors("READER_UPDATE_REQUIRED", 2)).read, false);
  for (const data of [null, {}, { protocols: [2], genericWrites: true },
    { protocols: [2], genericWrites: true, policy: null, minReader: 2, minWriter: 2 }]) {
    assert.throws(() => parseCapabilities(data), /policy is unavailable/);
  }
});

test("V2 uses an immutable, revisioned patch including explicit removal and retains unsupported snapshot data", () => {
  const { draft, row, evidence } = fixture();
  const { notes, ...desired } = { ...event, title: "Edited" };
  const intent = revise(row, desired);
  assert.equal(intent.unsubmitted, true);
  const [op] = selectBatch(draft, 2);
  assert.deepEqual(op, { operationId: intent.id, type: "patch", kind: "event", recordId: event.id, schemaVersion: 1,
    baseServerVersion: "1", edits: [{ op: "set", path: ["title"], value: "Edited" }, { op: "remove", path: ["notes"] }] });
  revise(row, { ...desired, title: "Successor" });
  assert.deepEqual(selectBatch(draft, 2), [op]);
  assert.deepEqual(selectBatch(draft, 1), []);
  const accepted = { operationId: op.operationId, status: "accepted", serverVersion: "2" };
  applyPage(draft, page([snapshot(desired, "2")], [accepted]), [op], false, 2, false);
  assert.deepEqual(evidence[0].data.outcome, accepted);
  assert.equal(row.value.title, "Successor");
  const [next] = selectBatch(draft, 2);
  assert.equal(next.baseServerVersion, "2");
  assert.notEqual(next.operationId, op.operationId);
  assert.throws(() => applyPage(draft, page([], [accepted]), [op], false, 2, false), /Acknowledgement mismatch/);
  const opaque = { ...snapshot([1, { preserved: true }], "1"), kind: "future-kind", schemaVersion: 7 };
  applyPage(draft, page([opaque]), [], false, null, false);
  assert.deepEqual(draft.rows.get("future-kind:" + event.id).server, opaque);
  assert.equal(draft.rows.get("future-kind:" + event.id).value, null);
});

test("association replacement retains other roles and a V2 deletion carries its own schema and base", () => {
  const { draft, row } = fixture();
  const links = [...attendee, { personId: otherDevice, role: "observer" }];
  row.people = links;
  const intent = revise(row, { ...event, title: "Associated event" });
  const [put] = selectBatch(draft, 2);
  assert.equal(put.type, "put");
  assert.equal(put.baseServerVersion, "1");
  assert.equal(put.operationId, intent.id);
  assert.deepEqual(put.people, links);
  assert.deepEqual(put.value.extensions, event.extensions);
  applyPage(draft, page([snapshot(put.value, "2", links)], [
    { operationId: put.operationId, status: "accepted", serverVersion: "2" },
  ]), [put], false, 2, false);
  revise(row, null);
  const [removal] = selectBatch(draft, 2);
  assert.equal(removal.type, "delete");
  assert.equal(removal.schemaVersion, 1);
  assert.equal(removal.baseServerVersion, "2");
});

test("activation waits for a complete read and recognizes a lost V1 acknowledgement before the successor", () => {
  const { draft, row, evidence } = fixture();
  const desired = { ...event, title: "V1 reached PSS" };
  revise(row, desired);
  const [v1] = selectBatch(draft, 1);
  revise(row, { ...desired, title: "Saved during freeze" });
  const accepted = snapshot(desired, "2", attendee, draft.settings.device);
  applyPage(draft, page([accepted], [], true), [], true, null, false);
  assert.equal(row.queue.length, 2);
  assert.deepEqual(selectBatch(draft, 2), []);
  applyPage(draft, page(), [], false, 2, true);
  assert.equal(row.queue.length, 1);
  assert.equal(row.value.title, "Saved during freeze");
  assert.equal(evidence[0].data.attempt.operation.operationId, v1.operationId);
  assert.equal(evidence[0].data.outcome.status, "observed");
  assert.deepEqual(selectBatch(draft, 2)[0].edits, [{ op: "set", path: ["title"], value: "Saved during freeze" }]);
});

test("activation reissues an unchanged V1 base under a fresh ID and holds an uncertain outcome for review", () => {
  for (const newer of [false, true]) {
    const { draft, row, evidence } = fixture();
    const intent = revise(row, { ...event, title: "Pending V1" });
    // As stored by an installed V1 bundle: a candidate may already have been sent.
    delete intent.unsubmitted;
    delete intent.base;
    applyPage(draft, page(newer ? [snapshot({ ...event, title: "Unseen intermediate" }, "3")] : []), [], false, 2, true);
    const [retry] = selectBatch(draft, 2);
    if (newer) {
      assert.equal(retry, undefined);
      assert.match(row.conflict, /current shared entry/);
      assert.equal(row.queue[0].operation.operationId, intent.id);
    } else {
      assert.equal(evidence[0].data.outcome.status, "no-shared-write");
      assert.notEqual(retry.operationId, intent.id);
      assert.equal(retry.baseServerVersion, "1");
    }
  }
});

test("an independent event edit can rebase, while a stale edit cannot recreate a removed event", () => {
  const { draft, row } = fixture();
  revise(row, { ...event, title: "Local title" });
  const [op] = selectBatch(draft, 2);
  const shared = snapshot({ ...event, notes: "Shared note", extensions: { future: { opaque: 2 } } }, "2");
  const conflict = (operation, current) => ({ operationId: operation.operationId, status: "conflict", code: "VERSION_CONFLICT", current });
  applyPage(draft, page([shared], [conflict(op, shared)]), [op], false, 2, false);
  assert.deepEqual(row.value, { ...shared.value, title: "Local title" });
  const [merged] = selectBatch(draft, 2);
  assert.deepEqual(merged.edits, [{ op: "set", path: ["title"], value: "Local title" }]);
  const deleted = snapshot(null, "3", []);
  applyPage(draft, page([deleted], [conflict(merged, deleted)]), [merged], false, 2, false);
  assert.equal(row.server.deleted, true);
  assert.equal(row.value.title, "Local title");
  assert.match(row.conflict, /Both devices/);
  assert.deepEqual(selectBatch(draft, 2), []);
  assert.deepEqual(editsBetween({ extension: { a: 1, b: 2 } }, { extension: { a: 1 } }), [{ op: "remove", path: ["extension", "b"] }]);
  assert.equal(rebasedValue({ field: "base" }, { field: "mine" }, { field: "theirs" }, false), undefined);
});

test("keeping a dinner's device notes retains its outing and attendees alongside unrelated shared links", () => {
  const { draft } = fixture();
  const dinner = { name: "East Cafe", ingredients: [], outing: {
    selectionId: crypto.randomUUID(), restaurant: { id: crypto.randomUUID(), name: "East Cafe", cuisines: [] },
    participants: [owner],
  } };
  const localLinks = [...participantLinks([owner]), ...attendee];
  const row = rowFor("dinner-plan", "2026-11-02", dinner, localLinks);
  const base = { kind: row.kind, recordId: row.id, value: dinner, people: localLinks,
    deleted: false, schemaVersion: 1, serverVersion: "1" };
  row.server = base;
  draft.put(row);
  const chosen = { ...dinner, notes: "Meet outside" };
  revise(row, chosen);
  const [attempt] = selectBatch(draft, 2);
  const observer = { personId: otherDevice, role: "observer" };
  const shared = { ...base, serverVersion: "2", people: [...participantLinks([otherDevice]), ...attendee, observer],
    value: { ...dinner, name: "West Cafe", extensions: { map: "shared" }, outing: {
      selectionId: crypto.randomUUID(), restaurant: { id: crypto.randomUUID(), name: "West Cafe", cuisines: [] },
      participants: [otherDevice],
    } } };
  applyPage(draft, page([shared], [{ operationId: attempt.operationId, status: "conflict", code: "VERSION_CONFLICT", current: shared }]),
    [attempt], false, 2, false);
  assert.equal(supported(base), true);
  assert.equal(supported(shared), true);
  assert.deepEqual(row.people, base.people);

  rebaseLocalChoice(row, row.queue[0].base);
  const expected = { ...chosen, extensions: shared.value.extensions };
  const expectedPeople = [...attendee, observer, ...participantLinks([owner])];
  assert.deepEqual(row.value, expected);
  assert.deepEqual(row.people, expectedPeople);
  row.queue = [];
  delete row.conflict;
  enqueue(row);
  const [resolution] = selectBatch(draft, 2);
  assert.equal(resolution.type, "put");
  assert.equal(resolution.baseServerVersion, shared.serverVersion);
  assert.deepEqual(resolution.value, expected);
  assert.deepEqual(resolution.people, expectedPeople);
});

test("V2 dinner receipts persist grocery reconciliation until a completed fresh download", () => {
  const { draft } = fixture();
  const week = "2026-11-02";
  const meal = rowFor("dinner-plan", week, { name: "Soup", ingredients: [{ name: "Beans" }, { name: "Carrots" }] });
  const checks = rowFor("grocery-checks", week, { checked: ["beans", "carrots", "salt"] });
  for (const row of [meal, checks]) {
    row.server = { kind: row.kind, recordId: row.id, value: row.value, people: [], deleted: false, schemaVersion: 1, serverVersion: "1" };
    draft.put(row);
  }
  revise(meal, { name: "Carrot soup", ingredients: [{ name: "Carrots" }] });
  const [op] = selectBatch(draft, 2);
  applyPage(draft, page([], [{ operationId: op.operationId, status: "accepted", serverVersion: "2" }], true), [op], true, 2, false);
  assert.deepEqual(draft.settings.groceryCleanup, { [week]: ["beans"] });
  assert.deepEqual(checks.value.checked, ["beans", "carrots", "salt"]);
  applyPage(draft, page(), [], true, 2, false);
  assert.equal(checks.queue.length, 0);
  const cleanup = applyPage(draft, page(), [], false, 2, true);
  assert.equal(cleanup, true);
  assert.deepEqual(checks.value.checked, ["carrots", "salt"]);
  const [next] = selectBatch(draft, 2);
  assert.equal(next.kind, "grocery-checks");
  assert.equal(next.baseServerVersion, "1");
  assert.deepEqual(next.edits, [{ op: "set", path: ["checked"], value: ["carrots", "salt"] }]);
});
