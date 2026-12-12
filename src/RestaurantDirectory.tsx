import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  addressNeedsReview, anotherLocation, filterDirectory, isExternalUrl, isWilling, mapLink,
  parsePoint, placeName, pointText, possibleDuplicates, preferenceLabels, requestLocation,
  type DirectoryFilters, type Place, type Point, type Preference, type Restaurant,
} from "./restaurants";
import { directory, homeLocation, saveHome, saveRestaurant } from "./sync/restaurants";
import { HouseholdWarning } from "./HouseholdWarning";
import { household } from "./sync/household";
import { view } from "./sync/database";
import type { Person } from "./sync/model";
import "./restaurants.css";

const commonCuisines = ["American", "Chinese", "Greek", "Indian", "Italian", "Japanese", "Mexican", "Thai", "Vietnamese"];
const commonCategories = ["Café", "Casual dining", "Diner", "Fast casual", "Fast food", "Fine dining", "Food truck", "Takeout"];
const preferenceOptions = Object.entries(preferenceLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>);
function unique(values: string[]) {
  return [...new Map(values.map(v => v.trim()).filter(Boolean).map(v => [v.toLowerCase(), v])).values()];
}
function message(error: unknown) {
  return error instanceof Error ? error.message : "Unable to save. Check browser storage and try again.";
}

export function useOrigin() {
  const home = homeLocation();
  const [device, setDevice] = useState<Point>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  async function locate() {
    const token = ++sequence.current;
    setPending(true); setError("");
    try {
      const point = await requestLocation(window.isSecureContext, navigator.geolocation);
      if (token === sequence.current) setDevice(point);
    } catch (error) {
      if (token === sequence.current) setError(message(error));
    } finally {
      if (token === sequence.current) setPending(false);
    }
  }
  function reset() {
    sequence.current++;
    setDevice(undefined); setPending(false); setError("");
  }
  const controls = <div className="distance-controls">
    <span role="status">Straight-line miles from <strong>{device ? "current location" : home ? "home" : "home (unset)"}</strong></span>
    {(home || device || pending || error) && <button type="button" onClick={reset} aria-pressed={!device}>Use home</button>}
    <button type="button" disabled={pending} aria-pressed={!!device} onClick={locate}>
      {pending ? "Locating…" : device ? "Refresh current location" : "Use current location"}
    </button>
    {error && <span role="alert">{error}</span>}
    {device && <small>Restaurants and Dinner Planner use this reading until you reload or choose Use home. Refresh if you move.</small>}
  </div>;
  return { controls, origin: device ?? home };
}

function External({ url, children }: { url?: string; children: ReactNode }) {
  return isExternalUrl(url) ? <a href={url} rel="noopener noreferrer" target="_blank">{children}</a> : null;
}
export function PlaceLinks({ place }: { place: Place }) {
  const destination = pointText(place.coordinates) || place.address || placeName(place);
  return <div className="place-links">
    <External url={place.menu}>Menu</External><External url={place.website}>Website</External>
    <External url={mapLink("dir", destination)}>Directions</External>
  </div>;
}
export function PlaceDetails({ place, distance }: { place: Place; distance?: number }) {
  const traits = [...place.cuisines, place.category].filter(Boolean).join(" · ");
  return <div className="place-details">
    <h4>{place.name}{place.branch && <> · {place.branch}</>}</h4>
    {(place.address || place.coordinates) && <p>{place.address || pointText(place.coordinates)}</p>}
    {traits && <p>{traits}</p>}
    <span className="place-distance">{distance === undefined ? "Straight-line distance unknown" :
      (distance > 0 && distance < .05 ? "< 0.1" : distance.toFixed(1)) + " mi straight-line"}</span>
    <PlaceLinks place={place}/>
  </div>;
}

type EditorActions = { cancel: () => void; done: (notice: string) => void };
function EditorDialog({ title, cancel, children }: { title: string; cancel: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog className="restaurant-dialog" aria-labelledby="restaurant-editor-title" ref={ref} onCancel={cancel}>
    <h3 id="restaurant-editor-title">{title}</h3>{children}
  </dialog>;
}
function HomeEditor({ home, cancel, done }: EditorActions & { home?: Point }) {
  const [original] = useState(home);
  const [text, setText] = useState(pointText(home));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(clear: boolean) {
    setBusy(true);
    try {
      const coordinates = clear ? null : parsePoint(text);
      if (coordinates === undefined) throw Error("Paste a coordinate pair to set your home.");
      await saveHome(original, coordinates);
      done(clear ? "Home location removed." : "Home saved for household distances.");
    } catch (e) { setBusy(false); setError(message(e)); }
  }
  return <EditorDialog title="Household home" cancel={cancel}>
    <form onSubmit={e => { e.preventDefault(); void save(false); }}>
      <p>Paste latitude, then longitude. Home is shared with your household and included in private backups. Distance calculations stay on this device.</p>
      <label>Home coordinates<input required autoComplete="off" spellCheck={false} placeholder="40.741, -73.989"
        value={text} onChange={e => setText(e.target.value)}/></label>
      {error && <p role="alert">{error}</p>}
      <div className="directory-actions">
        <button className="directory-primary" disabled={busy}>Save home</button>
        <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
        {original && <button type="button" disabled={busy} onClick={() => {
          if (window.confirm("Remove the shared home coordinates?")) void save(true);
        }}>Remove home</button>}
      </div>
    </form>
  </EditorDialog>;
}

function Preferences({ people, preference }: { people: Person[]; preference: (id: string) => Preference }) {
  if (!people.length) return <p>Match Person labels in Advanced sync settings to set household preferences.</p>;
  const names = (test: (value: Preference) => boolean) => people.filter(p => test(preference(p.id))).map(p => p.displayName).join(", ");
  const unwilling = names(p => p === "unwilling"), unknown = names(p => p === "unknown");
  return <dl className="restaurant-preferences">
    <div><dt>Willing</dt><dd>{names(isWilling) || "None yet"}</dd></div>
    <div><dt>Particularly likes</dt><dd>{names(p => p === "likes") || "None yet"}</dd></div>
    {unwilling && <div><dt>Not willing</dt><dd>{unwilling}</dd></div>}
    {unknown && <div><dt>Unknown</dt><dd>{unknown}</dd></div>}
  </dl>;
}

type Edit = { original?: Restaurant; copy?: Restaurant };
function RestaurantEditor({ edit, cancel, done }: EditorActions & { edit: Edit }) {
  const { original, copy } = edit;
  const { restaurants, preferences } = directory();
  // Freeze the editor's baseline. An incoming change must not become our expected old value.
  const [initial] = useState<Restaurant>(() => original ?? (copy ? anotherLocation(copy) :
    { id: crypto.randomUUID(), name: "", archived: false, cuisines: [] }));
  const [people] = useState(() => household());
  const [baseline] = useState(preferences);
  const [input, setInput] = useState(() => ({
    name: initial.name, branch: initial.branch ?? "", address: initial.address ?? "", notes: initial.notes ?? "",
    cuisines: initial.cuisines.join(", "), category: initial.category ?? "", website: initial.website ?? "",
    menu: initial.menu ?? "", coordinates: pointText(initial.coordinates),
  }));
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const prior = (id: string) => baseline.get(initial.id + ":" + id) ?? "unknown";
  const [choices, setChoices] = useState(() => new Map(people.map(p => [p.id, prior(p.id)])));
  const state = (id: string) => choices.get(id) ?? "unknown";
  function field(key: keyof typeof input) {
    return {
      value: input[key],
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        if (key === "address" || key === "coordinates") setVerified(false);
        setInput({ ...input, [key]: e.target.value });
      },
    };
  }
  const cuisines = unique(input.cuisines.split(","));
  const duplicates = possibleDuplicates(restaurants, initial.id, input.name, input.address);
  const lookup = input.address.trim() || [input.name, input.branch].join(" ").trim();
  let coordinates: Point | undefined, coordinateError = "";
  try { coordinates = parsePoint(input.coordinates); }
  catch (e) { coordinateError = message(e); }
  const stale = addressNeedsReview(original, input.address, coordinates);
  async function save() {
    setBusy(true);
    try {
      if (!input.name.trim()) throw Error("Enter a restaurant name.");
      if (coordinateError) throw Error(coordinateError);
      const value: Restaurant = { id: initial.id, archived: initial.archived, name: input.name.trim(), cuisines };
      if (coordinates) value.coordinates = coordinates;
      for (const key of ["branch", "address", "category", "menu", "website", "notes"] as const) {
        const text = input[key].trim();
        if (text && (key === "menu" || key === "website") && !isExternalUrl(text)) {
          throw Error("Use an http or https " + key + " URL without spaces or credentials.");
        }
        if (text) value[key] = text;
      }
      await saveRestaurant(original, value, people.map(p => ({ personId: p.id, prior: prior(p.id), next: state(p.id) })), verified);
      done(placeName(value) + " saved.");
    } catch (e) { setError(message(e)); setBusy(false); }
  }
  return <EditorDialog title={copy ? "Add another location" : original ? "Edit restaurant" : "Add restaurant"} cancel={cancel}>
    <form onChange={() => setError("")} onSubmit={e => { e.preventDefault(); void save(); }}>
      <div className="restaurant-fields">
        <label>Restaurant name<input required {...field("name")}/></label>
        <label>Branch<input placeholder="Downtown" {...field("branch")}/></label>
        <label className="full-field">Street address, city and postal code<input {...field("address")}/></label>
      </div>
      {!!duplicates.length && <p className="directory-warning">Possible duplicate · {duplicates.map(r =>
        [placeName(r), r.branch && r.address, r.archived && "archived"].filter(Boolean).join(" · ")).join(" / ")}.
        {" "}Check the location. You can save separate branches.</p>}
      <fieldset>
        <legend>Household preferences</legend>
        <HouseholdWarning editorPeople={people} />
        <p className="form-help">Particularly likes counts as willing. Unknown stays out of group choices.</p>
        <div className="restaurant-fields">
          {people.map(p => <label key={p.id}>{p.displayName}
            <select aria-label={"Preference for " + p.displayName} value={state(p.id)}
              onChange={e => setChoices(new Map(choices).set(p.id, e.target.value as Preference))}>{preferenceOptions}</select>
          </label>)}
        </div>
        <div className="directory-actions">
          {copy && !!people.length && <>
            <button type="button" onClick={() => setChoices(new Map(people.map(p =>
              [p.id, baseline.get(copy.id + ":" + p.id) ?? "unknown"])))}>Copy preferences</button>
            <button type="button" onClick={() => setChoices(new Map())}>Reset preferences</button>
          </>}
          {people.length > 1 && people.some(p => state(p.id) === "unknown") && <button type="button" onClick={() => {
            if (window.confirm("Mark all listed people with an unknown preference as willing at this location?")) {
              setChoices(new Map(people.map(p => [p.id, state(p.id) === "unknown" ? "willing" : state(p.id)])));
            }
          }}>Mark unknown as willing</button>}
        </div>
        <Preferences people={people} preference={state}/>
      </fieldset>
      <div className="restaurant-fields">
        <label>Cuisines (comma separated)<input {...field("cuisines")}/></label>
        <label>Category<input list="restaurant-categories" {...field("category")}/></label>
        <datalist id="restaurant-categories">
          {unique([...commonCategories, ...restaurants.map(r => r.category || "")]).map(c => <option key={c}>{c}</option>)}
        </datalist>
        <details className="full-field"><summary>Choose cuisines</summary><div className="directory-actions">
          {unique([...commonCuisines, ...restaurants.flatMap(r => r.cuisines)]).map(cuisine => {
            const other = cuisines.filter(c => c.toLowerCase() !== cuisine.toLowerCase());
            const selected = other.length !== cuisines.length;
            return <button type="button" key={cuisine} aria-pressed={selected} onClick={() =>
              setInput({ ...input, cuisines: (selected ? other : [...other, cuisine]).join(", ") })}>{cuisine}</button>;
          })}
        </div></details>
        <label>Website URL<input type="url" placeholder="https://" {...field("website")}/></label>
        <label>Menu URL<input type="url" placeholder="https://" {...field("menu")}/></label>
      </div>
      <label>Restaurant coordinates<input placeholder="40.741, -73.989" spellCheck={false} {...field("coordinates")}/></label>
      <p className="form-help">Paste latitude, then longitude. {lookup &&
        <External url={mapLink("search", lookup)}>Look up in Google Maps</External>}</p>
      {stale && <div className="directory-warning">
        The address changed. Replace, clear or verify these coordinates.
        <label><input type="checkbox" checked={verified} onChange={e => setVerified(e.target.checked)}/> I verified these coordinates for this address</label>
        <button type="button" onClick={() => { setVerified(false); setInput({ ...input, coordinates: "" }); }}>Clear coordinates</button>
      </div>}
      <label>Notes<textarea rows={3} {...field("notes")}/></label>
      <div className="restaurant-footer">
        {error && <p role="alert">{error}</p>}
        <div className="directory-actions">
          <button className="directory-primary" disabled={busy}>Save restaurant</button>
          <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
        </div>
      </div>
    </form>
  </EditorDialog>;
}

export function Restaurants({ location }: { location: ReturnType<typeof useOrigin> }) {
  const { restaurants, preferences, home } = directory();
  const people = household();
  const { origin, controls } = location;
  const [edit, setEdit] = useState<Edit>();
  const [editingHome, setEditingHome] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [filters, setFilters] = useState<DirectoryFilters>({});
  const [radius, setRadius] = useState("");
  const radiusInvalid = !!radius && (!Number.isFinite(Number(radius)) || Number(radius) < 0);
  const person = people.find(p => p.id === filters.person)?.id;
  const matches = filterDirectory(restaurants, people.map(p => p.id), preferences, origin, {
    ...filters, person, radius: radius && !radiusInvalid ? Number(radius) : undefined,
  });
  const cuisines = unique(restaurants.flatMap(r => r.cuisines)).sort();
  const categories = unique(restaurants.map(r => r.category ?? "")).sort();
  const activeFilters = [filters.preference, filters.cuisine, filters.category, radius].filter(Boolean).length;
  function cancel() { setEdit(undefined); setEditingHome(false); }
  function done(text: string) { setNotice(text); setError(""); cancel(); }
  function changeStatus(r: Restaurant) {
    void saveRestaurant(r, { ...r, archived: !r.archived }).then(() =>
      done(placeName(r) + (r.archived ? " restored." : " archived. Restore it under Archived.")),
    e => { setNotice(""); setError(message(e)); });
  }
  return <section className="restaurants" aria-labelledby="restaurants-title">
    <header>
      <h2 id="restaurants-title">Restaurants</h2>
      <div className="directory-actions">
        <button className="directory-primary" onClick={() => setEdit({})}>Add restaurant</button>
        <button onClick={() => setEditingHome(true)}>{home ? "Edit home" : "Set home"}</button>
      </div>
    </header>
    <HouseholdWarning />
    {edit && <RestaurantEditor edit={edit} cancel={cancel} done={done}/>}
    {editingHome && <HomeEditor home={home} cancel={cancel} done={done}/>}
    {controls}
    {view.rows.get("restaurant-home:home")?.conflict && <p role="alert">Using the home on this device. Review the conflict in Advanced sync settings.</p>}
    <div className="restaurant-filters">
      <div className="restaurant-fields">
        <label className="restaurant-search">Search restaurants<input type="search" placeholder="Name, location or cuisine"
          value={filters.search ?? ""} onChange={e => setFilters({ ...filters, search: e.target.value })}/></label>
        <label>Status<select value={filters.status ?? "active"} onChange={e =>
          setFilters({ ...filters, status: e.target.value as DirectoryFilters["status"] })}>
          <option value="active">Active</option><option value="archived">Archived</option><option value="all">All locations</option>
        </select></label>
        <label>Sort by<select value={filters.sort ?? "name"} onChange={e =>
          setFilters({ ...filters, sort: e.target.value as DirectoryFilters["sort"] })}>
          <option value="name">Name (A–Z)</option><option value="distance">Distance</option>
        </select></label>
      </div>
      <details><summary>More filters{activeFilters ? " (" + activeFilters + ")" : ""}</summary>
        <div className="restaurant-fields">
          <label>Cuisine<select value={filters.cuisine ?? ""} onChange={e => setFilters({ ...filters, cuisine: e.target.value })}>
            <option value="">All cuisines</option>{cuisines.map(c => <option key={c}>{c}</option>)}
          </select></label>
          <label>Category<select value={filters.category ?? ""} onChange={e => setFilters({ ...filters, category: e.target.value })}>
            <option value="">All categories</option>{categories.map(c => <option key={c}>{c}</option>)}
          </select></label>
          <label>Preference<select value={filters.preference ?? ""} onChange={e =>
            setFilters({ ...filters, preference: e.target.value as DirectoryFilters["preference"] })}>
            <option value="">Any preference</option><option value="everyone">All matched people willing</option>{preferenceOptions}
          </select></label>
          <label>Member<select disabled={!filters.preference || filters.preference === "everyone"}
            value={filters.preference && filters.preference !== "everyone" ? person ?? "" : ""}
            onChange={e => setFilters({ ...filters, person: e.target.value })}>
            <option value="">Any member</option>{people.map(p => <option key={p.id} value={p.id}>{p.displayName}</option>)}
          </select></label>
          <label>Radius (miles)<input type="number" inputMode="decimal" min="0" step="any" placeholder="Any"
            value={radius} aria-invalid={radiusInvalid || undefined} onChange={e => setRadius(e.target.value)}/></label>
        </div>
        <p className="form-help">A radius hides locations without a known straight-line distance. Leave it blank to include them.</p>
        {radiusInvalid && <p role="alert">Use zero or a positive number for the radius.</p>}
      </details>
      <div className="directory-actions">
        <span aria-live="polite">{matches.length === restaurants.length ? matches.length + (matches.length === 1 ? " location" : " locations") :
          matches.length + " of " + restaurants.length + " shown"}</span>
        {(activeFilters > 0 || filters.search || (filters.status && filters.status !== "active")) &&
          <button onClick={() => { setFilters({ sort: filters.sort }); setRadius(""); }}>Reset filters</button>}
      </div>
    </div>
    {!origin && (radius || filters.sort === "distance") && <p>Set home or use current location to calculate distances.</p>}
    <p role="status">{notice}</p>
    {error && <p role="alert">{error}</p>}
    {!restaurants.length ? <p>Add the first restaurant. Each branch can have its own address and household preferences.</p> :
      !matches.length && <p>No locations match. Try a wider radius, another status or fewer filters.</p>}
    <div className="directory-grid">
      {matches.map(({ restaurant: r, distance }) => {
        const conflict = view.rows.get("restaurant:" + r.id)?.conflict ||
          people.some(p => view.rows.get("restaurant-preference:" + r.id + ":" + p.id)?.conflict);
        return <article aria-label={placeName(r)} key={r.id}>
          {r.archived && <strong className="archived-restaurant">Archived</strong>}
          <PlaceDetails place={r} distance={distance}/>
          <Preferences people={people} preference={id => preferences.get(r.id + ":" + id) ?? "unknown"}/>
          {r.notes && <details className="event-notes"><summary>Notes</summary><p>{r.notes}</p></details>}
          {conflict && <p className="directory-warning">Showing this device’s copy. Review conflicting entries in Advanced sync settings.</p>}
          <div className="directory-actions">
            <button onClick={() => setEdit({ original: r })}>Edit</button>
            <button onClick={() => setEdit({ copy: r })}>Add another location</button>
            <button onClick={() => changeStatus(r)}>{r.archived ? "Restore" : "Archive"}</button>
          </div>
        </article>;
      })}
    </div>
  </section>;
}
