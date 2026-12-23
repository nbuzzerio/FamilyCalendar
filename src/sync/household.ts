import { view, type View } from "./database";
import { keyOf, object, type Person, type Row } from "./model";

function issue(row: Row, id: string | undefined, person: Person | undefined) {
  if (row.hold) return "held";
  if (row.conflict) return "conflict";
  if (!id) return "unmatched";
  if (!person) return "missing";
  if (person.archived) return "archived";
  const links = row.people.filter(p => p.role === "label-person");
  if (links.length !== 1 || links[0].personId !== id) return "inconsistent";
}

// Start with labels here so a missing match cannot hide the label that needs attention.
export function rosterIssues(v: View = view) {
  const mappings = new Map(v.settings.mappings);
  const issues: { id: string; name: string; reason: NonNullable<ReturnType<typeof issue>> }[] = [];
  const names = new Set<string>(), repeated = new Set<string>();
  for (const row of v.rows.values()) {
    if (row.kind !== "label") continue;
    const label = row.value?.kind === "Person" ? row.value : row.conflict ? row.server?.value : undefined;
    if (!object(label) || label.kind !== "Person") continue;
    const name = String(label.name ?? row.id);
    if (names.has(name)) repeated.add(name);
    names.add(name);
    const id = mappings.get(row.id);
    const reason = issue(row, id, v.settings.people.find(p => p.id === id));
    if (reason) issues.push({ id: row.id, name, reason });
  }
  return issues.map(item => repeated.has(item.name) ? { ...item, name: item.name + " · " + item.id } : item);
}

// Multiple Calendar labels can represent a single directory Person.
export function household(v: View = view, includeUnconfirmed = false): Person[] {
  const aliases = new Map<string, Set<string>>();
  for (const [label, id] of v.settings.mappings) {
    const row = v.rows.get(keyOf("label", label));
    if (row?.value?.kind !== "Person") continue;
    if (!includeUnconfirmed && issue(row, id, v.settings.people.find(p => p.id === id))) continue;
    const names = aliases.get(id) ?? new Set<string>();
    names.add(String(row.value.name));
    aliases.set(id, names);
  }
  const people = v.settings.people.filter(p => !p.archived && aliases.has(p.id)).map(p => {
    const alias = [...aliases.get(p.id)!].sort().join(" / ");
    return { ...p, displayName: alias === p.displayName ? p.displayName : `${alias} (${p.displayName})` };
  });
  return people.map(p => people.some(q => q.id !== p.id && q.displayName === p.displayName)
    ? { ...p, displayName: p.displayName + " · " + p.id.slice(0, 8) } : p)
    .sort((a,b) => a.displayName.localeCompare(b.displayName));
}
