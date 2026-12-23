# Family Calendar on G1

Family Calendar uses its existing `family-calendar` app ID, same-origin `/api/v1/` session and CSRF header, shared Space, device ID, origin, static path and service-worker scope. IndexedDB `family-calendar-sync` opens at version 3. The upgrade retains its four stores and the existing rows, pending operations, cursors and evidence. Close older Calendar tabs and reload if an older tab blocks the upgrade. Older bundles cannot reopen the upgraded database.

| G1 policy | Calendar exchange behavior |
| --- | --- |
| 1/1 with both protocols | V2 downloads and V1 mutations |
| 1/2 writer freeze | V2 downloads with empty change lists and pending edits retained locally |
| 2/2 with protocol 2 and `genericWrites` | V2 downloads and V2 mutations |
| Missing policy or reader level above 2 | Sync pauses and Calendar keeps the device copy and queue |

Calendar refreshes authenticated discovery before a bound sync pass, including startup, sign-in, foreground, reconnect and manual **Sync**. It rechecks after a policy rejection. The highest observed floors follow the owner and Space, including in an exported backup. A lower or incomplete advertisement cannot reopen an earlier writer level. The server still enforces the exchange policy. Calendar payloads stay at schema version 1 independently of exchange protocol and policy level. The common directory stream stays at protocol 1.

## Data and recovery

Calendar stores event dates and optional wall-clock times as entered. A V2 edit uses the reviewed record revision. Patches set and remove JSON properties, preserving other fields and existing associations. A create, explicit restoration or association replacement uses a revision-checked put. A deletion leaves a shared tombstone. Calendar retains unfamiliar records as opaque snapshots for recovery. The existing validation and deletion safeguards still apply to protected Calendar collections.

Local edits and their intents commit together. The exact wire body, protocol and operation ID commit before transmission. A receipt, resulting snapshot and cursor advance together. Accepted, rejected and conflicting outcomes remain in backup evidence. Each dinner decision is one dated-record mutation. Ingredient cleanup follows an accepted meal change and a completed pull of the latest week. The cleanup then writes the independently versioned grocery record. Restaurant and individual diner preference edits share a local transaction and have independent server revisions.

After activation, a complete V2 catch-up can prove an earlier V1 operation committed when its expected next revision has the same owner, device, payload and People. An unchanged base can permit a new V2 submission with a fresh ID. When the stream cannot establish the outcome, Calendar retains the operation for review. A cursor reset stages a fresh comparison and preserves the earlier history. **Advanced sync settings** contains the comparisons and the complete **Export backup**. A recovered file retains the original operations as evidence and requires review before publishing under the replacement device ID.

## Per-app activation record

This app checkout makes no policy changes. The service owner uses the approved G1 procedure on `family-calendar`. Before any activation, record the deployed build identity, current enrollment, current reader and writer floors, current Space authorization and a restorable service snapshot. Ask users with pending work to export a Calendar backup in their existing browser profiles.

1. Read the current `family-calendar` enrollment and build each subsequent revision from that state. Preserve its exact application name and `shared` scope. Increase the revision on every change. Include collection declarations only for newly enrolled collections. Carry forward existing declarations and validator behavior through the service's enrollment procedure. Never redeclare existing Calendar collections as new generic kinds.
2. At **1/1** confirm authenticated `GET /api/v1/apps/family-calendar/sync-capabilities`, one accepted V1 application write and independent paginated V2 readback. Release the migration-capable frontend only through the owner’s release process and retain the existing app origin and path. Confirm an upgraded browser retains its original owner, device, Space and pending edits.
3. Set **1/2** in a higher enrollment revision. Confirm downloads continue, pending writes stay on the client and a legacy write gets a policy rejection. Capture the discovered policy and protected-kind behavior.
4. Set **2/2** in another higher revision. Require protocol 2 and `genericWrites` in discovery. Verify an accepted Calendar V2 mutation, independent readback and IndexedDB persistence after reload in the approved synthetic Space. Verify the server rejects a V1 write and the client can recover an uncertain pre-activation operation. Confirm that Calendar, restaurant and dinner flows still work with the current validation.

The protected Calendar kinds are `event`, `label`, `roll-call`, `dinner-plan`, `grocery-checks`, `restaurant`, `restaurant-home`, `restaurant-preference` and `dinner-selection`. `legacy-attendance` is a device-only representation used during identity review. If the approved service advertises no compatible policy, keep the same profile, export the current Calendar and wait for compatible discovery. After the approved policy and service are restored, use **Sync** and review any competing copies.

## Evidence and fixture inputs

`pnpm.cmd test` covers Calendar domain behavior and simulated capability, outbox, conflict and recovery cases. `pnpm.cmd build` checks types and produces the production offline shell. These checks run without a service or browser.

Studio owns the isolated service, browser verification command and signed-in Human QA preview. The existing Calendar browser suites use a disposable G1 build at `<Studio scratch>/pss/dist/src` supplied as `CALENDAR_TEST_SERVICE_SRC` or `WORKOUT_SYNC_SERVICE_BUILD`. Studio supplies the Playwright Test toolchain through `CALENDAR_TEST_PLAYWRIGHT_PACKAGE` when it is outside the app package. The transition browser case holds writes using synthetic discovery responses against the isolated dual service. The concurrent dinner case exercises two independent browser contexts and review of the losing plan.

`tests/g1-calendar-browser.test.mjs` makes real requests to the supplied, activated loopback fixture and logs synthetic receipts and readback evidence in the native output. Supply the four required inputs together through the Studio runner.

| Input | Value supplied by Studio |
| --- | --- |
| `CALENDAR_G1_QUALIFICATION_ORIGIN` | Dedicated `http://127.0.0.1:<port>` origin serving the built app and G1 API |
| `CALENDAR_G1_QUALIFICATION_FINGERPRINT` | `48cb50e88b935e7f28d668b20ca0071be802106a4f3436525363cb51e232b228` |
| `CALENDAR_G1_QUALIFICATION_PASSWORD` | Disposable fixture household password |
| `CALENDAR_G1_QUALIFICATION_SPACE` | Disposable shared Space display name |
| `CALENDAR_G1_QUALIFICATION_PATH` | `/apps/calendar/` by default or `/calendar/` if that is the fixture's app path |

The activated case checks an app-originated V2 put and an offline patch clearing notes, an independent paginated V2 read, offline reload, deletion, an immutable duplicate receipt, a stale request conflicting with the tombstone and a rejected legacy write. Studio's pre-activation write, V2 reader and synthetic policy-transition checks are separate evidence. A run without the activated fixture does not establish application write acceptance.
