import { dateKey, localDate } from "../events";
import { weekDays } from "../calendar";
import type { Availability } from "../rollCall";
import { isDinner, type Dinner } from "../dinners";
import { exclusionReasons, placeName, placeOf, type Restaurant } from "../restaurants";
import { ballot, isSelection, shuffle, type Selection } from "../selections";
import { auth } from "./api";
import { access, view, type Draft, type View } from "./database";
import { bytes, keyOf, participantLinks, same } from "./model";
import { dinnerStore, editCalendar, editRow } from "./calendar-data";
import { directory } from "./restaurants";
import { household } from "./household";

const kind = "dinner-selection";
export function sessions(date?: string): Selection[] {
  return [...view.rows.values()].filter(r => r.kind === kind && (!date || r.value?.date === date))
    .map(r => r.value).filter(isSelection)
    .sort((a,b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}
export function attendance(date: string, id: string) {
  // A missing response (including a tombstone) is distinct from explicit Available.
  return view.rows.get(keyOf("roll-call", date + ":" + id))?.value?.availability as Availability | undefined;
}
export function memberName(id: string) { return displayName(id, view); }
function displayName(id: string, v: View) {
  return household(v, true).find(p => p.id === id)?.displayName ??
    (v.settings.people.find(p => p.id === id)?.displayName ?? "Former member") + " · " + id.slice(0,8);
}

// Outside the Calendar data prefix so no acting identity enters a backup or exchange.
const identityKey = () => "fc:acting-member:" + view.settings.device;
export function actingMember() {
  try { return localStorage.getItem(identityKey()) ?? ""; } catch { return ""; }
}
export function setActingMember(id: string) {
  if (id && !household().some(p => p.id === id)) throw Error("Choose an active household member.");
  if (id) localStorage.setItem(identityKey(), id);
  else localStorage.removeItem(identityKey());
}

export function selectionState(s: Selection, v: View = view) {
  const row = v.rows.get(keyOf(kind, s.id));
  const pending = !!(row?.queue.length || row?.deferred || !row?.server);
  const conflict = row?.conflict || row?.hold;
  const confirmed = !pending && !conflict && same(row?.server?.value, s) && v.settings.phase === "ready";
  const canClose = confirmed && s.method === "poll" && s.status === "open" && navigator.onLine && auth === "signed-in" &&
    !v.settings.paused && !v.settings.sharingHeld && !v.settings.partialPage && !v.settings.error;
  const canFinalize = !conflict && (s.method === "poll" ? confirmed && s.status === "closed" : s.status === "open");
  return { pending, conflict, canClose, canFinalize };
}

function checkRow(v: View, key: string) {
  const row = v.rows.get(key);
  if (row?.conflict || row?.hold) throw Error("Resolve the conflicting " + row.kind + " in Advanced sync settings first.");
  return row?.value;
}
function requireCurrent(d: Draft, s: Selection) {
  if (!same(checkRow(d, keyOf(kind, s.id)), s)) throw Error("This selection changed. Review the latest results and try again.");
  if (s.status === "cancelled") throw Error("This selection was cancelled.");
}
function requireEligible(d: Draft, participants: string[], expected: Restaurant, data: ReturnType<typeof directory>) {
  const restaurant = checkRow(d, keyOf("restaurant", expected.id));
  for (const id of participants) checkRow(d, keyOf("restaurant-preference", expected.id + ":" + id));
  const reasons = exclusionReasons(data.restaurants.find(r => r.id === expected.id), participants, data.preferences, id => displayName(id, d));
  if (reasons.length) throw Error(placeName(expected) + " is no longer eligible. " + reasons.join(". ") + ".");
  if (!same(restaurant, expected)) throw Error("The restaurant changed. Review the updated details first.");
}
function store(d: Draft, s: Selection) {
  if (!isSelection(s)) throw Error("Choose at least one participant and one eligible location. Check for duplicate entries.");
  if (bytes(s) > 65536) throw Error("This selection exceeds the sync size limit. Use a shorter shortlist.");
  editRow(d, kind, s.id, s, participantLinks(s.participants));
}
export function createSelection(date: string, participants: string[], candidates: Restaurant[], method: Selection["method"]) {
  return access("readwrite", d => {
    const active = new Set(household(d).map(p => p.id));
    if (participants.some(p => !active.has(p))) throw Error("The dinner roster changed. Review participants.");
    const data = directory(d);
    for (const r of candidates) requireEligible(d, participants, r, data);
    const now = new Date().toISOString();
    const s: Selection = {
      id: crypto.randomUUID(), date, createdAt: now, updatedAt: now, method, status: "open",
      participants: [...participants], candidates: candidates.map(placeOf), ballots: {},
      order: method === "random" ? shuffle(candidates.map(c => c.id)) : [],
    };
    // Leave room for every participant to approve every restaurant, even offline.
    if (method === "poll" && bytes({ ...s, ballots: Object.fromEntries(participants.map(id => [id, candidates.map(c => c.id)])) }) > 65536) {
      throw Error("This poll would exceed the sync limit when everyone votes. Shorten the shortlist.");
    }
    store(d,s);
    return s;
  }, true);
}
export function vote(s: Selection, approvals: string[] | null, member: string) {
  return access("readwrite", d => {
    requireCurrent(d, s);
    if (actingMember() !== member || !household(d).some(p => p.id === member)) throw Error("Check who is voting on this device.");
    store(d, ballot(s, member, approvals));
  }, true);
}
export function closePoll(s: Selection) {
  return access("readwrite", d => {
    requireCurrent(d, s);
    if (!selectionState(s, d).canClose) throw Error("Sync the current poll and review its ballots before closing.");
    // No predecessor in the outbox. The immutable operation carries exactly this reviewed revision.
    store(d, { ...s, status: "closed", updatedAt: new Date().toISOString() });
  }, true);
}
export function cancelSelection(s: Selection) {
  return access("readwrite", d => {
    requireCurrent(d, s);
    const dinner = checkRow(d, keyOf("dinner-plan", s.date));
    if (isDinner(dinner) && dinner.outing?.selectionId === s.id) {
      throw Error("Replace or remove the saved dinner before cancelling its selection.");
    }
    store(d, { ...s, status: "cancelled", updatedAt: new Date().toISOString() });
  }, true);
}
export function reshuffle(s: Selection) {
  return access("readwrite", d => {
    requireCurrent(d, s);
    if (s.method !== "random") throw Error("Only a randomized selection can be reshuffled.");
    store(d, { ...s, order: shuffle(s.order), updatedAt: new Date().toISOString() });
  }, true);
}

export function saveOuting(s: Selection, restaurant: Restaurant, notes: string, original: Dinner | null, replace: boolean) {
  return editCalendar(d => {
    requireCurrent(d, s);
    if (!selectionState(s, d).canFinalize || !s.candidates.some(c => c.id === restaurant.id)) {
      throw Error("Choose a candidate from a current selection or a confirmed closed poll.");
    }
    requireEligible(d, s.participants, restaurant, directory(d));
    const existing = checkRow(d, keyOf("dinner-plan", s.date)) ?? null;
    const dinner: Dinner = {
      name: placeName(restaurant), ingredients: [], ...(notes.trim() ? { notes } : {}),
      outing: { selectionId: s.id, restaurant: placeOf(restaurant), participants: [...s.participants] },
    };
    if (same(existing?.outing, dinner.outing) && existing?.notes === dinner.notes) return;
    if (!same(existing, original)) throw Error("The saved dinner changed. Review it before replacing it.");
    if (existing) {
      if (!replace) throw Error("Confirm replacement of the existing dinner first.");
      const week = dateKey(weekDays(localDate(s.date))[0]);
      const checks = checkRow(d, keyOf("grocery-checks", week));
      d.archive("Dinner and grocery checks before eating out", { date: s.date, dinner: existing, week, checks });
    }
    // The dated plan is the only final decision. The session never needs a second commit.
    dinnerStore.save(s.date, dinner, original);
  });
}
