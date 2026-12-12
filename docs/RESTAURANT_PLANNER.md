# Restaurant directory and dinner planner

December 12, 2026 · Local qualification · Owner review pending

Each location has its own listing and household preferences. Pick a local calendar date, confirm who is coming, then choose directly, open an approval poll or shuffle the full shortlist. Only **Save dinner plan** records the decision. The same workflow is available from Week, Month, 3 Months, Upcoming events and Dinner Roster.

## Owner QA

For a fresh run from FamilyCalendar in this Windows workspace, use the prepared Calendar-only service build.

```powershell
$env:CALENDAR_TEST_SERVICE_SRC = (Resolve-Path ..\personal-sync-service\.dev\calendar-qualified-22e507\calendar\dist\src).Path
pnpm.cmd dev:restaurants
```

Without the override, the fixture loads `../personal-sync-service/dist/src`, which must be built with the Calendar validators. Both options use the [local browser-test dependencies](CI_CD_DEPLOYMENT.md). Each launch creates a separate SQLite household under ignored `.dev/sync-tests/`, binds to loopback and prints the address, synthetic password and two dates in New York. Stop a foreground run with Ctrl+C. Use `pnpm.cmd dev:sync` for an empty Calendar.

Open the same address in two independent browser profiles, such as regular and private windows. Tabs in one profile share storage and voter identity. In each profile, open **Advanced sync settings**, sign in, **Export backup**, select **Household Calendar**, check consent, **Download for comparison** and **Approve reconciliation**. All four Person labels already have matches.

1. **Restaurants** has two Oak Table locations, a fictional home and three other listings. Compare distances. Optionally request a simulated current location. Navigate through Week to the planner, confirm participants and verify that distances still use the same reading. Refresh there and choose **Use home** from Restaurants. See [map choices and privacy](GEOCODING.md).
2. Today Alex and Sam are Available. Casey is Unknown and Riley is Unavailable. Confirm the two suggested participants. Both Oak Table branches and Pine Noodles qualify. Cedar Café and Market Pizza show Sam’s unknown and unwilling preferences. Tomorrow Casey and Riley have no reply.
3. **Start poll** today in A, sync both profiles and **Review poll** in B. Pick a different **I am** identity in each. Vote, change a vote, abstain or withdraw. To exercise concurrent edits, vote offline in B, vote and sync in A, then reconnect B. Combine independent ballots in **Advanced sync settings → Conflicting entries**. Close the synced poll, choose a location, **Sync and review** and then **Save dinner plan**.
4. Tomorrow, **Randomize order**, compare the order on both profiles and try **Reshuffle**. Decline replacement of Taco night once, then accept. Check the retained notes and removal of Pinto beans from that week’s groceries. Verify Roll Call is unchanged.
5. On a fresh run, **Choose directly** in A and review Oak Table East. Pause sync there. Change Sam to **Not willing** at East in B and sync. Resume in A and **Sync and review**. The updated preference blocks saving. Repeat with West while A is offline. Save in A before reconnecting. Check that both records survive and the planner flags the mismatch.
6. Add a fictional **Person** label. Check its name in Restaurants, the preference editor and the planner. Use the warning to open **Match Calendar people**, create or select a synthetic Person and confirm the match.

## Storage and identity

The existing `family-calendar` namespace, shared Space, household login, People directory and protocol 1 exchange under `/api/v1/` remain in use. All wire values use schema 1. The four new kinds use the same revision, operation ID, outbox, comparison, retry and recovery paths as the original five.

| Kind | Key | Content and concurrency |
| --- | --- | --- |
| `restaurant` | Location UUID | One branch per record, including optional address, links, coordinates, notes, classifications and archive flag. Restoring preserves identity. |
| `restaurant-preference` | `restaurantUUID:personUUID` | One `diner` link and one state per pair. Independent edits have independent revisions. Missing and explicit unknown both fail eligibility. |
| `restaurant-home` | `home` | Shared decimal latitude and longitude, or a cleared value. Home is private household data included in backups. |
| `dinner-selection` | Selection UUID | Local date, timestamps, participant IDs and links, frozen places, method, lifecycle, ballots and order. Distinct IDs retain concurrent same-day sessions. |
| `dinner-plan` | Local date | The existing meal gains an optional `outing` with selection ID, participant IDs and restaurant snapshot. People links identify participants. A restaurant meal has no cook or ingredients. Existing homemade meals keep their original fields. |

The roster uses active Person labels with a confirmed directory UUID. Multiple labels for one Person yield one participant. Renaming or removing labels and archiving People preserve historical UUIDs and preferences. The directory, preference editor and planner name unresolved labels, distinguishing repeated names by ID. The warning leads to the existing mapping, conflict or record review in **Advanced sync settings**. An open editor keeps its draft and indicates when to reopen for a changed roster.

Roll Call distinguishes a missing or cleared reply, displayed as **Available (default)**, from explicit **Available**, **Unavailable** and **Unknown**. There is no separate absence state. Only explicit Available suggests participation. Suggestions follow new matches until the organizer edits or confirms the group. Planning never writes attendance.

Creating a selection snapshots only active locations where everyone is willing or particularly likes the location. The draft exclusions affect that selection alone. A Fisher–Yates permutation is saved on creation or deliberate reshuffle. Results can repeat. The calendar can reopen simultaneous selections by their time, group, method and ID. Cancellation retains the snapshot. A selection linked to the current dinner is shown read-only. If the plan is replaced or removed, a previously used selection can be revisited or cancelled.

Before saving, one IndexedDB transaction checks the reviewed selection, current restaurant, each participant’s preference and existing dinner. Changes or unresolved conflicts block unsafe replacements. Meal notes are prefilled and editable. Replacement archives the prior plan and grocery checks in local recovery evidence. The existing grocery logic clears checks for ingredients removed from their last dinner in a fully loaded week. A partial week retains its checks. Other dinner metadata stays intact. The dated dinner alone records the final choice, so a retry needs no second finalization flag or calendar event. Edited listings and archival leave saved restaurant details intact.

## Voting and synchronization

- **I am** sets the acting Person on this browser. The choice uses a device-specific localStorage key outside Calendar backup keys. Household authentication cannot verify an individual voter. This is a trusted household workflow. Ballots are visible in household records and backups.
- One revisioned selection contains all ballots keyed by participant UUID. Missing means no vote, an empty array means abstained, and a nonempty array holds unique candidate approvals. A tie shows every top scorer. Zero approvals has no leader. Preferences never fill ballots.
- The outbox retains the ballot set before each change. On conflict, compare this base, the device version and the shared version. **Combine independent ballots** preserves nonoverlapping changes, including withdrawals. For competing edits to the same voter, explicitly choose the device or shared ballots for the affected voters. Both choices keep all uncontested edits. A changed comparison must be reviewed again.
- Closing requires a signed-in online device, an acknowledged poll and no pending edits to it. A confirmation warns about outstanding voters. The immutable operation carries the reviewed service revision. Until acknowledgement the UI shows closure pending and disables finalization. Retries repeat the original operation ID and base revision. A newer vote requires loading the shared selection and closing again. Late votes cannot reopen a closed poll.
- The service validates People associations, statuses, ballot and candidate references and permutations. After comparing revisions, it rejects mutations to dates, methods, creation times, participants and candidate snapshots. Closing or cancelling must preserve the current ballots and order. A closed poll may only be cancelled with its results intact. Hard deletion of a selection is rejected.
- Polls reserve room for all approvals within the service’s 65,536-byte value limit. Reduce exceptionally long shortlists or links if prompted. The existing limit of 64 People links also applies.

### Eligibility at final review

**Local eligibility only** means the planner is checking this device’s records. It shows the last completed sync when available. An earlier sync, lost connectivity, a failed exchange, a paused connection or outstanding changes cannot establish a fresh check. **Sync and review** runs normal two-way Calendar sync, including other pending edits. It temporarily disables saving, retains the proposed choice and draft notes, and leaves the decision to the organizer.

**Eligibility checked against household sync** gives the device time of a completed catch-up during this review. A regular background sync can also supply that check. Both directory and Calendar streams must be caught up. A newly known unwilling or unknown preference, a missing or archived restaurant, or an unresolved conflict in the listing or its preferences blocks saving. The save transaction checks local records again.

Each record has its own revision. Sync cannot see a preference still on another device or lock out changes after the check. If A saves offline while B changes a preference, both records can synchronize successfully. **Current dinner plan** in the planner shows the latest exclusion reason alongside the saved snapshot. The household can discuss or replace the plan. This warning reflects current data, including when reviewing a past outing.

## Migration and recovery

IndexedDB `family-calendar-sync` advances from version 1 to 2. The four existing stores and all their contents remain in place. The version prevents old clients from reopening the upgraded database for writes. A browser that blocks the upgrade needs its older tabs closed. The Calendar changes add no service migration to schema 003.

Backup version 3 retains original storage, records, People links, outboxes, settings, snapshots and evidence. A recovered profile gets a fresh device ID and requires a new review. The original file is retained as evidence. Where available a validated ballot comparison base follows a pending recovered vote. Unknown formats remain available in recovery data and are flagged for review. Versions 1 and 2 remain readable. A server cursor reset stages a new comparison before replay. Preserve private exports, including old home coordinates and previous dinners they may contain.

## Local qualification

| Check | Result |
| --- | --- |
| Calendar baseline | 79 Node tests, typecheck, production build and 8 Chromium journeys passed. |
| Calendar after changes | 91 Node tests, TypeScript, production build and offline shell passed. |
| `pnpm.cmd test:sync` | 21 Chromium journeys passed against the isolated Calendar-only Express and SQLite build using synthetic households and independent desktop and mobile-sized contexts. |
| Personal Sync Service | `pnpm.cmd verify` passed all 101 tests on the Calendar patch alone, plus typecheck, lint, build and schema verification. |
| Local Linux release tests | Five receiver and bundle tests passed. Packaged Nginx and HTTPS smoke passed on loopback, including worker scope and offline reload. Its HTTP fixtures are synthetic. |

Browser coverage includes an existing v1 profile with queued work, old writer rejection, named roster issues, missing and cleared replies, offline finalization, failed and successful sync checks, cross-screen location reuse, stale coordinates, explicit geolocation with a simulated position and injected errors, independent and competing preferences, frozen polls, competing ballots, lost acknowledgements, closure races, late offline votes, actual SQLite restore, backup recovery, simultaneous selections and all three methods. Windows reported the existing backup directory durability fallback and skipped old backup retention. Restore passed. No production requests, migration or deployment were needed. Real phone hardware, iOS Safari, physical GPS accuracy and installed mapping apps still need owner review.

### Independent service qualification

The reviewed service base was `22e507442c744a1f0df7de519049482118bf8cc2`. The local handoff file in the service repository is `.dev/calendar-only-22e507.patch` (SHA-256 `1af17d554d57954b3d9c2da7ff08ec3fc82b4bd5eb74ed3e244ac4de252e0750`). It contains both validator files and the complete Calendar regression file listed below. The patch and prepared build are ignored local artifacts. The service working tree already contains these edits alongside Cookbook work.

In a **clean, separate copy of that base** with the patch path in `$patch`, run `git apply --check --whitespace=error $patch`, then `git apply --whitespace=error $patch`, install the locked dependencies and run `pnpm.cmd verify`. This passed in isolation. Reversing the patch on copies of the shared files left only Cookbook changes. The base includes the existing recipes contract. The separate Cookbook shopping-trip changes are excluded. If the target release has moved on, preserve its other features and requalify the integrated version before rollout.

The upgrade drill used a disposable database seeded by the original release with nine records across `workout`, `backlog`, `recipes` and `family-calendar`. The candidate preserved schema checksums, catalog, associations, data, operation history and cursors. Old cursors, retries, full downloads and versioned edits worked in each namespace. Six new Calendar writes succeeded and other namespaces rejected Calendar listings. Backups taken before and after the upgrade restored into separate destinations with matching records and invalidated cursors. The local reproduction script is `.dev/calendar-qualified-22e507/upgrade-smoke.mjs` in the service workspace.

## Deployment order

These are future release steps. Qualification used synthetic data only. The installed release and live schema remain unverified.

1. Export backups and sync each profile, resolve outstanding comparisons and close old Calendar tabs. Account for offline devices. Prepare the reviewed service release for its target platform independently of the static Calendar bundle.
2. Follow the service repository’s `docs/DEPLOYMENT.md`. Stop the service in a maintenance window. Confirm the persistent database path, then run the installed `node dist/src/cli.js` with `status`, `backup` and `verify-backup FILE`. Preserve the matching release and verified database/manifest pair. **Matching schema 003** needs no new SQL or bootstrap. Schema 002 fails the candidate’s startup check and needs the existing 003 Backlog migration first. Use the reviewed release’s `migrate`, `status` and `integrity` commands on the same database. Migration on matching 003 is a no-op.
3. Activate the service first. Verify its version, health, authenticated readiness, existing app behavior and the nine Calendar record kinds with isolated synthetic data. The endpoints and protocol stay unchanged. Only then release Calendar. Pushing Calendar to `main` can trigger deployment. Reopen each profile online, confirm the updated worker, **Restaurants**, Space and matches before creating shared records.
4. Avoid mixed client versions. Opening Calendar upgrades IndexedDB even before a restaurant is saved. After that point, a compatible version 2 client or a forward fix is required. A static rollback can restore incompatible files. Keep upgraded profiles closed in that case and preserve storage, pending edits and backups.

### Service rollback and recovery

Before any new clients or pending feature writes, a code-only rollback to the matching schema-003 base passed the drill. Stop the service before switching releases and verify migration versions and checksums. Schema-002 code cannot reopen a migrated 003 database.

Once new clients are in use, **keep the validators and fix forward**. In the drill, old code read existing snapshots but rejected a new home edit. The rejected operation ID still returned `INVALID_PAYLOAD` after upgrading again. Preserve the outbox, restore compatible code and review the failed edit in Advanced sync settings. A deliberate resubmission needs a new operation ID.

A database restore affects **every app** and loses writes since the backup. For explicitly approved disaster recovery follow `docs/BACKUP_RECOVERY.md` in the service repository. With the matching release, verify the backup and run `node dist/src/cli.js restore FILE NEW_DEST` into a new isolated path. Verify the result before any separate activation. Restore revokes sessions and invalidates cursors. Expect sign-in and comparison again. Never clear browser data, replace a live SQLite file or downgrade schema to undo a Calendar release.

## Review files

| Repository | Files |
| --- | --- |
| FamilyCalendar UI and models | `src/App.tsx`, `src/DinnerRoster.tsx`, `src/DinnerPlanner.tsx`, `src/HouseholdWarning.tsx`, `src/RestaurantDirectory.tsx`, `src/SyncPanel.tsx`, `src/dinners.ts`, `src/restaurants.ts`, `src/selections.ts`, `src/style.css`, `src/restaurants.css`, `src/dinner-planner.css` |
| FamilyCalendar sync | Under `src/sync/` the files are `calendar-data.ts`, `database.ts`, `household.ts`, `model.ts`, `recovery.ts`, `replication.ts`, `restaurants.ts` and `selections.ts`. |
| FamilyCalendar tests | `package.json`, `src/app.test.mjs`, `src/restaurants.test.mjs`, `src/selections.test.mjs`, `tests/browser-household.mjs`, `tests/local-service.mjs`, `tests/owner-qa.mjs`, `tests/owner-qa-browser.test.mjs`, `tests/roster-browser.test.mjs`, `tests/sync-browser.test.mjs`, `tests/directory-browser.test.mjs`, `tests/poll-browser.test.mjs`, `tests/selection-browser.test.mjs` |
| FamilyCalendar documentation | `README.md`, `docs/GEOCODING.md`, `docs/CI_CD_DEPLOYMENT.md` and this guide |
| personal-sync-service | `src/app-records.ts`, `src/sync/exchange.ts`, `tests/calendar-restaurants.test.ts` |
