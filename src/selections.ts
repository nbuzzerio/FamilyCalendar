// @ts-expect-error Explicit extensions support the Node strip-types test runner.
import { isLocalDate } from "./events.ts";
// @ts-expect-error Explicit extensions support the Node strip-types test runner.
import { isPlace, type Place } from "./restaurants.ts";

export type Ballots = Record<string, string[]>;
export type Selection = {
  id: string;
  date: string;
  createdAt: string;
  updatedAt: string;
  method: "poll" | "random" | "direct";
  status: "open" | "closed" | "cancelled";
  participants: string[];
  candidates: Place[];
  ballots: Ballots;
  order: string[];
};
export type Outing = { selectionId: string; restaurant: Place; participants: string[] };

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === "string" &&
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i.test(v);
const timestamp = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const unique = (items: unknown[]) => new Set(items).size === items.length;
const participants = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.length <= 64 && v.every(id) && unique(v);

export function isOuting(v: unknown): v is Outing {
  return object(v) && Object.keys(v).length === 3 && id(v.selectionId) && participants(v.participants) && isPlace(v.restaurant);
}
export function isSelection(v: unknown): v is Selection {
  if (!object(v) || Object.keys(v).length !== 10 || !id(v.id) || !isLocalDate(v.date) ||
      !timestamp(v.createdAt) || !timestamp(v.updatedAt) ||
      (v.method !== "poll" && v.method !== "random" && v.method !== "direct") ||
      (v.status !== "open" && v.status !== "cancelled" && !(v.status === "closed" && v.method === "poll")) ||
      !participants(v.participants) || !Array.isArray(v.candidates) || !v.candidates.length || !v.candidates.every(isPlace) ||
      !object(v.ballots) || !Array.isArray(v.order)) return false;
  const ids = new Set(v.candidates.map(c => c.id)), members = new Set(v.participants);
  return ids.size === v.candidates.length &&
    v.order.length === (v.method === "random" ? ids.size : 0) && unique(v.order) && v.order.every(k => ids.has(k)) &&
    Object.entries(v.ballots).every(([voter, votes]) => v.method === "poll" && members.has(voter) &&
      Array.isArray(votes) && unique(votes) && votes.every(k => ids.has(k)));
}

/** Check the frozen identities. A later directory edit can legitimately change a place's details. */
export function outingSelectionWarning(date: string, outing: Outing, selection: unknown): string | undefined {
  if (!isSelection(selection) || selection.id !== outing.selectionId) return "The linked selection is unavailable on this device.";
  if (selection.status === "cancelled") return "The selection for this dinner was cancelled.";
  if (selection.date !== date || selection.participants.length !== outing.participants.length ||
      !selection.participants.every(id => outing.participants.includes(id)) ||
      !selection.candidates.some(place => place.id === outing.restaurant.id)) {
    return "The linked selection has a different date, group or shortlist.";
  }
  if (selection.method === "poll" && selection.status !== "closed") return "The linked poll is still open.";
}

/** Fisher–Yates on a copy. Only creation and an explicit reshuffle call this. */
export function shuffle(ids: string[], random = Math.random) {
  const order = ids.slice();
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

export function ballot(s: Selection, person: string, votes: string[] | null): Selection {
  if (s.method !== "poll" || s.status !== "open" || !s.participants.includes(person)) throw Error("Only a participant can vote in an open poll.");
  const ballots = { ...s.ballots };
  if (votes === null) delete ballots[person];
  else {
    const approved = s.candidates.filter(c => votes.includes(c.id)).map(c => c.id);
    if (approved.length !== votes.length) throw Error("Choose each candidate at most once from this poll.");
    ballots[person] = approved;
  }
  return { ...s, ballots, updatedAt: new Date().toISOString() };
}

export function results(s: Selection) {
  const totals: Record<string, number> = Object.fromEntries(s.candidates.map(c => [c.id, 0]));
  for (const votes of Object.values(s.ballots)) for (const restaurant of votes) totals[restaurant]++;
  const best = Math.max(0, ...Object.values(totals));
  return { totals, leaders: best ? Object.keys(totals).filter(id => totals[id] === best) : [], submitted: Object.keys(s.ballots).length };
}

function sameBallot(a?: string[], b?: string[]) {
  return a === b || (!!a && !!b && a.length === b.length && a.every(id => b.includes(id)));
}

/** Both alternatives include every uncontested edit, including withdrawals. */
export function compareBallots(base: Ballots, local: Ballots, shared: Ballots) {
  const conflicts: string[] = [];
  const keepLocal: Ballots = {}, keepShared: Ballots = {};
  for (const voter of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(shared)])) {
    const left = local[voter], right = shared[voter];
    if (!sameBallot(left, right) && !sameBallot(left, base[voter]) && !sameBallot(right, base[voter])) {
      conflicts.push(voter);
      if (left) keepLocal[voter] = left;
      if (right) keepShared[voter] = right;
    } else {
      const votes = sameBallot(left, base[voter]) ? right : left;
      if (votes) keepLocal[voter] = keepShared[voter] = votes;
    }
  }
  return { conflicts, keepLocal, keepShared };
}
