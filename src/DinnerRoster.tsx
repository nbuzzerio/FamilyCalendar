import { useEffect, useRef, useState } from "react";
import { dateKey } from "./events";
import { weekDays } from "./calendar";
import { availabilityFor, type RollCall } from "./rollCall";
import { DinnerRollCall } from "./DinnerRollCall";
import type { CalendarLabel } from "./labels";
import { type Dinner, groceryItems, parseIngredients, formatIngredients, type DinnerPlans, type GroceryChecks } from "./dinners";

import { dinnerStore, groceryStore, commit } from "./sync/calendar-data";
import { PlaceLinks } from "./RestaurantDirectory";
import { memberName } from "./sync/selections";

export function DinnerRoster({ labels = [], onEatOut }: { labels?: CalendarLabel[]; onEatOut?: (date: string) => void }) {
  const [availability, setAvailability] = useState<RollCall | null>(null);
  const people = labels.filter(label => label.kind === "Person");
  const [anchor, setAnchor] = useState(() => new Date());
  const [plans, setPlans] = useState<DinnerPlans>({});
  const [checks, setChecks] = useState<GroceryChecks>({});
  const [savingChecks, setSavingChecks] = useState<Record<string, boolean>>({});
  const [groceryError, setGroceryError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [cook, setCook] = useState("");
  const [notes, setNotes] = useState("");
  const [ingredients, setIngredients] = useState("");
  const [nameError, setNameError] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const original = useRef<Dinner | null>(null);
  function refresh() {
    try {
      const saved = dinnerStore.list(); setPlans(saved); setError("");
      try { setChecks(groceryStore.reconcile(saved)); setGroceryError(""); }
      catch { setChecks({}); setGroceryError("Grocery checkmarks could not be loaded or updated. Saved dinners are unchanged. Check browser storage and reload to retry."); }
    }
    catch (error) { setError((error as Error).message); }
  }
  useEffect(() => { refresh(); window.addEventListener("calendar-update", refresh); return () => window.removeEventListener("calendar-update", refresh); }, []);
  useEffect(() => {
    if (editing) { nameInput.current?.focus(); nameInput.current?.scrollIntoView({ block: "nearest" }); }
    else trigger.current?.focus();
  }, [editing]);
  const days = weekDays(anchor);
  const week = dateKey(days[0]);
  const groceries = groceryItems(plans, days.map(dateKey));
  function close() { setEditing(null); setNameError(false); setError(""); }
  function move(offset: number) { setAnchor(weekDays(anchor, offset)[0]); setNotice(""); }
  return <section className="dinner-roster" aria-labelledby="dinner-heading">
    <h2 id="dinner-heading">Dinner Roster</h2>
    <p>Plan dinner for each date.</p>
    <p aria-live="polite">{dateKey(days[0])} – {dateKey(days[6])}</p>
    <nav className="week-navigation" aria-label="Dinner week navigation">
      <button type="button" disabled={!!editing} onClick={() => move(-1)}>Previous dinner week</button>
      <button type="button" disabled={!!editing} onClick={() => { setAnchor(new Date()); setNotice(""); }}>Current dinner week</button>
      <button type="button" disabled={!!editing} onClick={() => move(1)}>Next dinner week</button>
    </nav>
    {error && <p role="alert">{error}</p>}
    <p role="status">{notice}</p>
    <ol className="dinner-days">{days.map(date => {
      const key = dateKey(date), dinner = plans[key];
      return <li key={key} className="day">
        <h3><time dateTime={key} aria-current={key === dateKey(new Date()) ? "date" : undefined}>{date.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric" })}</time></h3>
        {dinner ? <><h4>{dinner.name}</h4>{dinner.cook && <p>Cook: {dinner.cook}</p>}{dinner.notes && <p className="dinner-notes">{dinner.notes}</p>}
          {dinner.outing && <>
            <p>Eating out · {dinner.outing.participants.map(memberName).join(", ")}</p>
            {dinner.outing.restaurant.branch && dinner.outing.restaurant.address && <p>{dinner.outing.restaurant.address}</p>}
            <PlaceLinks place={dinner.outing.restaurant} />
          </>}
          {dinner.ingredients.length > 0 && <ul>{dinner.ingredients.map((item, index) => <li key={index}>{item.name}{item.amount ? ` — ${item.amount}` : ""}</li>)}</ul>}</> : <p>{error ? "Dinner plans unavailable" : "No dinner planned"}</p>}
        <button type="button" disabled={!!editing} aria-label={`${dinner ? "Edit" : "Plan"} dinner for ${key}`} onClick={event => {
          original.current = dinner ?? null; trigger.current = event.currentTarget; setEditing(key); setName(dinner?.name ?? ""); setCook(dinner?.cook ?? ""); setNotes(dinner?.notes ?? ""); setIngredients(formatIngredients(dinner?.ingredients ?? [])); setNotice(""); setNameError(false); setError("");
        }}>{dinner?.outing ? "Edit notes or remove" : dinner ? "Edit dinner" : "Plan dinner"}</button>
        {onEatOut && <button type="button" className="eat-out" disabled={!!editing} aria-label={`Plan dinner out for ${key}`} onClick={() => onEatOut(key)}>
          {dinner?.outing ? "View dinner out" : "Plan dinner out"}
        </button>}
        <p className="dinner-availability" aria-live="polite" aria-atomic="true">{availability === null ? "Availability unavailable" : `${people.filter(person => availabilityFor(availability, key, person.id) === "Available").length} of ${people.length} available`}</p>
      </li>;
    })}</ol>
    <DinnerRollCall days={days} labels={labels} onAvailabilityChange={setAvailability} />
    <section className="grocery-checklist" aria-labelledby="grocery-heading">
      <h3 id="grocery-heading">Grocery checklist</h3>
      <p>For dinner week {week} through {dateKey(days[6])}. Amounts are listed per day, without combining units.</p>
      {groceryError && <p role="alert">{groceryError}</p>}
      {error ? <p>Grocery checklist unavailable until dinner plans can be read.</p> : groceries.length ? <ul>{groceries.map(item =>
        <li key={item.key}>
          <label><input type="checkbox" checked={savingChecks[week + ":" + item.key] ?? (checks[week] ?? []).includes(item.key)} disabled={!!groceryError || Object.hasOwn(savingChecks, week + ":" + item.key)} onChange={event => {
            const checked = event.target.checked;
            const id = week + ":" + item.key;
            setSavingChecks(prior => ({ ...prior, [id]: checked }));
            const finish = () => setSavingChecks(prior => { const next = { ...prior }; delete next[id]; return next; });
            commit(() => groceryStore.setChecked(dinnerStore.list(), week, item.key, checked), next => {
              setChecks(next); setGroceryError(""); finish();
            }, () => { finish(); setGroceryError("Grocery checkmark could not be saved. Saved dinners are unchanged. Reload to retry."); });
          }} /> {item.name}<span className="visually-hidden"> for dinner week {week}</span></label>
          <ul>{item.entries.map((entry, index) => <li key={index}><time dateTime={entry.date}>{entry.date}</time>: {entry.amount}</li>)}</ul>
        </li>)}</ul> : <p>No groceries for this week. Add ingredients to a dinner to start your checklist.</p>}
    </section>
    {editing && <form className="dinner-form" aria-label={`Dinner for ${editing}`} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); close(); } }} onSubmit={event => {
      event.preventDefault();
      if (!name.trim()) { setNameError(true); setError("Enter a dinner name."); nameInput.current?.focus(); return; }
      setNameError(false);
      commit(() => dinnerStore.save(editing, {
        name: name.trim(), ...(cook.trim() ? { cook: cook.trim() } : {}), ...(notes.trim() ? { notes } : {}),
        ...(original.current?.outing ? { outing: original.current.outing } : {}),
        ingredients: ingredients === formatIngredients(original.current?.ingredients ?? []) ? original.current?.ingredients ?? [] : parseIngredients(ingredients),
      }, original.current), () => { refresh(); setNotice(`Dinner saved for ${editing}: ${name.trim()}.`); close(); }, error => setError("Dinner could not be saved. " + error.message));
    }}>
      <h3>Dinner for {editing}</h3>
      <p>Save or cancel this dinner before choosing another date or week. Escape cancels.</p>
      <label>Dinner name <input ref={nameInput} readOnly={!!original.current?.outing} required aria-invalid={nameError || undefined} aria-describedby={nameError ? "dinner-name-error" : undefined} value={name} onChange={event => setName(event.target.value)} /></label>
      {nameError && <p id="dinner-name-error">Enter a nonblank dinner name.</p>}
      {!original.current?.outing && <label>Cook / person responsible (optional) <input value={cook} onChange={event => setCook(event.target.value)} /></label>}
      <label>Dinner notes (optional) <textarea value={notes} onChange={event => setNotes(event.target.value)} /></label>
      {!original.current?.outing && <>
        <label>Ingredients (optional) <textarea rows={5} aria-describedby="dinner-ingredients-help" value={ingredients} onChange={event => setIngredients(event.target.value)} /></label>
        <p id="dinner-ingredients-help">Separate ingredients with commas or new lines. For a quantity, use Rice | 1 cup. Blank entries are ignored.</p>
      </>}
      <div className="week-navigation"><button type="submit">Save dinner</button><button type="button" onClick={close}>Cancel dinner</button>
        {plans[editing] && <button type="button" onClick={() => {
          if (!window.confirm(`Remove dinner for ${editing}?`)) return;
          commit(() => dinnerStore.save(editing, null, original.current), () => { refresh(); setNotice(`Dinner removed for ${editing}.`); close(); }, error => setError("Dinner could not be removed. " + error.message));
        }}>Remove dinner</button>}</div>
    </form>}
  </section>;
}
