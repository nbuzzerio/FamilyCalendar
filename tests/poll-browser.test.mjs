import assert from "node:assert/strict";
import test from "node:test";
import {
  approve, backup, button, connect, device, expect, findRow, keys, legacy, login, pull, settings, state, status, suite, week,
} from "./browser-household.mjs";

const put = (kind, recordId, value, people = [], baseServerVersion = null) => ({
  type:"put", operationId:crypto.randomUUID(), schemaVersion:1, kind, recordId, value, people, baseServerVersion,
});
const raw = { ...legacy, [keys.dinners]:"{}", [keys.roll]:JSON.stringify({ [week]:{ "robin-a":"Available", "robin-b":"Available" } }) };
const planner = p => p.locator(".dinner-planner");
const synced = p => expect(status(p)).toHaveText("Synced",{ timeout:15000 });
const start = p => button(p,"Plan dinner out for " + week).click();
const latest = f => JSON.parse(f.rows().find(r => r.kind === "dinner-selection").payload);
const conflict = p => p.getByRole("group",{ name:"Conflicting entries" }).locator("article");
const voteFor = (p, name) => p.getByLabel("Approve " + name,{exact:true}).check();
const identify = (p, person) => p.getByLabel("I am",{exact:true}).selectOption(person.id);
async function close(p) {
  let message;
  p.once("dialog", dialog => { message = dialog.message(); return dialog.accept(); });
  await button(p,"Close poll").click();
  assert.match(message,/freeze/);
  return message;
}
async function setup(f,browser) {
  const places = ["Basil","Cedar"].map(name => ({ name, id:crypto.randomUUID(), cuisines:["Italian"], archived:false }));
  const seed = f.exchange([
    put("restaurant-home","home",{ coordinates:{lat:40,lng:-73} }),
    ...places.flatMap(r => [put("restaurant",r.id,r), ...f.people.map(({id}) =>
      put("restaurant-preference",r.id+":"+id,{preference:"likes"},[{role:"diner",personId:id}]))]),
  ]);
  assert.deepEqual(seed.rejected,[]);
  const {p} = await device(browser,f,{raw,sharedSession:true});
  p.setDefaultTimeout(10000);
  await connect(p,f,true); await approve(p);
  await start(p); await button(p,"Confirm participants").click(); await button(p,"Start poll").click();
  await expect(planner(p)).toContainText("No ballots submitted");
  await synced(p);
  const {p:phone,ctx} = await device(browser,f,{sharedSession:true,mobile:true});
  phone.setDefaultTimeout(10000);
  await connect(phone,f); await approve(phone); await button(phone,"Review poll for " + week).click();
  await expect(planner(phone)).toContainText("Open poll");
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  return {p,phone,ctx,places};
}

test("two clients combine disjoint votes, review same-member edits and distinguish abstention from withdrawal", async t => suite(t, async (f,browser) => {
  const {p,phone,ctx,places} = await setup(f,browser);
  const [a,b] = f.people;
  await identify(p,a); await identify(phone,b);
  await expect(planner(p).getByRole("checkbox",{checked:true})).toHaveCount(0);
  await ctx.setOffline(true);
  await voteFor(phone,"Cedar"); await button(phone,"Submit ballot").click();
  await expect(button(phone,"Close poll")).toBeDisabled();
  await voteFor(p,"Basil"); await voteFor(p,"Cedar"); await button(p,"Submit ballot").click();
  await expect(planner(p).getByText("Tied leader")).toHaveCount(2);
  await synced(p); await ctx.setOffline(false);
  await expect(button(phone,"Combine independent ballots")).toBeVisible({timeout:12000});
  await button(phone,"Combine independent ballots").click(); await synced(phone); await pull(p);
  const submitted = latest(f);
  assert.deepEqual(submitted.ballots[a.id].toSorted(),places.map(x => x.id).toSorted());
  assert.deepEqual(submitted.ballots[b.id],[places[1].id]);
  await expect(planner(p)).toContainText("2 approvals");
  await button(phone,"Switch member").click(); await identify(phone,a);
  await ctx.setOffline(true);
  await button(phone,"Withdraw ballot").click();
  await expect(planner(phone)).toContainText("1 of 2 responded");
  await button(p,"Abstain").click(); await expect(planner(p)).toContainText("Abstained");
  await synced(p); await ctx.setOffline(false);
  await expect(conflict(phone)).toContainText("Competing ballots",{timeout:12000});
  await button(phone,"Use device ballots for these members").click(); await synced(phone); await pull(p);
  assert.deepEqual(latest(f).ballots,{ [b.id]:[places[1].id] });
  await voteFor(p,"Basil"); await button(p,"Submit ballot").click();
  await expect(planner(p)).toContainText("2 of 2 responded");
  await voteFor(p,"Cedar"); await button(p,"Update ballot").click();
  await expect(planner(p)).toContainText("2 approvals");
  await synced(p); await pull(phone);
  assert.deepEqual(latest(f).ballots,submitted.ballots);
  assert.equal(f.rows().some(r => r.kind === "dinner-plan"),false);
  await phone.reload(); await start(phone);
  await expect(planner(phone)).toContainText("Your ballot · Robin a");
  assert.equal((await state(phone)).rows.find(r => r.kind === "dinner-selection").queue.length,0);
}));

test("stale closure requires renewed review, offline ballots cannot reopen a poll, and dinner requires a separate save", async t => suite(t, async (f,browser) => {
  const {p,phone,ctx,places} = await setup(f,browser);
  const frozen = latest(f);
  await identify(phone,f.people[1]); await voteFor(phone,"Basil"); await button(phone,"Submit ballot").click();
  await expect(planner(phone)).toContainText("Ballot saved");
  await synced(phone);
  assert.equal(Object.keys(latest(f).ballots).length,1);
  assert.match(await close(p),/Still waiting for/);
  await expect(conflict(p)).toContainText("confirm your decision again",{timeout:12000});
  await expect(button(p,"Keep device choice")).toHaveCount(0);
  assert.equal(latest(f).status,"open");
  await button(p,"Load shared selection").click(); await synced(p);
  await expect(planner(p)).toContainText("1 of 2 responded");
  await ctx.setOffline(true);
  await voteFor(phone,"Cedar"); await button(phone,"Update ballot").click();
  await expect(planner(phone)).toContainText("Pending sync");
  f.faults.loseNextWrite = true;
  assert.match(await close(p),/Robin a/);
  await expect(planner(p)).toContainText("Poll closure pending");
  await expect(button(p,"Choose Basil")).toHaveCount(0);
  await synced(p);
  const closed = latest(f);
  assert.equal(closed.status,"closed");
  assert.deepEqual(closed.candidates,frozen.candidates);
  assert.deepEqual(closed.participants,frozen.participants);
  assert.deepEqual(closed.ballots,{ [f.people[1].id]:[places[0].id] });
  const closures = f.requests.flatMap(r => r.body?.changes ?? []).filter(c => c.value?.status === "closed");
  assert.ok(closures.length >= 3);
  assert.equal(new Set(closures.map(c => c.operationId)).size,2);
  assert.equal(f.rows().find(r => r.kind === "dinner-selection").revision,3);
  await ctx.setOffline(false);
  await expect(conflict(phone)).toContainText("Late edits cannot change",{timeout:12000});
  await button(phone,"Load shared selection").click(); await synced(phone);
  await expect(planner(phone)).toContainText("Final results");
  await expect(button(phone,"Submit ballot")).toHaveCount(0);
  assert.deepEqual(latest(f),closed);
  await button(p,"Choose Cedar").click();
  assert.equal(await findRow(p,"dinner-plan:" + week),undefined);
  await planner(p).getByLabel("Dinner notes").fill("Window table"); await button(p,"Save dinner plan").click();
  await expect(planner(p)).toContainText("Dinner plan saved"); await synced(p); await pull(phone);
  const dinner = (await findRow(phone,"dinner-plan:" + week)).value;
  assert.equal(dinner.outing.restaurant.id,places[1].id);
  assert.equal(dinner.outing.selectionId,closed.id);
  assert.deepEqual(dinner.ingredients,[]);
  assert.equal(dinner.notes,"Window table");
  assert.deepEqual(latest(f),closed);
  await settings(phone);
  const file = await backup(phone);
  assert.equal(JSON.stringify(file).includes("fc:acting-member"),false);
  const {p:blank} = await device(browser,f);
  await settings(blank); await blank.getByText("Recover a backup",{exact:true}).click();
  blank.once("dialog",d => d.accept());
  await blank.getByLabel("Calendar backup").setInputFiles({ name:"dinner.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(file)) });
  await expect(blank.getByText("Recovered on this device.",{exact:false})).toBeVisible();
  const restored = await state(blank);
  const contents = rows => rows.map(({ key, value, people }) => ({ key, value, people }));
  assert.deepEqual(contents(restored.rows),contents(file.calendar.records));
  assert.notEqual(restored.s.device,file.calendar.settings.device);
  await start(blank);
  await expect(planner(blank)).toContainText("Window table");
  await expect(planner(blank)).toContainText("Robin a");
}));

test("a single-candidate poll stays frozen through roster and directory edits and recovery of a closed revision", async t => suite(t, async (f,browser) => {
  const {p,phone,ctx,places} = await setup(f,browser);
  p.once("dialog",d => d.accept());
  await button(p,"Cancel selection").click(); await button(p,"New selection").click();
  await planner(p).getByLabel(/Include Robin b/).uncheck();
  await button(p,"Confirm participants").click();
  await button(p,"Exclude Cedar").click();
  await button(p,"Start poll").click();
  await expect(planner(p)).toContainText("Live results · 0 of 1 responded");
  await synced(p); await pull(phone);
  await button(phone,"Back to calendar").click(); await start(phone);
  await identify(phone,f.people[1]);
  await expect(planner(phone)).toContainText("Only participants");
  await expect(button(phone,"Submit ballot")).toHaveCount(0);
  const original = (await state(phone)).rows.find(r => r.kind === "dinner-selection" && r.value.status === "open");
  assert.deepEqual(original.value.participants,[f.people[0].id]);
  assert.deepEqual(original.value.candidates.map(r => r.id),[places[0].id]);
  const id = f.people[0].id, place = places[0];
  assert.equal(f.exchange([
    put("roll-call",week + ":" + id,{availability:"Unavailable"},[{role:"attendee",personId:id}],"1"),
    put("restaurant",place.id,{...place,name:"New owner"},[],"1"),
    put("restaurant-preference",place.id + ":" + id,{preference:"unwilling"},[{role:"diner",personId:id}],"1"),
  ]).acceptedOperationIds.length,3);
  await pull(p);
  assert.deepEqual((await findRow(p,original.key)).value,original.value);
  await expect(planner(p)).toContainText("No longer eligible");
  assert.match(await close(p),/Still waiting for/);
  await expect(planner(p)).toContainText("Final results · 0 of 1 responded",{timeout:12000});
  await expect(button(p,"Choose Basil")).toBeDisabled();
  await synced(p);
  const saved = await f.backup();
  await ctx.setOffline(true);
  await button(phone,"Switch member").click(); await identify(phone,f.people[0]);
  await voteFor(phone,"Basil"); await button(phone,"Submit ballot").click();
  await expect(planner(phone)).toContainText("Ballot saved");
  const pending = (await findRow(phone,original.key)).queue[0].id;
  f.restore(saved);
  await ctx.setOffline(false); await expect(status(phone)).toHaveText("Sign in required",{timeout:12000});
  await login(phone);
  await expect(button(phone,"Approve reconciliation")).toBeEnabled({timeout:12000});
  await button(phone,"Approve reconciliation").click();
  await expect(conflict(phone).filter({hasText:"dinner-selection"})).toContainText("Late edits cannot change");
  await button(phone,"Load shared selection").click();
  assert.equal((await findRow(phone,original.key)).value.status,"closed");
  assert.equal(f.ops().some(op => op.operation_id === pending),false);
  assert.equal(f.rows().some(r => r.kind === "dinner-plan"),false);
}));

test("a cancelled poll flags an offline dinner without changing the plan or votes", async t=>suite(t, async(f,browser)=>{
  const {p,phone,ctx}=await setup(f,browser);
  await identify(p,f.people[0]); await voteFor(p,"Basil"); await button(p,"Submit ballot").click(); await expect(planner(p)).toContainText("Ballot saved"); await synced(p);
  await close(p); await expect(button(p,"Choose Basil")).toBeVisible(); await synced(p); await pull(phone);
  const closed=latest(f);
  assert.equal(closed.status,"closed");
  await button(phone,"Choose Basil").click(); await button(phone,"Sync and review").click();
  await expect(planner(phone)).toContainText("Eligibility checked against household sync");
  await ctx.setOffline(true); await expect(planner(phone)).toContainText("Local eligibility only");
  p.once("dialog",d=>d.accept()); await button(p,"Cancel selection").click();
  await expect(planner(p)).toContainText("Cancelled selections"); await synced(p);
  assert.equal(latest(f).status,"cancelled");
  await button(phone,"Save dinner plan").click();
  await expect(planner(phone)).toContainText("Dinner plan saved");
  assert.equal((await findRow(phone,"dinner-plan:"+week)).queue.length,1);
  await ctx.setOffline(false); await synced(phone); await pull(p); await synced(p);
  for(const c of [p,phone]) {
    const s=await findRow(c,"dinner-selection:"+closed.id), d=await findRow(c,"dinner-plan:"+week);
    const plan = planner(c).locator(".dp-plan");
    await expect(plan.getByRole("status")).toContainText("The selection for this dinner was cancelled.");
    await expect(plan).toContainText("Your saved plan stays in place");
    assert.equal(d.value.name,"Basil");
    assert.deepEqual(s.value.ballots,closed.ballots);
    assert.equal(s.value.status,"cancelled"); assert.equal(d.value.outing.selectionId,s.id);
  }
  const before = f.rows().find(r => r.kind === "dinner-plan");
  await button(phone,"Review a new selection").click();
  await expect(button(phone,"Confirm participants")).toBeVisible();
  assert.deepEqual(f.rows().find(r => r.kind === "dinner-plan"),before);
}));

test("losing an offline dinner replacement keeps the retained Soup and checked Beans", async t=>suite(t, async(f,browser)=>{
  const {p,phone,ctx}=await setup(f,browser);
  const soup={name:"Soup",cook:"Chef",ingredients:[{name:"Beans",amount:"1 tin"}]};
  const seed=f.exchange([put("dinner-plan",week,soup)]);
  assert.equal(seed.acceptedOperationIds.length,1);
  await pull(p); await pull(phone); await close(p); await expect(button(p,"Choose Basil")).toBeVisible(); await synced(p); await pull(phone);
  await button(phone,"Choose Basil").click(); await ctx.setOffline(true); await expect(planner(phone)).toContainText("Local eligibility only");
  await button(p,"Back to calendar").click(); await button(p,"Edit dinner for "+week).click();
  await p.locator(".dinner-form").getByLabel("Dinner notes").fill("Bring a spoon");
  await button(p,"Save dinner").click(); await expect(p.locator(".dinner-form")).toHaveCount(0); await synced(p);
  await expect(p.locator(".grocery-checklist input").first()).toBeChecked(); assert.deepEqual((await findRow(p,"grocery-checks:"+week)).value.checked,["beans","brown rice"]);
  phone.once("dialog",d=>d.accept()); await button(phone,"Save dinner plan").click();
  await expect(planner(phone)).toContainText("Dinner plan saved"); await ctx.setOffline(false);
  await expect(conflict(phone).filter({hasText:"dinner-plan"})).toBeVisible({timeout:12000});
  await pull(p); await synced(p);
  await expect(p.locator(".grocery-checklist input").first()).toBeChecked();
  assert.deepEqual(JSON.parse(f.rows().find(r => r.kind === "grocery-checks").payload).checked,["beans","brown rice"]);
  await button(phone,"Use shared choice").click(); await synced(phone); await pull(p);
  for (const c of [p,phone]) {
    assert.deepEqual((await findRow(c,"dinner-plan:"+week)).value,{...soup,notes:"Bring a spoon"});
    assert.deepEqual((await findRow(c,"grocery-checks:"+week)).value.checked,["beans","brown rice"]);
  }
  assert.equal(f.rows().find(r => r.kind === "grocery-checks").revision,1);
}));
