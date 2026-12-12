import { useEffect, useRef, useState } from "react";
import { localDate } from "./events";
import type { Dinner } from "./dinners";
import {
  distanceMiles, exclusionReasons, filterDirectory, placeName, placeOf, type Place, type Restaurant,
} from "./restaurants";
import { PlaceDetails, PlaceLinks, type useOrigin } from "./RestaurantDirectory";
import { HouseholdWarning } from "./HouseholdWarning";
import { outingSelectionWarning, results, type Selection } from "./selections";
import { auth } from "./sync/api";
import { dinnerStore } from "./sync/calendar-data";
import { view } from "./sync/database";
import { message, serviceOffline, sync } from "./sync/engine";
import { household } from "./sync/household";
import { keyOf, same } from "./sync/model";
import { directory } from "./sync/restaurants";
import {
  actingMember, attendance, cancelSelection, closePoll, createSelection, memberName, reshuffle,
  saveOuting, selectionState, sessions, setActingMember, vote,
} from "./sync/selections";
import "./dinner-planner.css";

type Props = { date: string; location: ReturnType<typeof useOrigin>; onClose: () => void; onRestaurants: () => void };
type Planner = ReturnType<typeof directory> & ReturnType<typeof useOrigin> & {
  working: boolean;
  run: (action: () => Promise<void>, message?: string) => void;
};

const names = (ids: string[]) => ids.map(memberName).join(", ");
const toggle = (ids: string[], id: string) => ids.includes(id) ? ids.filter(p => p !== id) : [...ids, id];
const methodNames = { poll: "Poll", random: "Randomized order", direct: "Direct selection" };

function sessionTitle(s: Selection) {
  const { pending, conflict } = selectionState(s);
  if (conflict) return methodNames[s.method] + " · Conflict";
  if (s.status === "cancelled") return methodNames[s.method] + (pending ? " · Cancellation pending" : " · Cancelled");
  if (s.method !== "poll") return methodNames[s.method];
  return s.status === "open" ? "Open poll" : pending ? "Poll closure pending" : "Closed poll";
}

function ExistingPlan({ date, dinner, planner, startNew }: { date: string; dinner: Dinner; planner: Planner; startNew: () => void }) {
  const outing = dinner.outing;
  const linked = outing && view.rows.get(keyOf("dinner-selection", outing.selectionId));
  const warning = outing && (outingSelectionWarning(date, outing, linked?.value) ||
    (linked?.conflict || linked?.hold ? "The linked selection needs review in Advanced sync settings." : undefined));
  const reasons = outing ? exclusionReasons(planner.restaurants.find(r => r.id === outing.restaurant.id),
    outing.participants, planner.preferences, memberName) : [];
  return <section className="dp-plan" aria-label="Current dinner plan">
    <div>
      <span className="dp-caption">Current dinner plan · {outing ? "Eating out" : "At home"}</span>
      <h3>{outing ? placeName(outing.restaurant) : dinner.name}</h3>
      {outing?.restaurant.branch && outing.restaurant.address && <p>{outing.restaurant.address}</p>}
    </div>
    <div>
      {outing && <p>{names(outing.participants)}</p>}
      {dinner.cook && <p>Cook · {dinner.cook}</p>}
      {!!dinner.ingredients.length && <p>Ingredients · {dinner.ingredients.map(i => [i.name, i.amount].filter(Boolean).join(" ")).join(", ")}</p>}
      {dinner.notes && <p className="dinner-notes">{dinner.notes}</p>}
    </div>
    {outing && <PlaceLinks place={outing.restaurant} />}
    {warning && <div className="dp-warning">
      <p role="status"><strong>Review this dinner.</strong> {warning} Your saved plan stays in place unless you confirm a change.</p>
      <button disabled={planner.working} onClick={startNew}>Review a new selection</button>
    </div>}
    {!!reasons.length && <p className="dp-warning" role="status">
      <strong>Check this outing.</strong> {reasons.join(" · ")}. Your saved plan is unchanged.
    </p>}
  </section>;
}

export function DinnerPlanner(props: Props) {
  return <PlannerForDate key={props.date} {...props} />;
}

function PlannerForDate({ date, location, onClose, onRestaurants }: Props) {
  const dinner = dinnerStore.list()[date];
  const plan = view.rows.get(keyOf("dinner-plan", date));
  const all = sessions(date);
  const active = all.filter(s => s.status !== "cancelled" || selectionState(s).conflict);
  const history = all.filter(s => !active.includes(s));
  const [target, setTarget] = useState(() => active.length > 1 ? "" : active[0]?.id ?? "new");
  const session = all.find(s => s.id === target);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState(""), [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null), alert = useRef<HTMLParagraphElement>(null);
  const data = directory();
  const { phase, caughtUp, paused } = view.settings;
  const offline = !navigator.onLine || serviceOffline;
  const stale = offline || auth !== "signed-in" || !caughtUp || phase !== "ready" || paused;
  useEffect(() => { heading.current?.focus(); }, [target]);
  useEffect(() => { if (error) alert.current?.focus(); }, [error]);

  async function run(action: () => Promise<void>, message = "") {
    if (working) return;
    setWorking(true); setNotice(""); setError("");
    try { await action(); setNotice(message); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to save this change. Please try again."); }
    finally { setWorking(false); }
  }
  const planner: Planner = { ...data, ...location, working, run };
  function open(id: string) {
    setTarget(id); setError(""); setNotice("");
  }
  function choice(s: Selection) {
    return <button key={s.id} aria-pressed={target === s.id} disabled={working} onClick={() => open(s.id)}>
      <strong>{sessionTitle(s)}{s.id === dinner?.outing?.selectionId && " · Current plan"}</strong>
      <span>{names(s.participants)}</span>
      <small>{new Date(s.createdAt).toLocaleString()} · {s.id.slice(0, 8)}</small>
    </button>;
  }
  return <section className="dinner-planner" aria-labelledby="planner-title">
    <header className="dp-row">
      <div>
        <h2 ref={heading} tabIndex={-1} id="planner-title">Plan dinner out</h2>
        <time dateTime={date}>{localDate(date).toLocaleDateString("en-US", { dateStyle: "full" })}</time>
      </div>
      <div className="dp-actions"><button onClick={onClose}>Back to calendar</button>
        <button onClick={onRestaurants}>Manage restaurants</button></div>
    </header>
    <HouseholdWarning />
    {stale && <p className="dp-help">{offline ? "Offline" : paused ? "Sync paused" : "Sync incomplete"} · Using the data on this device. Other household changes may be missing.</p>}
    {dinner && <ExistingPlan date={date} dinner={dinner} planner={planner} startNew={() => { open("new"); heading.current?.focus(); }} />}
    {plan?.conflict ? <p role="alert">Dinner plan conflict. Compare both plans in Advanced sync settings.</p> :
      (!!plan?.queue.length || plan?.deferred) && <p className="dp-help">Dinner plan changes pending sync</p>}
    {(active.length > 1 || (active.length === 1 && active[0] !== session)) && <section>
      <h3>Selections for this date</h3>
      <p className="dp-help">Open a selection to continue or cancel it. Only the current dinner plan determines where you’re going.</p>
      <div className="dp-options">{active.map(choice)}</div>
    </section>}
    {!!history.length && <details><summary>Cancelled selections ({history.length})</summary>
      <div className="dp-options">{history.map(choice)}</div></details>}
    {working && <p role="status">Saving…</p>}
    {error && <p ref={alert} tabIndex={-1} role="alert" className="dp-warning">{error}</p>}
    {notice && <p role="status" className="dp-feedback">{notice}</p>}
    {target !== "new" && (!session || dinner?.outing?.selectionId === target || session.status === "cancelled") &&
      <button className="dp-new" disabled={working} onClick={() => open("new")}>New selection</button>}
    {target === "new" ? <NewSelection date={date} planner={planner} onCreated={s => open(s.id)} /> :
      session ? <Session key={session.id} session={session} planner={planner} dinner={dinner ?? null} /> :
        !active.length && <p>This selection is no longer available on this device.</p>}
  </section>;
}

function NewSelection({ date, planner, onCreated }: { date: string; planner: Planner; onCreated: (s: Selection) => void }) {
  const members = household();
  const [manualGroup, setManualGroup] = useState<string[]>();
  const chosen = manualGroup ?? members.map(m => m.id).filter(id => attendance(date, id) === "Available");
  const [confirmed, setConfirmed] = useState(false);
  const selected = members.filter(m => chosen.includes(m.id)).map(m => m.id);
  const warnings = selected.filter(id => attendance(date, id) !== "Available");
  if (confirmed && chosen.length === selected.length) {
    return <Shortlist participants={selected} planner={planner} edit={() => setConfirmed(false)}
      start={(candidates, method) => planner.run(async () => onCreated(await createSelection(date, selected, candidates, method)))} />;
  }
  return <section className="dp-panel">
    <h3>Who’s coming?</h3>
    {!members.length ? <p>Add a Person label to your Calendar and match it to a household member in Advanced sync settings.</p> : <>
      <p className="dp-help">Only explicit Available replies are preselected. Changes here leave Dinner Roll Call untouched.</p>
      {confirmed && <p role="alert">The roster changed. Please confirm the participants again.</p>}
      <div className="dp-members">{members.map(({ id, displayName }) => <label key={id} className="dp-check">
        <input type="checkbox" checked={selected.includes(id)} aria-label={"Include " + displayName}
          onChange={() => { setConfirmed(false); setManualGroup(toggle(selected, id)); }} />
        <span><strong>{displayName}</strong><span>{attendance(date, id) ?? "Available (default) · No reply"}</span></span>
      </label>)}</div>
      {!!warnings.length && <p className="dp-warning" role="status">Check with {names(warnings)} before including them. They haven’t confirmed availability.</p>}
      <div className="dp-actions">
        <button className="dp-primary" disabled={!selected.length} onClick={() => { setManualGroup(selected); setConfirmed(true); }}>Confirm participants</button>
        <span className="dp-help">{selected.length ? selected.length + " participating" : "Choose at least one person."}</span>
      </div>
    </>}
  </section>;
}

function CandidateDetails({ place, participants, planner }: { place: Place; participants: string[]; planner: Planner }) {
  const fans = participants.filter(id => planner.preferences.get(place.id + ":" + id) === "likes");
  return <>
    <PlaceDetails place={place} distance={distanceMiles(planner.origin, place.coordinates)} />
    <p className="dp-help">{fans.length ? "Particularly liked by " + names(fans) : "No participant marked “Particularly likes”."}</p>
  </>;
}

function Shortlist({ participants, planner, edit, start }: {
  participants: string[]; planner: Planner; edit: () => void;
  start: (candidates: Restaurant[], method: Selection["method"]) => void;
}) {
  const [excluded, setExcluded] = useState<string[]>([]);
  const [sort, setSort] = useState<"name" | "distance">("name");
  const [search, setSearch] = useState("");
  const { restaurants, preferences, origin, working } = planner;
  const considered = restaurants.map(r => ({ r, reasons: exclusionReasons(r, participants, preferences, memberName) }));
  const eligible = considered.filter(item => !item.reasons.length).map(item => item.r);
  const ineligible = considered.filter(item => item.reasons.length);
  const removed = eligible.filter(r => excluded.includes(r.id));
  const list = filterDirectory(eligible.filter(r => !excluded.includes(r.id)), participants, preferences, origin, { sort })
    .map(item => item.restaurant);
  const shown = filterDirectory(list, participants, preferences, origin, { sort, search });
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return <section>
    <div className="dp-row">
      <div><h3 tabIndex={-1} ref={heading}>Shortlist ({list.length})</h3><p>{names(participants)}</p></div>
      <div className="dp-actions">
        {list.length > 4 && <a href="#selection-method">Skip to decision methods</a>}
        <button disabled={working} onClick={edit}>Edit participants</button>
      </div>
    </div>
    {eligible.length ? <>
      <p className="dp-help">Everyone is willing to eat at these places. Exclusions apply only to this selection.</p>
      {planner.controls}
      <div className="dp-tools">
        <label>Find on shortlist<input type="search" value={search} onChange={e => setSearch(e.target.value)} /></label>
        <label>Sort by<select value={sort} onChange={e => setSort(e.target.value === "name" ? "name" : "distance")}>
          <option value="name">Restaurant name</option><option value="distance">Straight-line distance</option>
        </select></label>
      </div>
      {shown.length !== list.length && <p role="status">Showing {shown.length} of {list.length}. Search keeps all {list.length} on your shortlist.</p>}
      <ul className="dp-grid">{shown.map(({ restaurant: r }) => <li key={r.id}>
        <CandidateDetails place={r} participants={participants} planner={planner} />
        <button aria-label={"Exclude " + placeName(r)} disabled={working} onClick={() => setExcluded([...excluded, r.id])}>Exclude</button>
      </li>)}</ul>
      {!!removed.length && <section className="dp-panel">
        <h4>Excluded for this selection ({removed.length})</h4>
        {removed.map(r => <div key={r.id} className="dp-row"><span>{placeName(r)}</span>
          <button aria-label={"Restore " + placeName(r)} disabled={working} onClick={() => setExcluded(toggle(excluded, r.id))}>Restore</button>
        </div>)}
      </section>}
    </> : <p className="dp-warning">No restaurants work for everyone yet. Edit participants or use Manage restaurants to add places and update preferences.</p>}
    {!!ineligible.length && <details><summary>Not eligible ({ineligible.length})</summary>
      <ul>{ineligible.map(({ r, reasons }) => <li key={r.id}><strong>{placeName(r)}</strong> · {reasons.join(" · ")}</li>)}</ul>
    </details>}
    <section className="dp-panel" id="selection-method" tabIndex={-1}>
      <h4>How will you decide?</h4>
      <p className="dp-help">{list.length
        ? "Starting a selection fixes this group and shortlist. You’ll review your choice before saving dinner."
        : "Include at least one restaurant to continue."}</p>
      <div className="dp-actions">
        <button className="dp-primary" disabled={working || !list.length} onClick={() => start(list, "poll")}>Start poll</button>
        <button disabled={working || !list.length} onClick={() => start(list, "random")}>Randomize order</button>
        <button disabled={working || !list.length} onClick={() => start(list, "direct")}>Choose directly</button>
      </div>
    </section>
  </section>;
}

function Session({ session: s, planner, dinner }: { session: Selection; planner: Planner; dinner: Dinner | null }) {
  const [proposed, setProposed] = useState<Place>();
  const { pending, conflict, canFinalize } = selectionState(s);
  const { run, working } = planner;
  const current = dinner?.outing?.selectionId === s.id;
  const finished = current || s.status === "cancelled";
  const poll = s.method === "poll";
  const ordered = s.method === "random" ? s.order.map(id => s.candidates.find(r => r.id === id)!) : s.candidates;
  const mayChoose = !finished && (!poll || s.status === "closed") && !conflict && canFinalize;
  const header = useRef<HTMLHeadingElement>(null);
  useEffect(() => { header.current?.focus(); }, [proposed]);
  function card(place: Place, index: number) {
    const restaurant = planner.restaurants.find(r => r.id === place.id);
    const reasons = exclusionReasons(restaurant, s.participants, planner.preferences, memberName);
    return <>
      {s.method === "random" && <span className="dp-rank">{index + 1}</span>}
      <CandidateDetails place={place} participants={s.participants} planner={planner} />
      {!finished && restaurant && !same(placeOf(restaurant), place) &&
        <p className="dp-help">Listing changed. The plan will use the latest details for {placeName(restaurant)}.</p>}
      {!finished && !!reasons.length && <p className="dp-warning">No longer eligible · {reasons.join(" · ")}</p>}
      {mayChoose && <button aria-label={"Choose " + placeName(place)} disabled={working || !!reasons.length}
        onClick={() => setProposed(place)}>Choose</button>}
    </>;
  }
  return <section>
    <div className="dp-row">
      <div>
        <h3 tabIndex={-1} ref={header}>{sessionTitle(s)}</h3>
        <p className="dp-help">Started {new Date(s.createdAt).toLocaleString()} · {s.id.slice(0, 8)}</p>
      </div>
      {!conflict && <span className="dp-badge" role="status">{pending ? "Pending sync" : "Selection synced"}</span>}
    </div>
    {(!poll || proposed) && <p><strong>Participants</strong> · {names(s.participants)}</p>}
    {conflict && <p role="alert" className="dp-warning">{conflict} Review this selection in Advanced sync settings. Showing this device’s copy.</p>}
    {current && <p className="dp-help">This selection is linked to your dinner. Start a new selection to replace it. If you replace or remove dinner, you can use this selection again.</p>}
    {proposed && !finished ?
      <ReviewDinner proposed={proposed} session={s} planner={planner} dinner={dinner}
        canSave={mayChoose} back={() => setProposed(undefined)} /> :
      <>
        {planner.controls}
        {poll ? <Poll session={s} planner={planner} card={card} current={current} /> : <>
          {!finished && <div className="dp-row">
            <p className="dp-help">Choose any restaurant to review it before saving dinner.</p>
            {s.method === "random" && <button disabled={working || !!conflict} onClick={() =>
              run(() => reshuffle(s), "Order reshuffled. Small lists can repeat.")}>Reshuffle</button>}
          </div>}
          <ol className="dp-grid">{ordered.map((place, i) => <li key={place.id}>{card(place, i)}</li>)}</ol>
        </>}
        {!finished && !conflict && <div className="dp-row dp-end">
          <p className="dp-help">To change participants or restaurants, cancel and start a new selection.</p>
          <button disabled={working || (poll && s.status === "closed" && pending)} onClick={() => {
            if (window.confirm("Cancel this selection? Its history stays available. Your dinner plan won’t change.")) {
              run(() => cancelSelection(s));
            }
          }}>Cancel selection</button>
        </div>}
      </>}
  </section>;
}

function Poll({ session: s, planner, card, current }: {
  session: Selection; planner: Planner; card: (place: Place, index: number) => React.ReactNode; current: boolean;
}) {
  const members = household();
  const [memberId, setMember] = useState(actingMember);
  const [draft, setDraft] = useState<{ original?: string[]; choices: string[] }>();
  const { pending, conflict, canClose } = selectionState(s);
  const { working, run } = planner;
  const voter = members.find(m => m.id === memberId);
  const open = !current && s.status === "open" && !conflict;
  const canVote = open && voter && s.participants.includes(voter.id);
  const ballot = s.ballots[memberId];
  const stale = !!draft && !same(draft.original, ballot);
  const choices = draft?.choices ?? ballot ?? [];
  const { submitted, totals, leaders } = results(s);
  const missing = s.participants.filter(id => !s.ballots[id]);
  const closed = s.status === "closed" && !pending && !conflict;
  function identify(id: string) {
    if (draft && !window.confirm("Switch household member and discard your unsubmitted edits?")) return;
    run(async () => { setActingMember(id); setMember(id); setDraft(undefined); });
  }
  function submit(approvals: string[] | null) {
    run(async () => {
      await vote(s, approvals, memberId);
      setDraft(undefined);
    }, approvals === null ? "Ballot withdrawn." : approvals.length ? "Ballot saved on this device." : "Abstention saved on this device.");
  }
  function close() {
    const warning = missing.length ? "Still waiting for " + names(missing) + " to vote. " : "";
    if (window.confirm(warning + "Close this poll and freeze the votes? You’ll choose the restaurant separately.")) {
      run(() => closePoll(s));
    }
  }
  return <>
    <section className="dp-panel dp-poll">
      <div className="dp-results">
        <h4>{closed ? "Final results" : open ? "Live results" : "Recorded votes"} · {submitted} of {s.participants.length} responded</h4>
        <ul className="dp-voters" aria-label="Poll participants">{s.participants.map(id => <li key={id}>
          <strong>{memberName(id)}</strong> · {s.ballots[id] ? s.ballots[id].length ? "Voted" : "Abstained" : "No ballot"}
        </li>)}</ul>
        {!leaders.length && <p>{submitted ? "No approvals. All submitted ballots are abstentions." : "No ballots submitted."}</p>}
        {closed && !current && <p>Choose any restaurant to review it before saving dinner.</p>}
        {s.status === "closed" && pending && !conflict && <p role="status">Waiting for sync to confirm closure. Results may still change.</p>}
      </div>
      {open && <div className="dp-identity">
        {voter ? <div className="dp-row">
          <strong>On this device · {voter.displayName}</strong>
          <button disabled={working} onClick={() => identify("")}>Switch member</button>
        </div> : <label>I am
          <select aria-label="I am" value="" disabled={working} onChange={e => identify(e.target.value)}>
            <option value="">Select yourself on this device</option>
            {members.map(m => <option key={m.id} value={m.id}>{m.displayName}</option>)}
          </select>
        </label>}
        <p className="dp-help">The household shares a sign-in. This device setting relies on trust.</p>
        {voter && !canVote && <p>Only participants in this poll can vote.</p>}
      </div>}
    </section>
    {canVote && <div>
      <h4>Your ballot · {voter.displayName}</h4>
      <p className="dp-help">Approve as many places as you like, then submit your ballot. Preferences don’t cast votes.</p>
    </div>}
    {draft && !open && <p role="alert">Voting stopped before you submitted your edits.</p>}
    {stale && open && <div className="dp-warning" role="alert">Your ballot changed on another device.
      <button onClick={() => setDraft(undefined)}>Load current ballot</button></div>}
    <ul className="dp-grid">{s.candidates.map((place, i) => <li key={place.id}>
      <div className="dp-score">
        <strong>{totals[place.id]} {totals[place.id] === 1 ? "approval" : "approvals"}</strong>
        {leaders.includes(place.id) && <span className="dp-badge">{leaders.length > 1 ? "Tied leader" : "Leader"}</span>}
      </div>
      {card(place, i)}
      {canVote && <label className="dp-check">
        <input type="checkbox" disabled={working || stale} checked={choices.includes(place.id)}
          aria-label={"Approve " + placeName(place)} onChange={() => {
            const next = toggle(choices, place.id);
            const unchanged = next.length === (ballot?.length ?? 0) && next.every(id => ballot.includes(id));
            setDraft(unchanged ? undefined : { original: ballot, choices: next });
          }} /> Approve
      </label>}
    </li>)}</ul>
    {canVote && <div className="dp-actions">
      <button className="dp-primary" disabled={working || stale || !draft || !choices.length}
        onClick={() => submit(choices)}>{ballot ? "Update ballot" : "Submit ballot"}</button>
      <button disabled={working || stale || ballot?.length === 0} onClick={() => submit([])}>Abstain</button>
      {ballot && <button disabled={working || stale} onClick={() => submit(null)}>Withdraw ballot</button>}
      {draft && <button disabled={working} onClick={() => setDraft(undefined)}>Discard edits</button>}
    </div>}
    {open && <div className="dp-row dp-end">
      <div><strong>Ready to close?</strong>
        <p className="dp-help">{draft ? "Submit or discard your edits first." :
          !canClose ? "Sync this poll online before closing." : "Closing freezes the results for everyone."}</p>
      </div>
      <button disabled={working || !!draft || !canClose} onClick={close}>Close poll</button>
    </div>}
  </>;
}

function ReviewDinner({ proposed, session: s, planner, dinner, canSave, back }: {
  proposed: Place; session: Selection; planner: Planner; dinner: Dinner | null; canSave: boolean; back: () => void;
}) {
  const [original] = useState(dinner);
  const [notes, setNotes] = useState(dinner?.notes ?? "");
  // A previous "Synced" badge alone doesn't confirm what we are reviewing now.
  const { lastConfirmed, caughtUp, paused, phase, error } = view.settings;
  const [baseline, setBaseline] = useState(lastConfirmed);
  const [checking, setChecking] = useState(false);
  const unavailable = !navigator.onLine ? "Offline" : paused ? "Sync paused" : auth !== "signed-in" ? "Sign in to sync" :
    phase !== "ready" ? "Finish connecting Calendar" : "";
  const incomplete = unavailable || (serviceOffline || error || message ? "Couldn’t complete sync" :
    !caughtUp ? "Sync incomplete" : "");
  // Reconnecting must not revive a check from before the interruption.
  useEffect(() => { if (incomplete) setBaseline(lastConfirmed); }, [incomplete, lastConfirmed]);
  const verified = !checking && !incomplete && lastConfirmed !== undefined && lastConfirmed !== baseline;
  async function refresh() {
    setBaseline(lastConfirmed);
    setChecking(true);
    try { await sync(true); }
    finally { setChecking(false); }
  }
  const restaurant = planner.restaurants.find(r => r.id === proposed.id);
  const reasons = exclusionReasons(restaurant, s.participants, planner.preferences, memberName);
  const unresolved = [keyOf("restaurant", proposed.id),
    ...s.participants.map(id => keyOf("restaurant-preference", proposed.id + ":" + id))].some(key => {
    const row = view.rows.get(key);
    return row?.conflict || row?.hold;
  });
  const changed = !same(original, dinner);
  const groceries = original?.ingredients.length
    ? "These ingredients will leave this dinner. In a fully loaded week, checks clear for items no other dinner uses." : "";
  const conflict = view.rows.get(keyOf("dinner-plan", s.date))?.conflict;
  function save() {
    if (!restaurant) return;
    if (original && !window.confirm("Replace " + original.name + " with " + placeName(restaurant) + " for " + s.date +
      "? " + groceries + " The previous plan and checks will remain in the recovery backup.")) return;
    planner.run(async () => {
      await saveOuting(s, restaurant, notes, original, !!original);
      back();
    }, "Dinner plan saved for " + s.date + ".");
  }
  return <section className="dp-panel">
    <h3>Review proposed dinner for <time dateTime={s.date}>{s.date}</time></h3>
    {planner.controls}
    {restaurant && !same(placeOf(restaurant), proposed) && <p role="status">The listing changed since this selection started. Review the current details below.</p>}
    <PlaceDetails place={restaurant ?? proposed} distance={distanceMiles(planner.origin, restaurant?.coordinates)} />
    <div className={"dp-row dp-review " + (verified ? "dp-feedback" : "dp-warning")}>
      <div role="status">
        {checking ? <strong>Syncing and checking eligibility…</strong> : verified ? <>
          <strong>Eligibility checked against household sync</strong> · {new Date(lastConfirmed).toLocaleString()}
          <p>Later changes and unsent preferences on other devices may still be missing.</p>
        </> : <>
          <strong>Local eligibility only</strong>{incomplete && " · " + incomplete}
          <p>Other devices may have newer preferences. Saving uses the information on this device.</p>
          {lastConfirmed && <p>Last completed sync · {new Date(lastConfirmed).toLocaleString()}</p>}
        </>}
      </div>
      <button disabled={checking || planner.working || !!unavailable} onClick={refresh}>Sync and review</button>
    </div>
    {unresolved ? <p role="alert" className="dp-warning">Review this restaurant or its preferences in Advanced sync settings before saving.</p> :
      reasons.length ? <p role="alert" className="dp-warning">{reasons.join(" · ")}. Choose another restaurant.</p> :
      changed ? <p role="alert" className="dp-warning">The dinner plan changed. Go back and review it before replacing it.</p> : <>
        {original && <p className="dp-warning">Saving will replace {original.name}. {groceries} The previous plan and checks will remain in the recovery backup.</p>}
        <label className="dp-notes">Dinner notes<textarea rows={3} value={notes} onChange={e => setNotes(e.target.value)} /></label>
      </>}
    <div className="dp-actions">
      <button className="dp-primary" disabled={checking || planner.working || !canSave || !!conflict || !!unresolved || !!reasons.length || changed} onClick={save}>Save dinner plan</button>
      <button disabled={checking || planner.working} onClick={back}>Back to choices</button>
    </div>
  </section>;
}
