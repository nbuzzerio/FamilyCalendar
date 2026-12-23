import { object, operation, same, type Edit, type Intent, type Link, type Operation, type Row, type Snapshot, type Value } from "./model";
import type { Protocol } from "./policy";

export function linksEqual(a: Link[], b: Link[]) {
  const sorted = (links: Link[]) => links.map(p => p.personId + ":" + p.role).sort();
  return same(sorted(a), sorted(b));
}

// JSON arrays are application values. Editing a list uses its reviewed order
// and does not depend on indices in a different revision.
export function editsBetween(prior: Value, next: Value, parent: string[] = []): Edit[] {
  const edits: Edit[] = [];
  for (const key of new Set([...Object.keys(prior), ...Object.keys(next)])) {
    const path = [...parent, key];
    if (!Object.hasOwn(next, key)) edits.push({ op: "remove", path });
    else if (!Object.hasOwn(prior, key)) edits.push({ op: "set", path, value: next[key] });
    else if (!same(prior[key], next[key])) {
      const a = prior[key], b = next[key];
      if (object(a) && object(b)) edits.push(...editsBetween(a, b, path));
      else edits.push({ op: "set", path, value: b });
    }
  }
  return edits;
}

export function prepareMutation(row: Row, intent: Intent, protocol: Protocol): Operation | undefined {
  const prior = intent.operation!;
  if (protocol === 1 || !intent.unsubmitted) return prior;
  const { kind, recordId, operationId, baseServerVersion } = prior;
  if (prior.type === "delete") return { ...prior, schemaVersion: 1 };
  const base = intent.base;
  if (!base || !object(base.value) || baseServerVersion !== base.serverVersion || !linksEqual(intent.people, base.people)) {
    // An association edit needs the whole set of roles. Its put still targets
    // the reviewed record revision and carries all other payload fields.
    return { ...prior, ...(prior.type === "put" ? { resurrect: prior.resurrect === true } : {}) };
  }
  const edits = editsBetween(base.value, intent.value!);
  return edits.length ? { kind, recordId, operationId, baseServerVersion, type: "patch", schemaVersion: 1, edits } : undefined;
}

export function rebasedValue(base: Value, local: Value, remote: Value, preferLocal: boolean): Value | undefined {
  const shared = editsBetween(base, remote);
  const merged = structuredClone(remote);
  for (const edit of editsBetween(base, local)) {
    const overlaps = shared.filter(other => edit.path.slice(0, other.path.length).every((key, i) => key === other.path[i]));
    if (overlaps.some(other => same(other, edit))) continue;
    if (overlaps.length && !preferLocal) return;
    let target = merged, replacement = local;
    for (const key of edit.path.slice(0, -1)) {
      const child = Object.hasOwn(target, key) ? target[key] : undefined;
      const localChild = replacement[key];
      if (!object(child)) {
        Object.defineProperty(target, key, { value: structuredClone(localChild), enumerable: true, writable: true, configurable: true });
      }
      target = target[key] as Value;
      replacement = localChild as Value;
    }
    const key = edit.path.at(-1)!;
    if (edit.op === "remove") delete target[key];
    else Object.defineProperty(target, key, { value: structuredClone(edit.value), enumerable: true, writable: true, configurable: true });
  }
  return merged;
}

export function observeAttempt(intent: Intent, snap: Snapshot) {
  if (!intent.operation || intent.unsubmitted || BigInt(snap.serverVersion) !== BigInt(intent.operation.baseServerVersion ?? 0) + 1n) return;
  intent.observed = snap;
}

export function legacyOutcome(intent: Intent, latest: Snapshot | undefined, owner: string, device: string) {
  const op = intent.operation!;
  const seen = intent.observed;
  if (seen?.deviceId === device && seen.updatedBy === owner && seen.deleted === (op.type === "delete") &&
      (seen.deleted || (seen.schemaVersion === 1 && same(seen.value, intent.value) && linksEqual(seen.people, intent.people)))) {
    return { status: "observed" as const, snapshot: seen };
  }
  if ((latest?.serverVersion ?? null) === op.baseServerVersion || (seen?.deviceId && seen.deviceId !== device)) {
    return { status: "no-shared-write" as const, latest };
  }
}

export function setBase(row: Row, intent: Intent, base: Snapshot | undefined, resurrect = false) {
  intent.base = base;
  intent.operation = operation(row, intent, base?.serverVersion ?? null, resurrect);
  intent.unsubmitted = true;
}
