import { access, request, type Draft, type View } from "./database";
import { editRow, reconcileRemovedIngredients, rememberRemovedIngredients } from "./calendar-data";
import { bytes, enqueue, hasLocalChoice, object, unsupportedRecord, keyOf, localProblem, rowFor, same, supported, type CalendarSnapshot, type Intent, type Link, type Operation, type Row, type Snapshot, type Value } from "./model";
import { legacyOutcome, linksEqual, observeAttempt, prepareMutation, rebasedValue, setBase } from "./mutations";
import type { Protocol } from "./policy";
import { compareBallots, isSelection } from "../selections";

export type Result = { operationId: string; status: "accepted"; serverVersion: string } |
  { operationId: string; status: "conflict"; current: Snapshot | null; code: string } |
  { operationId: string; status: "rejected"; code: string };
export type Page = { cursor: string; hasMore: boolean; changes: Snapshot[]; results: Result[] };
function equalsRemote(row: Row, snap: Snapshot) {
  return same(row.value, snap.value) && (snap.deleted || linksEqual(row.people, snap.people));
}
export function mappingNeeded(v: View) {
  const ids = new Set<string>();
  for (const r of v.rows.values()) {
    if (r.kind === "label" && r.value?.kind === "Person") ids.add(r.id);
    if (r.kind === "legacy-attendance") ids.add(r.id.slice(11));
  }
  const map = new Map(v.settings.mappings);
  return [...ids].filter(id => !map.has(id));
}
export type AttendanceDecision = { labelValue: Value | null; personValue: Value | null; keep: "label" | "person"; person: string };
export function attendanceDifferences(v: View, label: string, person: string) {
  const differences = [];
  for (const source of v.rows.values()) {
    if (source.kind !== "legacy-attendance" || source.id.slice(11) !== label) continue;
    const existing = v.rows.get(keyOf("roll-call", source.id.slice(0,11) + person));
    if (existing && !same(existing.value, source.value)) differences.push({ source, existing });
  }
  return differences;
}
export function mapPerson(label: string, person: string, decisions: Record<string, AttendanceDecision> = {}) {
  return access("readwrite", d => {
    const backedUp = d.settings.exportedRevision === d.settings.localRevision;
    if (!d.settings.people.some(p => p.id === person)) throw Error("Select a directory Person.");
    const mappings = new Map(d.settings.mappings);
    if (mappings.has(label) && mappings.get(label) !== person) throw Error("This label already has a confirmed identity.");
    const responses = [...d.rows.values()].filter(r => r.kind === "legacy-attendance" && r.id.slice(11) === label);
    const differences = attendanceDifferences(d,label,person);
    for (const {source,existing} of differences) {
      const decision = decisions[source.key];
      if (!decision || decision.person !== person || !same(source.value,decision.labelValue) || !same(existing.value,decision.personValue)) {
        throw Error("Choose which attendance response to keep for " + source.id.slice(0,10) + " before confirming the match.");
      }
    }
    d.archive("Confirmed Calendar identity", { label, person, responses, differences, decisions });
    mappings.set(label, person); d.settings.mappings = [...mappings];
    const row = d.rows.get(keyOf("label", label));
    if (row?.value?.kind === "Person") editRow(d, "label", label, row.value, [...row.people.filter(p => p.role !== "label-person"), { personId: person, role: "label-person" }]);
    for (const r of responses) {
      const id = r.id.slice(0,11) + person;
      const existing = d.rows.get(keyOf("roll-call",id));
      if (!existing && !r.value) d.put(rowFor("roll-call",id,null,[{ personId: person, role: "attendee" }]));
      else if (!existing || decisions[r.key]?.keep === "label") {
        const people = existing?.people.filter(p => p.role !== "attendee") ?? [];
        editRow(d, "roll-call", id, r.value, [...people,{ personId: person, role: "attendee" }]);
      }
      d.remove(r.key);
    }
    // Identity choices do not invalidate a backup of the entire original source.
    if (backedUp) d.settings.exportedRevision = d.settings.localRevision;
  }, true);
}
function eligible(v: View, row: Row) {
  return row.queue[0]?.operation && !row.conflict && !v.settings.legacyHolds?.includes(row.kind) && !localProblem(row);
}
export function hasPendingWrites(v: View) {
  return [...v.rows.values()].some(row => eligible(v, row));
}
export function selectBatch(d: Draft, protocol: Protocol): Operation[] {
  const ops: Operation[] = []; let size = 0;
  for (const row of d.rows.values()) {
    if (!eligible(d, row)) continue;
    const intent = row.queue[0];
    if (!intent.unsubmitted && (intent.protocol ?? 1) !== protocol) continue;
    if (protocol === 2 && intent.unsubmitted && !supported({ kind: row.kind, recordId: row.id, schemaVersion: 1,
      value: intent.value, people: intent.people, deleted: intent.value === null, serverVersion: "1" })) {
      row.conflict = "This saved edit needs review before it can be shared.";
      d.put(row);
      continue;
    }
    const op = prepareMutation(row, intent, protocol);
    if (!op) {
      acknowledge(d, row, intent.base!);
      d.put(row);
      continue;
    }
    const length = bytes(op) + 1;
    if (ops.length === 32 || size + length > 900_000) break;
    if (intent.unsubmitted || !intent.protocol) {
      intent.operation = op; intent.protocol = protocol;
      delete intent.unsubmitted;
      d.put(row);
    }
    ops.push(op); size += length;
  }
  return ops;
}
function install(d: Draft, row: Row, snap: CalendarSnapshot) {
  if (row.value && !same(row.value, snap.value)) d.archive("Before applying shared change", row);
  if (snap.kind === "label") {
    const person = snap.people.find(p => p.role === "label-person")?.personId;
    const mappings = new Map(d.settings.mappings);
    if (person && mappings.has(row.id) && mappings.get(row.id) !== person) {
      row.conflict = "This label has a different directory identity."; return;
    }
    const unmappedHistory = !mappings.has(row.id) && [...d.rows.values()].some(r => r.kind === "legacy-attendance" && r.id.slice(11) === row.id);
    if (person && !unmappedHistory) { mappings.set(row.id, person); d.settings.mappings = [...mappings]; }
  }
  row.value = snap.value; row.people = snap.people; row.revision++;
}
function applySnapshot(d: Draft, snap: Snapshot) {
  const key = keyOf(snap.kind, snap.recordId);
  const row = d.rows.get(key) ?? rowFor(snap.kind, snap.recordId, null);
  const previous = row.server;
  const head = row.queue[0];
  if (head?.operation) {
    if (!head.base && previous?.serverVersion === head.operation.baseServerVersion) head.base = previous;
    observeAttempt(head, snap);
  }
  if (previous && BigInt(previous.serverVersion) >= BigInt(snap.serverVersion) &&
      (previous.serverVersion !== snap.serverVersion || same(previous, snap))) {
    if (head) d.put(row);
    return;
  }
  row.server = snap;
  if (!supported(snap)) row.conflict = unsupportedRecord;
  else if (row.deferred && !equalsRemote(row,snap)) row.conflict = "Compare the shared entry with the held local edit.";
  else if (!row.conflict && !row.queue.length) {
    if ((row.value && localProblem(row)) || (row.value && !previous && !equalsRemote(row, snap))) row.conflict = "Compare this local entry with the shared entry.";
    else install(d, row, snap);
  }
  d.put(row);
}
function acknowledge(d: Draft, row: Row, snap: Snapshot) {
  const accepted = row.queue.shift()!;
  const base = accepted.base ?? row.server;
  if (row.kind === "dinner-plan" && base?.serverVersion === accepted.operation?.baseServerVersion) {
    rememberRemovedIngredients(d, row.id, base?.value, accepted.value);
  }
  if (!row.server || BigInt(row.server.serverVersion) < BigInt(snap.serverVersion)) row.server = snap;
  const next = row.queue[0];
  if (next) {
    setBase(row, next, snap);
    if (snap.deleted && next.value) row.conflict = "Confirm restoration of this deleted record.";
    if (row.server.serverVersion !== snap.serverVersion) row.conflict = "Compare your next edit with the newer shared entry.";
  } else if (row.server.serverVersion !== snap.serverVersion && !row.conflict && !row.deferred) {
    if (supported(row.server)) install(d, row, row.server);
    else row.conflict = unsupportedRecord;
  }
}

function rebaseEvent(d: Draft, row: Row) {
  const base = row.queue[0]?.base, shared = row.server;
  if (row.kind !== "event" || row.deferred || !object(base?.value) || !row.value || !shared || !supported(shared) || !shared.value) return false;
  const merged = rebasedValue(base.value, row.value, shared.value, false);
  const unchangedLinks = linksEqual(row.people, base.people);
  if (!merged || (!unchangedLinks && !linksEqual(shared.people, base.people) && !linksEqual(shared.people, row.people))) return false;
  const people = unchangedLinks ? shared.people : row.people;
  if (!supported({ ...shared, value: merged, people })) return false;
  d.archive("Before merging independent event edits", row);
  row.queue = []; delete row.conflict;
  row.value = merged; row.people = people; row.revision++;
  if (!equalsRemote(row, shared)) enqueue(row);
  return true;
}

function recoverLegacyAttempts(d: Draft) {
  const { owner, device } = d.settings;
  for (const row of d.rows.values()) {
    const intent = row.queue[0];
    if (!intent?.operation || intent.unsubmitted || intent.protocol === 2 || row.conflict) continue;
    const outcome = legacyOutcome(intent, row.server, owner!, device);
    if (outcome) d.archive("Legacy sync outcome", { kind: row.kind, recordId: row.id, attempt: intent, outcome });
    if (outcome?.status === "observed") acknowledge(d, row, outcome.snapshot);
    else if (outcome?.status === "no-shared-write" && intent.operation.baseServerVersion === (row.server?.serverVersion ?? null)) {
      const retry: Intent = { id: crypto.randomUUID(), value: intent.value, people: intent.people, ballotBase: intent.ballotBase };
      setBase(row, retry, row.server, intent.operation.type === "put" && intent.operation.resurrect);
      row.queue[0] = retry;
    } else if (outcome?.status !== "no-shared-write" || !rebaseEvent(d, row)) {
      row.conflict = "Review this local edit against the current shared entry before retrying it.";
    }
    d.put(row);
  }
}

export function applyPage(d: Draft, page: Page, sent: Operation[], commonPending: boolean, write: Protocol | null, reconcileLegacy: boolean) {
  if (page.results.length !== sent.length) throw Error("Incomplete acknowledgement. Your changes will retry.");
  page.results.forEach((r, index) => {
    const op = sent[index], row = d.rows.get(keyOf(op.kind, op.recordId));
    if (!row || r.operationId !== op.operationId || !same(row.queue[0]?.operation, op)) throw Error("Acknowledgement mismatch. The original operations are retained.");
    const attempt = row.queue[0];
    d.archive("Sync operation outcome", { kind: row.kind, recordId: row.id, attempt, outcome: r });
    if (r.status === "accepted") {
      acknowledge(d, row, { kind: row.kind, recordId: row.id, schemaVersion: 1, value: attempt.value,
        people: op.type === "delete" ? [] : attempt.people, deleted: op.type === "delete", serverVersion: r.serverVersion });
    } else {
      row.conflict = r.status === "conflict" ? "Both devices changed this entry." : "Service returned " + r.code + ".";
      if (r.status === "conflict") {
        if (!row.server || !r.current || BigInt(r.current.serverVersion) >= BigInt(row.server.serverVersion)) row.server = r.current ?? undefined;
        if (write === 2) rebaseEvent(d, row);
      }
    }
    d.put(row);
  });
  for (const snap of page.changes) applySnapshot(d, snap);
  const s = d.settings;
  s.cursor = page.cursor; s.partialPage = page.hasMore; s.error = undefined; s.failures = 0; s.retryAt = 0;
  const complete = !commonPending && !page.hasMore && !sent.length;
  if (reconcileLegacy) recoverLegacyAttempts(d);
  const cleanup = complete && reconcileRemovedIngredients(d);
  if (complete) s.lastPoll = Date.now();
  s.caughtUp = complete && write !== null && !s.issues.length && !s.legacyHolds?.length && ![...d.rows.values()].some(r => r.queue.length || r.conflict || localProblem(r));
  if (s.caughtUp) s.lastConfirmed = Date.now();
  return cleanup;
}
export function startRecovery(d: Draft) {
  d.archive("Before server recovery", { settings: d.settings, records: [...d.rows.values()] });
  // A restored server can have a different history from the acknowledged meals.
  delete d.settings.groceryCleanup;
  d.settings.phase = "recovery"; d.settings.stageCursor = null; d.settings.stageComplete = false; d.settings.caughtUp = false;
  d.tx.objectStore("staged").clear();
}
export function stagePage(d: Draft, page: Page) {
  const store = d.tx.objectStore("staged");
  for (const snap of page.changes) store.put(snap, keyOf(snap.kind, snap.recordId));
  d.settings.stageCursor = page.cursor; d.settings.stageComplete = !page.hasMore; d.settings.error = undefined;
  d.settings.failures = 0; d.settings.retryAt = 0;
}
export function classify(row: Row | undefined, snap: Snapshot | undefined, recovery: boolean) {
  if (snap && !supported(snap)) return "unsupported";
  if (!row) return "shared";
  if (!snap && localProblem(row) && !row.server && !row.queue.length) return "held";
  if (row.hold || row.conflict || (recovery && row.queue.length)) return "compare";
  if (!snap) return recovery && (row.value || row.server) ? "compare" : "local";
  return equalsRemote(row, snap) ? "matching" : "compare";
}
export function reconcile(expectedGeneration: number) {
  return access("readwrite", async d => {
    const s = d.settings;
    if (s.generation !== expectedGeneration || !s.stageComplete || !["initial","recovery"].includes(s.phase)) throw Error("The comparison changed. Review the updated entries.");
    const staged = d.tx.objectStore("staged");
    const remote = new Map((await request<Snapshot[]>(staged.getAll())).map(r => [keyOf(r.kind, r.recordId), r]));
    d.archive("Before reconciliation", { settings: s, records: [...d.rows.values()], remote: [...remote.values()] });
    for (const key of new Set([...d.rows.keys(), ...remote.keys()])) {
      const snap = remote.get(key);
      const old = d.rows.get(key);
      const row = old ?? rowFor(snap!.kind, snap!.recordId, null);
      const decision = classify(old, snap, s.phase === "recovery");
      row.server = snap;
      if (decision === "unsupported") row.conflict = unsupportedRecord;
      else if (decision === "compare") row.conflict = "Compare the saved copies before sharing.";
      else if (snap && supported(snap)) { install(d, row, snap); delete row.deferred; }
      else if (!localProblem(row) && !row.queue.length) {
        if (row.value) enqueue(row, false, row.deferred);
        delete row.deferred;
      }
      d.put(row);
    }
    s.phase = "ready"; s.cursor = s.stageCursor; s.stageComplete = false; s.partialPage = false; s.caughtUp = false; staged.clear();
  }, true);
}
/** A generic whole-record choice must never replace a closed poll or overwrite independent votes. */
export function selectionReview(row: Row) {
  if (row.kind !== "dinner-selection" || !row.server) return;
  const local = row.value, shared = row.server.value;
  if (!isSelection(shared) || !isSelection(local)) return { warning: "Keep the shared selection. Your previous copy remains in recovery history." };
  if (shared.status !== "open") return { warning: "The shared selection is " + shared.status + ". Late edits cannot change these results." };
  if (local.status !== "open") return { warning: "The selection changed before confirmation. Load the latest results and confirm your decision again." };
  if (local.method !== shared.method || local.date !== shared.date || local.createdAt !== shared.createdAt ||
      !same(local.participants, shared.participants) || !same(local.candidates, shared.candidates)) {
    return { warning: "These selections have different frozen details. Keep the shared copy and create a separate selection." };
  }
  if (shared.method !== "poll") return;
  const base = row.queue[0]?.ballotBase ?? row.deferred?.ballotBase;
  if (!base) return { warning: "The original poll revision is unavailable. Check the shared results before resubmitting your ballot." };
  return { merge: compareBallots(base, local.ballots, shared.ballots) };
}

export function rebaseLocalChoice(row: Row, base: Snapshot | undefined) {
  const shared = row.server;
  if (!row.value || !object(shared?.value)) return;
  const dinner = row.kind === "dinner-plan";
  const value = object(base?.value) ? rebasedValue(base.value, row.value, shared.value, true)! : undefined;
  if (!value && !dinner) return;

  let people = base && linksEqual(row.people, base.people) ? shared.people : row.people;
  if (dinner) {
    // The selected meal and its participant links form one dinner choice.
    if (value) for (const field of ["name", "cook", "notes", "ingredients", "outing"]) {
      if (Object.hasOwn(row.value, field)) value[field] = row.value[field];
      else delete value[field];
    }
    const hasLink = (links: Link[], link: Link) => links.some(p => p.personId === link.personId && p.role === link.role);
    const original = base?.people ?? [];
    const removed = original.filter(link => !hasLink(row.people, link));
    people = [
      ...shared.people.filter(link => link.role !== "participant" && !hasLink(removed, link)),
      ...row.people.filter(link => link.role === "participant" || (!hasLink(original, link) && !hasLink(shared.people, link))),
    ];
    if (people.length > 64) throw Error("Too many people are linked to this dinner.");
  }
  const next = value ?? row.value;
  if (!supported({ ...shared, value: next, people })) throw Error("The combined fields need another review. Your copies are retained.");
  row.value = next; row.people = people; row.revision++;
}

export function resolveConflict(key: string, expected: Row, choice: "local" | "shared") {
  return access("readwrite", d => {
    const row = d.rows.get(key);
    if (d.settings.phase !== "ready" || !row?.conflict || !same(row, expected)) throw Error("This comparison changed. Review the latest entries.");
    if (row.server && !supported(row.server)) throw Error("Keep the recovery export until this record format is supported.");
    if (row.hold || (choice === "local" && localProblem(row))) throw Error("Resolve the local data issue before sharing.");
    if (choice === "local" && !hasLocalChoice(row)) throw Error("No local change was saved. Review the shared copy.");
    const review = selectionReview(row);
    if (review?.warning && choice === "local") throw Error(review.warning);
    d.archive("Before conflict decision", row);
    const base = row.queue[0]?.base;
    row.queue = []; delete row.conflict; delete row.deferred;
    if (review?.merge && row.server && isSelection(row.server.value)) {
      const latest = row.server.value;
      const ballots = choice === "local" ? review.merge.keepLocal : review.merge.keepShared;
      install(d, row, row.server);
      if (!same(ballots, latest.ballots)) {
        const next = { ...latest, ballots, updatedAt: new Date().toISOString() };
        if (bytes(next) > 65536) throw Error("The combined ballots exceed the service limit. Export a backup for review.");
        editRow(d, row.kind, row.id, next, row.people);
      }
    } else if (choice === "local") {
      rebaseLocalChoice(row, base);
      if (!row.server || !equalsRemote(row, row.server)) enqueue(row, !!row.server?.deleted);
    }
    else if (row.server) {
      // Reassign the label only. Existing attendance remains keyed to the original diner.
      const person = row.server.people.find(p => p.role === "label-person");
      const mappings = new Map(d.settings.mappings), prior = mappings.get(row.id);
      if (row.kind === "label" && person && prior && prior !== person.personId) {
        d.archive("Accepted shared label identity", { labelId: row.id, originalPerson: prior, sharedPerson: person.personId });
        mappings.set(row.id,person.personId); d.settings.mappings = [...mappings];
      }
      install(d, row, row.server);
    } else { row.value = null; row.revision++; }
    d.put(row); d.settings.caughtUp = false; d.settings.localRevision++;
  }, true);
}
