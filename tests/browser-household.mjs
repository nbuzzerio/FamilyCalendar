import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fixture, chromium, expect, password } from "./local-service.mjs";

const keys = { events:"family-calendar.events.v1", labels:"family-calendar.labels.v1", roll:"family-calendar.roll-call.v1", dinners:"family-calendar.dinners.v1", groceries:"family-calendar.groceries.v1" };
const date = new Intl.DateTimeFormat("en-CA",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const monday = new Date(date + "T12:00:00Z");
monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay()+6)%7);
const week = monday.toISOString().slice(0,10);
const series = { id:"series",title:"Family supper",date:week,notes:"First line\nSecond line",recurrence:{frequency:"Weekly",endDate:"2030-12-31"},labelId:"robin-a",custom:{source:"historical"} };
const labels = ["a","b"].map(k => ({id:"robin-"+k,name:"Robin "+k,kind:"Person",color:"#335533"}));
const meal = { name:"Soup", cook:"Both Robins", ingredients:[{name:"Beans",amount:"1 tin",pantry:"A1"}] };
const legacy = {
  [keys.events]:JSON.stringify([series]), [keys.labels]:JSON.stringify(labels),
  [keys.roll]:JSON.stringify({[week]:{"robin-a":"Unknown"}}),
  [keys.dinners]:JSON.stringify({[week]:meal}), [keys.groceries]:JSON.stringify({[week]:["beans","brown rice"]}),
};
const button = (p,name) => p.getByRole("button",{name,exact:true});
const advanced = p => p.locator(".sync-settings");
const status = p => p.locator(".sync-summary [role=status]");
async function settings(p) { if (!await advanced(p).evaluate(e => e.open)) await advanced(p).locator(":scope > summary").click(); }
async function state(p) {
  return p.evaluate(async () => {
    const request = r => new Promise((ok,fail) => { r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
    const db = await request(indexedDB.open("family-calendar-sync"));
    try {
      const tx = db.transaction(["records","settings","evidence","staged"]);
      const [s,rows,archives,stage] = await Promise.all([request(tx.objectStore("settings").get("calendar")),request(tx.objectStore("records").getAll()),request(tx.objectStore("evidence").count()),request(tx.objectStore("staged").count())]);
      return {s,rows,archives,stage};
    } finally { db.close(); }
  });
}
async function waitFor(fn, message) { await expect.poll(fn,{message,timeout:12000}).toBe(true); }
const findRow = async (p,key) => (await state(p)).rows.find(r => r.key === key);
async function device(browser, f, {raw,sharedSession=false,mobile=false,interrupt=false,clock=false} = {}) {
  const ctx = await browser.newContext({timezoneId:"America/New_York", viewport: mobile ? {width:390,height:844} : {width:1100,height:850}});
  await ctx.route("**/*", r => new URL(r.request().url()).origin === f.origin ? r.continue() : r.abort());
  if (sharedSession) {
    const result = await ctx.request.post(f.origin+"/api/v1/auth/household-login",{headers:{Origin:f.origin},data:{password}});
    assert.equal(result.status(),200);
  }
  const p = await ctx.newPage();
  if (clock) await p.clock.install();
  p.on("pageerror", e => { console.error("Page error",e.message); });
  if (raw || interrupt) await p.addInitScript(({raw,interrupt}) => {
    if (location.pathname !== "/calendar/" || sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded","yes");
    for (const [k,v] of Object.entries(raw ?? {})) localStorage.setItem(k,v);
    if (interrupt) {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(...args) {
        if (this.name === "records") { this.transaction.abort(); throw Error("Synthetic interrupted migration"); }
        return put.apply(this,args);
      };
    }
  },{raw,interrupt});
  await p.goto(f.url);
  if (!interrupt) await expect(button(p,"Sync")).toBeVisible();
  return {ctx,p};
}
async function login(p) {
  await settings(p); await p.getByLabel("Household password").fill(password); await button(p,"Sign in").click();
  await expect(button(p,"Sign out")).toBeVisible();
}
async function backup(p) {
  const download = p.waitForEvent("download");
  await button(p,"Export backup").click();
  const file = await download;
  return JSON.parse(await readFile(await file.path(),"utf8"));
}
async function connect(p,f,map = false) {
  await settings(p);
  await expect(p.getByLabel("Shared Space",{exact:true})).toBeVisible();
  await expect(p.getByLabel("Shared Space",{exact:true})).not.toContainText("Personal workouts");
  const file = await backup(p);
  if (map) for (const [i,label] of labels.entries()) {
    const group = p.getByRole("group",{name:"Match Calendar people"}).locator("div").filter({hasText:label.id});
    await group.locator("select").selectOption(f.people[i].id); await group.getByRole("button",{name:"Confirm match"}).click();
    await expect(group).toHaveCount(0);
  }
  await p.getByLabel("I saved my backup",{exact:false}).check(); await button(p,"Download for comparison").click();
  await expect(button(p,"Approve reconciliation")).toBeEnabled();
  return file;
}
async function approve(p) { await button(p,"Approve reconciliation").click(); await expect(status(p)).toHaveText("Synced",{timeout:15000}); }
async function pull(p) {
  const next = p.waitForResponse(r => r.url().endsWith("/family-calendar/exchange"));
  await button(p,"Sync").click(); await next; await expect(button(p,"Sync")).toBeEnabled();
}
async function saveEvent(p,title) {
  const form = p.locator("section[aria-labelledby=manage-events-heading]");
  await form.getByLabel("Title",{exact:true}).fill(title); await button(form,"Add event").click();
  await expect(form.getByRole("status")).toHaveText("Event added.");
}
async function editEvent(p,title,next) {
  await button(p,"Edit "+title).first().click(); const form = p.locator("section[aria-labelledby=manage-events-heading]");
  await form.getByLabel("Title",{exact:true}).fill(next);
  p.once("dialog",d => d.accept());
  await button(form,"Save event").click(); await expect(form.getByRole("status")).toHaveText("Event updated.");
}
const answer = (p,index) => p.getByLabel("Dinner availability for "+labels[index].name+" on "+week,{exact:true});
async function suite(t,run) {
  const f = await fixture(); t.after(() => f.close());
  const browser = await chromium.launch(); t.after(() => browser.close());
  await run(f,browser);
}

export { fixture, chromium, expect, password, keys, date, week, series, labels, meal, legacy, button, advanced, status, settings, state, waitFor, findRow, device, login, backup, connect, approve, pull, saveEvent, editEvent, answer, suite };
