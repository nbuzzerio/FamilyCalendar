import { isEvent, type CalendarEvent, type EventInput } from "../events";
import { isLabel, type CalendarLabel, type LabelInput } from "../labels";
import { groceryItems, isDinner, type Dinner, type DinnerPlans, type GroceryChecks } from "../dinners";
import { weekDays } from "../calendar";
import { dateKey, localDate } from "../events";
import { type Availability, type RollCall } from "../rollCall";
import { access, view, type Draft } from "./database";
import { bytes, enqueue, groceryWeek, removedIngredientKeys, keyOf, localProblem, participantLinks, rowFor, same, wireId, type Link, type Row, type Value } from "./model";
import { isSelection } from "../selections";

let editing: Draft | undefined;
function active() { return editing ?? view; }
/** Run domain commands synchronously inside the same IndexedDB transaction as their outbox writes. */
export function editCalendar<T>(edit: (draft: Draft) => T) {
  return access("readwrite", draft => {
    editing = draft;
    try { return edit(draft); } finally { editing = undefined; }
  }, true);
}
export function commit<T>(edit: () => T, saved: (result: T) => void, failed: (error: Error) => void) {
  void editCalendar(edit).then(saved, failed);
}
export function editRow(d: Draft, kind: string, id: string, value: Value | null, people?: Link[]) {
  const row = d.rows.get(keyOf(kind, id)) ?? rowFor(kind, id, null);
  if (same(row.value, value) && (!people || same(people, row.people))) return;
  if (row.value && value === null) d.archive("Before local removal", row);
  const ballotBase = kind === "dinner-selection" && isSelection(row.value) && row.value.method === "poll" ? row.value.ballots : undefined;
  row.value = value; row.revision++;
  if (people) row.people = people;
  d.settings.localRevision++; d.settings.caughtUp = false;
  if (row.deferred) d.archive("Earlier held local edit", row.deferred);
  if (d.settings.phase !== "ready" || localProblem(row)) {
    const base = row.deferred?.ballotBase ?? ballotBase;
    row.deferred = { id: crypto.randomUUID(), value: structuredClone(value), people: structuredClone(row.people),
      ...(base ? { ballotBase: base } : {}) };
  } else {
    delete row.deferred;
    enqueue(row);
    const intent = row.queue.at(-1);
    if (ballotBase && intent) intent.ballotBase = ballotBase;
  }
  d.put(row);
}
function write(kind: string, id: string, value: Value | null, people?: Link[]) {
  if (!editing) throw Error("Calendar save requires a storage transaction.");
  editRow(editing, kind, id, value, people);
}
/** Replace an incompatible, never-shared identifier only after an explicit review. */
export function correctId(expected: Row, id: string) {
  return access("readwrite", d => {
    const row = d.rows.get(expected.key);
    if (!row?.value || !same(row,expected) || !["event","label"].includes(row.kind) || wireId(row.id) || row.server || row.queue.length || row.hold || row.conflict) throw Error("This entry needs a fresh review.");
    if (!wireId(id) || d.rows.has(keyOf(row.kind,id))) throw Error("Enter an unused ID beginning with a letter or digit. Use up to 160 letters, digits, periods, underscores, colons or hyphens.");
    d.archive("Before correcting historical ID", row);
    if (row.kind === "label") {
      const mappings = new Map(d.settings.mappings);
      if (mappings.has(id)) throw Error("That ID already belongs to a historical Person label.");
      const person = mappings.get(row.id);
      if (person) { mappings.delete(row.id); mappings.set(id,person); d.settings.mappings = [...mappings]; }
      for (const item of [...d.rows.values()]) {
        if (item.kind === "event" && item.value?.labelId === id) throw Error("That ID already has historical event references.");
        if (item.kind === "event" && item.value?.labelId === row.id) editRow(d,"event",item.id,{ ...item.value,labelId:id });
        if (item.kind === "legacy-attendance" && item.id.slice(11) === id) throw Error("That ID has existing attendance history.");
        if (item.kind === "legacy-attendance" && item.id.slice(11) === row.id) {
          const next = item.id.slice(0,11) + id;
          d.remove(item.key); d.put({ ...item, key:keyOf(item.kind,next), id:next });
        }
      }
    }
    d.remove(row.key); editRow(d,row.kind,id,{ ...row.value,id },row.people);
  }, true);
}
function fromKind<T>(kind: string): [string, T][] {
  return [...active().rows.values()].filter(r => r.kind === kind && r.value).map(r => [r.id, r.value as T]);
}
function assertOriginal(kind: string, id: string, original: unknown) {
  if (original !== undefined && !same(active().rows.get(keyOf(kind, id))?.value ?? null, original)) throw Error("This entry changed while you were editing. Your draft is open. Reopen the entry to review the latest version.");
}
function preserveExtras(prior: Value | null | undefined, known: string[], input: object): Value {
  return { ...Object.fromEntries(Object.entries(prior ?? {}).filter(([k]) => !known.includes(k))), ...input };
}
function saveEvent(id: string, input: EventInput, original?: CalendarEvent) {
  assertOriginal("event", id, original);
  const value = preserveExtras(active().rows.get(keyOf("event", id))?.value,
    ["title","date","notes","recurrence","time","labelId"], { ...input, title: input.title.trim(), id });
  if (!value.notes) delete value.notes;
  if (!isEvent(value)) throw Error("Enter a valid title, date, time and repeat rule.");
  write("event", id, value);
}
export const eventStore = {
  list: () => fromKind<CalendarEvent>("event").map(([,v]) => v).sort((a,b) => a.date.localeCompare(b.date) || (a.time ?? "").localeCompare(b.time ?? "") || a.title.localeCompare(b.title)),
  create: (input: EventInput) => saveEvent(crypto.randomUUID(), input),
  update: saveEvent,
  delete(id: string, original?: CalendarEvent) { assertOriginal("event", id, original); write("event", id, null); },
};
function saveLabel(id: string, input: LabelInput, original?: CalendarLabel) {
  assertOriginal("label", id, original);
  const row = active().rows.get(keyOf("label", id));
  const value = { ...row?.value, ...input, id, name: input.name.trim() };
  if (!isLabel(value)) throw Error("Enter a name, label type and valid color.");
  const links = row?.people.filter(p => p.role !== "label-person") ?? [];
  const personId = new Map(active().settings.mappings).get(id);
  if (input.kind === "Person" && personId) links.push({ personId, role: "label-person" });
  write("label", id, value, links);
}
export const labelStore = {
  list: () => fromKind<CalendarLabel>("label").map(([,v]) => v).sort((a,b) => a.name.localeCompare(b.name)),
  create: (input: LabelInput) => saveLabel(crypto.randomUUID(), input),
  update: saveLabel,
  delete(id: string, original?: CalendarLabel) { assertOriginal("label", id, original); write("label", id, null); },
};
export const dinnerStore = {
  list: (): DinnerPlans => Object.fromEntries(fromKind<Dinner>("dinner-plan")),
  save(date: string, dinner: Dinner | null, original?: Dinner | null) {
    assertOriginal("dinner-plan", date, original);
    if (dinner && !isDinner(dinner)) throw Error("Enter a dinner name and valid ingredients.");
    const rowBefore = active().rows.get(keyOf("dinner-plan", date));
    const prior = rowBefore?.value;
    if (dinner && isDinner(prior) && !same(dinner.ingredients,prior.ingredients)) {
      const unmatched = [...prior.ingredients];
      dinner = { ...dinner, ingredients: dinner.ingredients.map(item => {
        const matches = unmatched.filter(old => old.name === item.name);
        const old = matches.find(old => old.amount === item.amount) ?? (matches.length === 1 ? matches[0] : undefined);
        if (old) unmatched.splice(unmatched.indexOf(old),1);
        return preserveExtras(old as unknown as Value, ["name","amount"], item) as unknown as typeof item;
      }) };
      if (unmatched.some(item => Object.keys(item).some(k => k !== "name" && k !== "amount"))) {
        editing!.archive("Original ingredient metadata before dinner edit", { date, dinner:prior });
      }
    }
    const value = dinner && preserveExtras(prior, ["name","cook","notes","ingredients","outing"], dinner);
    let links = rowBefore?.people;
    if (dinner?.outing || prior?.outing) {
      if (value && bytes(value) > 65536) throw Error("This dinner exceeds the sync size limit. Shorten the notes.");
      links = [...(links ?? []).filter(p => p.role !== "participant"), ...participantLinks(dinner?.outing?.participants ?? [])];
      if (links.length > 64) throw Error("Too many people are linked to this dinner.");
    }
    write("dinner-plan", date, value, links);
    // A local-only calendar has no server acknowledgement to wait for.
    // Connected calendars project visible groceries immediately but leave
    // the persisted checks intact until the meal actually wins its revision.
    if (active().settings.phase === "local" && !active().settings.space && isDinner(prior)) {
      rememberRemovedIngredients(editing!, date, prior, dinner);
      reconcileRemovedIngredients(editing!);
    }
  },
};
export function rememberRemovedIngredients(d: Draft, date: string, prior: unknown, next: unknown) {
  const removed = removedIngredientKeys(prior, next);
  if (!removed.length) return;
  const week = groceryWeek(date);
  const pending = d.settings.groceryCleanup ??= {};
  pending[week] = [...new Set([...(pending[week] ?? []), ...removed])];
}

// Run inside the same durable transaction as the final download. Only remove
// the affected keys, using the latest checks and every settled meal that week.
export function reconcileRemovedIngredients(d: Draft) {
  const pending = d.settings.groceryCleanup;
  if (!pending || d.settings.partialPage || d.settings.legacyHolds?.some(k => k === "dinner-plan" || k === "grocery-checks")) return false;
  let changed = false;
  for (const [week, candidates] of Object.entries(pending)) {
    const dates = weekDays(localDate(week)).map(dateKey);
    const checks = d.rows.get(keyOf("grocery-checks", week));
    const meals = dates.map(day => d.rows.get(keyOf("dinner-plan", day)));
    if ([checks, ...meals].some(r => r && (r.conflict || r.hold || (d.settings.phase === "ready" &&
        (r.queue.length || r.deferred || localProblem(r)))))) continue;
    delete pending[week];
    if (!checks?.value || !Array.isArray(checks.value.checked)) continue;
    const plans: DinnerPlans = {};
    for (const meal of meals) if (meal && isDinner(meal.value)) plans[meal.id] = meal.value;
    const removed = new Set(candidates);
    for (const item of groceryItems(plans, dates)) removed.delete(item.key);
    const checked = checks.value.checked.filter(k => !removed.has(k));
    if (checked.length !== checks.value.checked.length) {
      editRow(d, "grocery-checks", week, { ...checks.value, checked });
      changed = true;
    }
  }
  if (!Object.keys(pending).length) delete d.settings.groceryCleanup;
  return changed;
}

function checks(): GroceryChecks {
  return Object.fromEntries(fromKind<{checked:string[]}>("grocery-checks").map(([week, value]) => [week, value.checked]));
}
export const groceryStore = {
  // Project only rows derived from the displayed dinners. Loading a partial week never changes stored checks.
  reconcile: (_plans: DinnerPlans) => checks(),
  setChecked(_plans: DinnerPlans, week: string, key: string, checked: boolean) {
    const row = active().rows.get(keyOf("grocery-checks", week));
    const keys = new Set(checks()[week] ?? []);
    if (checked) keys.add(key); else keys.delete(key);
    write("grocery-checks", week, { ...row?.value, checked: [...keys] });
    return checks();
  },
};
function rollCall(): RollCall {
  const saved: RollCall = Object.create(null);
  for (const row of active().rows.values()) {
    if (!row.value || !["legacy-attendance","roll-call"].includes(row.kind)) continue;
    const date = row.id.slice(0,10), person = row.id.slice(11);
    const labels = row.kind === "legacy-attendance" ? [person] : active().settings.mappings.filter(([,p]) => p === person).map(([id]) => id);
    for (const label of labels) (saved[date] ??= Object.create(null))[label] = row.value.availability as Availability;
  }
  return saved;
}
export const rollCallStore = {
  list: rollCall,
  save(date: string, label: string, state: Availability | null) {
    const person = new Map(active().settings.mappings).get(label);
    const id = date + ":" + (person ?? label), kind = person ? "roll-call" : "legacy-attendance";
    const row = active().rows.get(keyOf(kind, id));
    write(kind, id, state && { ...row?.value, availability: state }, person ? [...(row?.people.filter(p => p.role !== "attendee") ?? []), { personId: person, role: "attendee" }] : []);
    return rollCall();
  },
};
