# Closed validation-candidate system timer acceptance

This gated test verifies OS delivery of one synthetic 120-second timer after the validation app's business processes have exited. It accepts only a `validation-candidate` artifact with bundle identifier `com.deskpet.companion.electron.validation`, a pinned ASAR, a newly created synthetic profile and mock keychain. It does not read the installed daily bundle or personal profiles, connect a real QQ/WeChat account, change settings or request notification permission.

The test is skipped unless `DESKPET_RUN_SYSTEM_TIMER_CLOSED=1`. A skip means **UNVERIFIED**, not passed. Once explicitly enabled, unmet identity, environment, permission or process preconditions fail as UNVERIFIED. The test must never be made to pass by stopping/restarting a daily app or any real listener/service.

## Dedicated test environment

Run only in an independent test session/host which already has **no DeskPet business process running and no connected real channels**. Before reading the candidate archive or opening the candidate, the helper validates only the raw absolute candidate path's bundle layout, then samples `ps -axww -o pid=,comm=`; it never reads full process arguments. It rejects known DeskPet executable/bundle identities, the exact selected candidate executable and every process under that candidate's `Contents/` (including custom names and Helpers), and generic Electron runtimes/Helpers. A generic Electron process cannot be attributed to a project using `comm`, so it fails closed even if it may belong to an unrelated project. Leave existing processes running; use a separate test session or machine instead. A second login on the same host does not waive this global process query.

Do not quit or reopen a real daily app, pause/resume a listener, copy a personal profile, restore real preference bytes, clear queues, disable real QQ notifications or change bindings for this acceptance. The retired external lifecycle controllers and their operator handshakes are not part of this workflow.

The validation bundle must already have notification authorization in that test environment: raw `authorizationStatus` 2 or 3 and native `access` reply `allowed`. Missing authorization is UNVERIFIED. This workflow never calls `authorize`, opens permission settings, edits TCC or asks for a new grant. It requires an already suitable test environment.

All supported DeskPet runtimes and selected-candidate Helpers must be absent throughout the closed deadline window. The check covers installed DeskPet names, generic development Electron and the entire exact candidate bundle; it never ignores a recognized live daily or development instance. `comm` cannot identify another application's fully renamed runtime with an unknown executable and bundle. An independent environment without such unknown runtimes is a required operator precondition, and zero matches do not prove that precondition or unrestricted machine-wide absence. If its provenance is uncertain, leave this acceptance UNVERIFIED. `ps` errors or denied inspection are failures, not evidence of zero processes. Only the instance returned by this test's own `electron.launch` may be closed; its child-process exit is independently checked, and a failed close prevents another launch.

## Build the independent read-only observer

From the worktree's `electron` directory, compile into a disposable output directory outside application bundles:

```sh
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk \
node tests/support/system-timer-closed/build-observer.mjs \
  --arch arm64 \
  --output '/absolute/disposable/system-timer/read-system-timer.node'
```

Use the validation package's actual architecture (`arm64` or `x64`). The locally scoped SDKROOT shown above avoids this development host's known default SDK/linker mismatch and does not change global settings. Node distribution headers and Xcode Command Line Tools are required. The adjacent `.node.json` pins the reviewed native source and observer binary SHA256; the test verifies both.

The observer has only `read(exactSyntheticTimerUUID, callback)`. It reads current settings and returns pending/delivered metadata for that ID alone, including the authoritative `UNNotification.date`. It has no authorization, schedule, cancel or application-load operation. The exact validation executable runs it with `ELECTRON_RUN_AS_NODE=1`; the loader permits only itself and the addon in `require.cache` and never imports Electron or app.asar.

## Explicit run command

This workflow may run only a validation candidate newly built from the exact
reviewed source tree/diff containing the VM isolation fix. Freeze the ASAR hash
of that new artifact. Do not reuse any candidate built before this fix: mode,
bundle ID and a supplied ASAR pin identify an artifact but do not prove it
contains the new VM factory. Source/test validation alone does not establish
package-level isolation or real OS delivery.

Use a separately built validation-candidate artifact and its independently frozen ASAR hash. The helper rejects daily mode, the daily bundle identifier and installed application locations before any application launch. The expected notification identity is fixed by the helper, not supplied through an environment override.

```sh
DESKPET_RUN_SYSTEM_TIMER_CLOSED=1 \
DESKPET_PACKAGED_APP='/absolute/disposable/DeskPet Electron Candidate.app/Contents/MacOS/deskpet-electron' \
DESKPET_EXPECTED_ASAR_SHA256='<PINNED_VALIDATION_ASAR_SHA256>' \
DESKPET_SYSTEM_TIMER_OBSERVER='/absolute/disposable/system-timer/read-system-timer.node' \
node_modules/.bin/playwright test tests/e2e/system-timer-closed-packaged.spec.ts \
  --workers=1 --retries=0 --reporter=list \
  --output='/absolute/disposable/system-timer/runtime'
```

The candidate is launched only with a fresh marked synthetic root and `--use-mock-keychain`. The fixture listens on 127.0.0.1; only its synthetic model is configured. No personal snapshots, account bindings or credential stores are copied. The normal chat send and timer.create approval must produce `delivery: system` and an exact native pending request.

## Required evidence

1. Zero supported-runtime matches in the global process query before candidate archive validation, with the exact candidate executable/bundle recorded in every sample; exact validation artifact mode/bundle ID/ASAR and existing OS authorization for that identity. Independent-environment provenance remains a prerequisite, not a measured pass claim.
2. Exactly one pending synthetic timer; the owned validation instance closes at least 20 seconds before the real deadline and its child process has exited.
3. Supported DeskPet, exact-candidate and generic Electron process matches remain zero in the global samples from close through deadline + 6.5 seconds. Target spacing is 350ms; gaps over 1.5 seconds fail.
4. Before any AppController reopen, the independent RUN_AS_NODE observer reports one delivered exact-ID notification, no pending request and the expected label. Its OS delivery timestamp must fall inside the all-closed window, within -1/+5 seconds of the deadline, and strictly before the observer starts.
5. Two owned isolated reopens preserve the full timer state, completedAt and exact OS delivered timestamp/count without a matching bubble or observed duplicate app notification. The Notification.show wrapper calls the original implementation; it never suppresses alerts. Its count covers the period after instrumentation; prompt bubble inspection also checks an earlier startup fallback. No banner-visibility claim is made.
6. The validation artifact and existing notification settings remain unchanged. A pass makes no claim about installing or replacing the daily app.

The output retains pending and final JSON plus all process samples. Unsuccessful runs retain `pass: false`; a failed run after timer creation may leave its one labelled synthetic notification. The harness does not alter settings or touch real services to hide a failure.

Historical evidence from the b9fcf1a3 daily-identity package is retained as history only. Its notification grant or past timer result **does not satisfy this new validation identity flow**, and it cannot be reused as a pass for the new candidate. Until the explicit independent-environment run succeeds, closed-app OS delivery remains UNVERIFIED.

For discovery without launching an app or creating a timer:

```sh
node_modules/.bin/playwright test tests/e2e/system-timer-closed-packaged.spec.ts --list --reporter=list
```
