import test from "node:test";
import assert from "node:assert/strict";
import { ballot, compareBallots, isSelection, outingSelectionWarning, results, shuffle } from "./selections.ts";
import { groceryItems, isDinner, parseDinnerPlans } from "./dinners.ts";
import { placeOf } from "./restaurants.ts";

const [a, b, x, y, z] = Array.from({length:5}, () => crypto.randomUUID());
function selection() {
  return {
    id: crypto.randomUUID(), method: "poll", status: "open", date: "2028-02-29",
    createdAt: "2027-12-30T15:12:12.000Z", updatedAt: "2028-01-15T23:59:59.000Z",
    participants: [a,b], ballots: {}, order: [],
    candidates: [x,y,z].map((id,i) => ({ id, name: "Rice", branch: String(i+1), cuisines: ["Thai"] })),
  };
}
test("saved dinners flag inconsistent sessions without treating a renamed place or a direct choice as a new decision", () => {
  const s = { ...selection(), status:"closed" };
  const outing = { selectionId:s.id, participants:[a,b], restaurant:{...s.candidates[0], name:"Renamed"} };
  const warning = change => outingSelectionWarning(s.date, outing, {...s,...change});
  assert.equal(warning({}),undefined);
  assert.equal(warning({ method:"direct", status:"open" }),undefined);
  assert.match(warning({ status:"cancelled" }),/cancelled/);
  assert.match(warning({ status:"open" }),/still open/);
  assert.match(outingSelectionWarning(s.date,outing,undefined),/unavailable/);
  for (const change of [{date:"2028-03-01"}, { participants:[a] }, {candidates:s.candidates.slice(1)}]) {
    assert.match(warning(change),/different/);
  }
});
test("selection validation rejects duplicate, empty, unrelated or malformed snapshots and incompatible lifecycle fields", () => {
  const s = selection();
  assert.ok(isSelection(s));
  for (const fields of [
    { date:"2027-02-29" }, { id:"poll" }, { updatedAt:"yesterday" }, { participants:[] }, { participants:[a,a] },
    { candidates:[] }, { candidates:s.candidates.concat(s.candidates[0]) }, { candidates:[{ ...s.candidates[0], menu:"javascript:void(0)" }] },
    { method:"random", order:[x,y,y] }, { method:"random", order:[x,y,a] }, { method:"random", order:[x,y] },
    { ballots:{ [x]:[x] } }, { ballots:{ [a]:[x,x] } }, { ballots:{ [a]:[a] } }, { ballots:{ [b]:false } },
    { method:"direct", ballots:{ [a]:[] } }, { method:"direct", status:"closed" }, { order:[x] }, { status:"finished" },
  ]) assert.equal(isSelection({ ...s, ...fields }), false, JSON.stringify(fields));
});
test("approval voting distinguishes abstention and withdrawal, ties and one candidate, and rejects changes after close", () => {
  const s = selection();
  assert.deepEqual(results(s), { totals:{ [x]:0,[y]:0,[z]:0 }, leaders:[], submitted:0 });
  const abstain = ballot(s, a, []);
  assert.equal(results(abstain).submitted, 1);
  assert.deepEqual(results(abstain).leaders, []);
  const both = ballot(abstain, a, [y,x]);
  assert.deepEqual(results(both).leaders, [x,y]);
  const two = ballot(both,b,[y]);
  assert.deepEqual(results(two), { totals:{ [x]:1,[y]:2,[z]:0 }, leaders:[y], submitted:2 });
  const changed = ballot(two,a,[x]);
  assert.deepEqual(results(changed).leaders, [x,y]);
  assert.deepEqual(results(ballot(changed,b,null)).leaders, [x]);
  assert.deepEqual(s.ballots,{});
  const one = { ...s, candidates:[s.candidates[0]] };
  assert.ok(isSelection(one));
  assert.deepEqual(results(ballot(one,b,[x])).leaders,[x]);
  for (const [who, votes] of [[x,[x]], [a,[x,x]], [b,[b]]]) assert.throws(() => ballot(s,who,votes));
  for (const status of ["closed","cancelled"]) assert.throws(() => ballot({ ...two, status },a,null));
  assert.throws(() => ballot({ ...s,method:"direct" },a,[x]));
});
test("three-way ballot review keeps disjoint approvals and withdrawals even when one voter is contested", () => {
  let merge = compareBallots({}, { [a]:[x,y] }, { [b]:[] });
  assert.deepEqual(merge.conflicts,[]);
  assert.deepEqual(merge.keepShared, { [a]:[x,y], [b]:[] });
  assert.deepEqual(merge.keepShared, merge.keepLocal);
  merge = compareBallots({ [a]:[], [b]:[z] }, { [a]:[x] }, { [a]:[y], [b]:[z] });
  assert.deepEqual(merge.conflicts,[a]);
  assert.deepEqual(merge.keepLocal,{ [a]:[x] });
  assert.deepEqual(merge.keepShared,{ [a]:[y] });
  merge = compareBallots({ [b]:[] }, {}, { [b]:[y] });
  assert.deepEqual(merge.conflicts,[b]);
  assert.deepEqual(merge.keepLocal,{});
  assert.deepEqual(compareBallots({}, { [a]:[x,y] }, { [a]:[y,x] }).conflicts,[]);
});
test("Fisher–Yates reaches each three-location permutation once per index sequence without mutating the source", () => {
  const ids = [x,y,z], permutations = new Set();
  for (let first = 0; first < 3; first++) for (let second = 0; second < 2; second++) {
    const draws = [(first+.5)/3, (second+.5)/2];
    const order = shuffle(ids, () => draws.shift());
    assert.ok(isSelection({ ...selection(), method:"random", order }));
    permutations.add(order.join(","));
  }
  assert.equal(permutations.size, 6);
  assert.deepEqual(ids,[x,y,z]);
  assert.deepEqual(shuffle([x]),[x]);
});
test("historical dinner snapshots survive changes without affecting legacy dinners or grocery contributions", () => {
  const s = selection(), listing = { ...s.candidates[0], notes:"private", archived:false, menu:"https://example.org/menu" };
  const outing = { selectionId:s.id, participants:s.participants, restaurant:placeOf(listing) };
  const dinner = { name:"Rice", ingredients:[], outing, notes:"6 pm" };
  listing.name = "Noodles"; listing.archived = true; listing.cuisines.push("French");
  assert.deepEqual(outing.restaurant, { id:x, name:"Rice", branch:"1", cuisines:["Thai"], menu:listing.menu });
  const legacy = { name:"Home", ingredients:[{name:"Soup"}], cook:"Robin" };
  const plans = parseDinnerPlans(JSON.stringify({ [s.date]:dinner, "2028-02-28":legacy }));
  assert.deepEqual(plans[s.date],dinner);
  assert.deepEqual(plans["2028-02-28"],legacy);
  assert.deepEqual(groceryItems(plans,Object.keys(plans)).map(r => r.name),["Soup"]);
  for (const fields of [{ cook:"Robin" },{ ingredients:legacy.ingredients },{ outing:{ ...outing, participants:[] } }]) {
    assert.equal(isDinner({ ...dinner, ...fields }),false);
  }
});
