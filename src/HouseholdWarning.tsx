import { session } from "./sync/api";
import { household, rosterIssues } from "./sync/household";
import { same, type Person } from "./sync/model";

const guidance = {
  unmatched: "Choose a directory Person in Match Calendar people.",
  conflict: "Review the label in Conflicting entries.",
  held: "Check Records needing review before matching this label.",
  missing: "Sync to refresh the missing directory Person.",
  archived: "The directory Person is archived. Restore them in the household directory to include them.",
  inconsistent: "The saved match and label link disagree. Check the recovered label and sync settings.",
};

function openSettings(target: string) {
  const panel = document.querySelector<HTMLDetailsElement>("#sync-settings");
  if (!panel) return;
  panel.open = true;
  const section = session && target ? document.getElementById(target) : null;
  if (section instanceof HTMLDetailsElement) section.open = true;
  const focus = section instanceof HTMLDetailsElement ? section.querySelector("summary") : section ?? panel.querySelector("summary");
  focus?.focus();
  focus?.scrollIntoView({ block: "start" });
}

export function HouseholdWarning({ editorPeople }: { editorPeople?: Person[] }) {
  const issues = rosterIssues();
  const changed = editorPeople && !same(editorPeople, household());
  if (!issues.length && !changed) return null;
  const reasons = new Set(issues.map(item => item.reason));
  const target = reasons.has("unmatched") ? "sync-matches" : reasons.has("conflict") ? "sync-conflicts" : reasons.has("held") ? "sync-held" : "";
  return <div className="household-warning" role="status">
    {changed && <p>The roster changed while you were editing. Reopen the editor to see the latest people.</p>}
    {!!issues.length && <>
      <strong>Some Calendar labels are outside the restaurant roster</strong>
      <p>Preferences, filters and new dinner groups use only matched, active people.</p>
      <ul>{issues.map(item => <li key={item.id}>
        <strong>{item.name}</strong>{" — "}{guidance[item.reason]}
      </li>)}</ul>
      {editorPeople ? <p>Open Advanced sync settings after closing this editor.</p> :
        <button type="button" onClick={() => openSettings(target)}>Open Advanced sync settings</button>}
      {!session && <p>Sign in to match people.</p>}
    </>}
  </div>;
}
