import { object, same, uuid, version, type Operation, type Person, type Snapshot, type Space } from "./model";
import type { Page, Result } from "./replication";
import { parseCapabilities, type Protocol } from "./policy";

type Session = { principalId: string; csrfToken: string; expiresAt: number };
export let session: Session | null = null;
export let auth: "unknown" | "signed-in" | "signed-out" = "unknown";
let limitedUntil = 0;
export class ApiError extends Error {
  constructor(public code: string, public status: number, public retry: number) {
    super(code === "INVALID_CREDENTIALS" ? "Incorrect household password." : status === 401 ? "Sign in with the household password." : "Sync service returned " + code + ".");
  }
}
function invalid(): never { throw Error("Unexpected sync service response. Your saved changes are retained."); }
async function call(path: string, body?: unknown): Promise<unknown> {
  if (limitedUntil > Date.now()) throw new ApiError("RATE_LIMITED", 429, limitedUntil - Date.now());
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch("/api/v1/" + path, {
      method: body === undefined ? "GET" : "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: controller.signal, headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(session && body !== undefined ? { "X-CSRF-Token": session.csrfToken } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const code = data?.error?.code ?? "HTTP_" + response.status;
      if (response.status === 401 || code === "CSRF_REQUIRED") { session = null; auth = response.status === 401 ? "signed-out" : "unknown"; }
      const retry = response.headers.get("Retry-After");
      const delay = retry ? Math.max(0, Number(retry) * 1000 || Date.parse(retry) - Date.now()) : 0;
      if (response.status === 429) limitedUntil = Date.now() + (delay || 60000);
      throw new ApiError(code, response.status, delay);
    }
    return response.status === 204 ? null : await response.json();
  } finally { clearTimeout(timer); }
}
export async function authenticate(password?: string) {
  const data = password === undefined ? await call("auth/session") : await call("auth/household-login", { password });
  if (!object(data) || !uuid(data.principalId) || typeof data.csrfToken !== "string" || !data.csrfToken || !Number.isSafeInteger(data.expiresAt)) invalid();
  session = data as Session; auth = "signed-in"; return session;
}
export async function logout() { await call("auth/logout", {}); session = null; auth = "signed-out"; }
export async function capabilities() {
  if (!session) throw new ApiError("SESSION_REQUIRED", 401, 0);
  try { return parseCapabilities(await call("apps/family-calendar/sync-capabilities")); }
  catch (e) {
    if (e instanceof ApiError && e.status === 404) throw Error("Sync policy is unavailable. Calendar changes are saved on this device.");
    throw e;
  }
}
function snapshot(v: unknown): Snapshot {
  if (!object(v) || typeof v.kind !== "string" || typeof v.recordId !== "string" || !version(v.serverVersion) ||
    typeof v.schemaVersion !== "number" || !Number.isInteger(v.schemaVersion) || v.schemaVersion < 1 ||
    typeof v.deleted !== "boolean" || !Object.hasOwn(v, "value") || v.deleted !== (v.value === null) ||
    (v.deviceId !== undefined && !uuid(v.deviceId)) || (v.updatedBy !== undefined && !uuid(v.updatedBy)) ||
    !Array.isArray(v.people) || !v.people.every(p => object(p) && uuid(p.personId) && typeof p.role === "string")) invalid();
  return v as Snapshot;
}
function result(v: unknown): Result {
  if (!object(v) || !uuid(v.operationId)) invalid();
  if (v.status === "accepted" && version(v.serverVersion)) return v as Result;
  if (v.status === "rejected" && typeof v.code === "string") return v as Result;
  if (v.status === "conflict" && v.code === "VERSION_CONFLICT") {
    const current = v.current === null ? null : snapshot(v.current);
    if (v.serverVersion !== undefined && v.serverVersion !== (current?.serverVersion ?? null)) invalid();
    return v as Result;
  }
  return invalid();
}
function page(v: unknown, prior: string | null, protocol: Protocol, limit: number) {
  if (!object(v) || v.protocolVersion !== protocol || typeof v.cursor !== "string" || !v.cursor || typeof v.hasMore !== "boolean" ||
    !Array.isArray(v.changes) || v.changes.length > limit || (v.hasMore && v.cursor === prior)) invalid();
  return { changes: v.changes as unknown[], cursor: v.cursor, hasMore: v.hasMore };
}
export async function exchange(protocol: Protocol, deviceId: string, spaceId: string, cursor: string | null, changes: Operation[]): Promise<Page> {
  const limit = 25;
  const v = await call("apps/family-calendar/exchange", { protocolVersion: protocol, appId: "family-calendar", deviceId, spaceId, cursor, limit, changes,
    ...(protocol === 2 ? { reader: 2, writer: 2 } : {}) });
  const p = page(v, cursor, protocol, limit);
  if (p.hasMore && !p.changes.length) invalid();
  if (!object(v) || !Array.isArray(v.results)) invalid();
  const results = v.results.map(result);
  if (results.length !== changes.length || results.some((r,i) => r.operationId !== changes[i].operationId ||
    (r.status === "accepted" && BigInt(r.serverVersion) !== BigInt(changes[i].baseServerVersion ?? 0) + 1n) ||
    (r.status === "conflict" && r.current && (r.current.kind !== changes[i].kind || r.current.recordId !== changes[i].recordId)))) invalid();
  if (protocol === 2 && (!same(v.acceptedOperationIds, results.filter(r => r.status === "accepted").map(r => r.operationId)) ||
      !same(v.rejected, results.filter(r => r.status === "rejected")) || !same(v.conflicts, results.filter(r => r.status === "conflict")))) invalid();
  return { ...p, changes: p.changes.map(snapshot), results };
}
function entity(kind: "people" | "spaces", v: unknown): Person | Space {
  if (!object(v) || !uuid(v.id) || typeof v.archived !== "boolean") invalid();
  if (kind === "people" ? typeof v.displayName !== "string" : typeof v.name !== "string" || !["personal","shared"].includes(String(v.kind))) invalid();
  return v as Person | Space;
}
export async function directory(kind: "people" | "spaces") {
  const rows: (Person | Space)[] = [];
  let after = "";
  do {
    const v = await call(kind + "?limit=100" + (after ? "&after=" + encodeURIComponent(after) : ""));
    if (!object(v) || !Array.isArray(v.items) || typeof v.hasMore !== "boolean" || (v.hasMore && (!uuid(v.after) || v.after <= after))) invalid();
    rows.push(...v.items.map(x => entity(kind, x)));
    after = v.hasMore ? v.after as string : "";
  } while (after);
  return rows;
}
export async function common(cursor: string | null) {
  const p = page(await call("common/changes", { protocolVersion: 1, cursor, limit: 50 }), cursor, 1, 50);
  const people: Person[] = [], spaces: Space[] = [];
  for (const c of p.changes) {
    if (!object(c)) invalid();
    if (c.entityType === "person") people.push(entity("people", c.value) as Person);
    else if (c.entityType === "space") spaces.push(entity("spaces", c.value) as Space);
    else if (c.entityType !== "membership") invalid();
  }
  return { cursor: p.cursor, hasMore: p.hasMore, people, spaces };
}
export async function create(type: "spaces" | "people", id: string, name: string) {
  try { return entity(type, await call(type, type === "spaces" ? { id, name, kind: "shared" } : { id, displayName: name })); }
  catch (e) {
    if (!(e instanceof ApiError) || e.code !== "ID_EXISTS") throw e;
    const existing = entity(type, await call(type + "/" + id));
    if ("kind" in existing ? existing.kind !== "shared" || existing.name !== name : existing.displayName !== name) throw Error("The saved creation request no longer matches the directory.");
    return existing;
  }
}
