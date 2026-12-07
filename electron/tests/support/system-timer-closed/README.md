# Closed-app macOS system timer acceptance

This is an explicitly gated real OS notification test. It creates one 120-second synthetic timer only when `DESKPET_RUN_SYSTEM_TIMER_CLOSED=1`. It never requests notification permission, opens System Settings, writes TCC, reads a personal profile, sends WeChat, or stops the operator's daily app. The default skipped state means **UNVERIFIED**, not passed. Once enabled, missing inputs, denied/undetermined permission, package mismatch, process sampling failure or any running DeskPet Electron process fail the test.

## Required operator preparation

The operator must separately authorize and perform a short normal quit of the daily app and any other DeskPet Electron candidate. All their main processes and Helpers must be stopped before this test starts, and remain stopped throughout it. Do not launch the daily app until the test has finished both isolated reopens and exited. Pause any external service that might relaunch DeskPet, using its separately authorized lifecycle procedure. This harness does not do that work and cannot grant itself permission to do it.

The tested bundle must **already** have macOS notification authorization (`authorizationStatus` 2 or 3, and the app native `access` reply `allowed`). Missing permission is a hard unmet prerequisite. Run the test only after any permission change has been separately authorized and performed outside it; the test has no permission-request or setting-change path.

The shell running acceptance must be allowed to execute `/bin/ps`. The test uses only `ps -axww -o pid=,comm=` and records matching PIDs/bundle roles, never process argv. EPERM or a command failure throws; it is never interpreted as zero processes. Known daily/candidate bundles and unlisted DeskPet Electron executable paths are rejected during the closed window.

## Build the independent observer

From the worktree's `electron` directory, compile into a disposable output directory **outside** either app bundle:

```sh
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk \
node tests/support/system-timer-closed/build-observer.mjs \
  --arch arm64 \
  --output '/Volumes/Taoruide外接/桌宠/output/glass-review-fixes-20261207/system-timer/read-system-timer.node'
```

The builder needs Node distribution headers and Xcode Command Line Tools. Use the actual package architecture (`arm64` or `x64`). The explicitly scoped SDKROOT above avoids this machine's known default SDK/linker mismatch; it does not change global SDK settings. The adjacent `.node.json` records reviewed native source and binary SHA256. The test checks both before using it.

The observer exposes only `read(exactTimerUUID, callback)`. It reads notification settings and pending/delivered notifications, returns only that exact synthetic ID, and exports the authoritative `UNNotification.date` as `deliveredAtEpochMs`. It contains no request-authorization, schedule, cancel, enable-system or application-load operation. It must run with the candidate's exact Electron executable and `ELECTRON_RUN_AS_NODE=1`, not with a standalone unrelated Node binary. The JS loader accepts only itself and this addon in `require.cache`, and never requires Electron or app.asar.

## Run the gated scenario

The command below pins the newly built candidate and the installed daily ASAR to their independently frozen SHA256 values. Re-freeze both values if either artifact changes. `DESKPET_DAILY_APP` identifies the installed daily binary whose processes must remain absent, even though only the candidate is launched. The executable paths can be identical when explicitly testing the installed artifact itself. The expected bundle ID below is the daily signing identity; a package with another identity must use its own already-granted permission and exact expected ID.

```sh
DESKPET_RUN_SYSTEM_TIMER_CLOSED=1 \
DESKPET_PACKAGED_APP='/Volumes/Taoruide外接/桌宠/output/glass-review-fixes-20261207/package/DeskPet Electron-darwin-arm64/DeskPet Electron.app/Contents/MacOS/deskpet-electron' \
DESKPET_EXPECTED_ASAR_SHA256='b9fcf1a310688eaa01e88b1276b4bab01be663046e2673353ad786718c6db534' \
DESKPET_DAILY_APP='/Users/louisjia/Applications/DeskPet Electron.app/Contents/MacOS/deskpet-electron' \
DESKPET_DAILY_ASAR_SHA256='404918c27d651f80bc5cb47677e212e60e2492345d88a8ee044f0f7099e5a4f8' \
DESKPET_EXPECTED_BUNDLE_ID='com.deskpet.companion.electron' \
DESKPET_SYSTEM_TIMER_OBSERVER='/Volumes/Taoruide外接/桌宠/output/glass-review-fixes-20261207/system-timer/read-system-timer.node' \
node_modules/.bin/playwright test tests/e2e/system-timer-closed-packaged.spec.ts \
  --workers=1 --retries=0 --reporter=list \
  --output='/Volumes/Taoruide外接/桌宠/output/glass-review-fixes-20261207/system-timer/runtime'
```

Retries are disabled in the spec as well, so a failed acceptance does not silently create another real notification. Allow up to five minutes. All app launches use a new isolated synthetic profile, the isolated-candidate marker, mock keychain and a fixture bound only to 127.0.0.1. The real chat send and timer.create approval must yield a `delivery: system` receipt and an exact pending native request. No real model account is configured.

## Required evidence and pass conditions

1. Exact candidate/daily ASAR hashes; candidate native NSBundle identity and existing raw authorization; no DeskPet Electron processes before launch.
2. The synthetic timer is pending in OS, and the owned isolated app closes at least 20 seconds before its deadline.
3. From immediately after close until deadline + 6.5 seconds, `/bin/ps` samples every 350ms target interval and observes zero matching processes. Gaps greater than 1.5 seconds fail rather than creating an unobserved acceptance window.
4. Before any business-code reopen, the candidate RUN_AS_NODE observer exits successfully and reports exactly one delivered notification for the test ID, no pending request, the expected label and a delivery timestamp inside the all-closed window. Delivery must be within -1/+5 seconds of the real deadline and strictly earlier than the observer's own start.
5. Only after this independent OS result may AppController reopen in the same isolated profile. Two reopens must preserve `completedAt`, the full timer state and the exact OS delivered timestamp/count, without a test-label bubble or observed duplicate Notification.show calls. The show wrapper calls the original implementation; it does not suppress notifications. Its count covers the period after instrumentation, while prompt bubble inspection also checks for an early startup fallback before that instrumentation. No banner visibility is claimed.
6. Existing notification settings and both package hashes remain unchanged.

`pending.json` and `system-timer-evidence.json` are retained in the Playwright output, including all process samples and exact OS observations. The synthetic profile is retained for failure inspection. An unsuccessful run keeps `pass: false` and must not be reported as closed-app OS delivery acceptance. A failure after timer creation may leave that single labelled synthetic notification; the harness does not reopen application code early or alter notification settings to hide a failed run.

For static discovery only, without launching an app or creating a timer:

```sh
node_modules/.bin/playwright test tests/e2e/system-timer-closed-packaged.spec.ts --list --reporter=list
```

The December 6 observer evidence was the source of this formal scenario. Compiling the observer or successfully reading a fresh random UUID proves only that the independent read path works. It does not prove the new candidate delivered a notification while closed; that gate remains unverified until the explicit test above passes.

The exact b9fcf1a3 candidate completed the read-only random-UUID observer preflight on 2026-12-07: NSBundle matched the package path and daily bundle identifier, raw authorizationStatus was 2, and only the observer plus addon were loaded. No notification was created. This does not change the closed-app delivery gate from UNVERIFIED until the explicit full scenario passes.
