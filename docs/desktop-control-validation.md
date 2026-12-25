# Eya on the Windows desktop

## What runs

The default Live Screen is the real desktop. The optional private desktop runs separately. Starting a desktop instruction does not require opening a preview. Automatic local screen observation, Screen access and Control access must be enabled. Stopping screen sharing explicitly prevents automatic restart until the user re-enables it. The local model must be available through loopback. The tested model was Ollama llama3.2:1b.

Use a typed Agent instruction or a submitted push-to-talk transcript. Only typed submission was tested. Continuous Live voice has a different routing path. Use the exact visible window title in quotes. Without a window title, the target has to be the foreground window, excluding Eya itself.

> On my desktop, in "Eya sample workspace", type "Orchid" into Project then click Apply then scroll down in Entries

This is a bounded implementation for visible, labelled native controls. Each of up to eight explicit clauses can move the pointer, click a standard button, append quoted text to a standard edit control or scroll a native list. When needed, the model sees a filtered Windows accessibility snapshot and a screen-change indicator, not screenshot pixels. It chooses a permitted action ID or declines. Models can make mistakes. The loop checks the target again before acting. It stops on a lost window, invalid choice, missing permission or failed verification. A status label change is evidence of a UI update and does not prove the meaning of an arbitrary application’s result. The test also checks the native event handler independently. Pause and stop apply at checkpoints, including after model inference. An in-flight Windows message cannot be recalled.

The visible pointer follows physical UI Automation coordinates in a click-through, nonactivating window. A selected Edit is a logical target, not Windows keyboard focus. The helper uses WM_SETTEXT with read-back, a BN_CLICKED notification to a native button owner and LB_SETTOPINDEX with read-back. These are targeted operations, not OS key presses or a second hardware mouse. Custom apps can change foreground in response. The background loop stays within one application. Native automation is limited to visible targets on the observed display and the primary-screen bounds checked by the desktop mouse tool. Mixed DPI, secondary monitors, dragging and resize transitions were not verified in this run.

## Why Start is separate

Windows routes normal [keyboard messages](https://learn.microsoft.com/en-us/windows/win32/inputdev/about-keyboard-input) by focus and [mouse input](https://learn.microsoft.com/en-us/windows/win32/inputdev/about-mouse-input) through the system cursor. [SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput) inserts events into that shared stream. UI Automation has no general contract to preserve focus during control invocation. A separate pointer image cannot give Start search its own foreground keyboard. For the same Windows session, use supported targeted control operations, or an explicitly approved idle period for shared foreground input. A separate VM or interactive session gives full input isolation inside its own apps, without access to this session's Start or existing windows.

## Approved idle Start search

Use this typed instruction in Eya with Screen, Control and Websites access.

> Click Start, type Chrome, open it and search for "Windows accessibility" in a new tab

The typed parser also recognizes this Telugu and English instruction. The parser was tested separately from the foreground worker.

> నా real desktop మీద Start క్లిక్ చేసి Chrome ఓపెన్ చేసి new tab లో Windows accessibility సెర్చ్ చేయి.

This narrowly scoped path accepts other short search phrases. The dialog defaults to Cancel and asks once per request. Choosing Allow once when idle permits temporary foreground keyboard focus after seven seconds of inactivity. Eya starts observation automatically when enabled. It invokes the real Windows Start button through UI Automation, types Chrome, waits for the Google Chrome control, invokes it, sends Ctrl+T, verifies the new tab and empty address field, types the phrase and checks its value before Enter. The final check looks for the phrase in the Chrome title and visible document and checks for a link. It does not judge the quality of the results. There is no launcher fallback. The worker is isolated from ordinary background input and unavailable to a model as a general foreground tool.

The worker uses Windows [UI Automation Invoke](https://learn.microsoft.com/en-us/dotnet/api/system.windows.automation.invokepattern.invoke) and observes [raw input notifications](https://learn.microsoft.com/en-us/windows/win32/inputdev/about-raw-input) to detect interruptions. The worker checks pointer position, last-input time, held modifiers, Escape and raw device notifications without reading key contents. Its short SendInput bursts may themselves generate device-less keyboard notifications. During each burst the worker discounts at most the corresponding number of device-less keyboard notifications. This is a best-effort interruption guard. It cannot make Windows keyboard input exclusive. It does not move the physical pointer. The previous foreground window is restored if it is safe to do so. A user interruption can leave the last application in front. UIA labels and Chrome title checks assume English. A change to the shell or browser may cause a safe stop.

### Real Start retest on Windows

The first new attempt opened SearchApp but stopped when the last-input stamp changed. A second stopped when the six Chrome characters produced twelve input notifications. The final approved run used the same idle worker as the app, invoked from the command-line harness. No live dialog click or complete renderer-to-Start run was performed. The test was performed once through completion and did not use the physical pointer. Times below are from harness launch.

| Observation | Seconds | Foreground |
|---|---:|---|
| Idle condition satisfied | 4.802 | Explorer |
| Real Start invoked | 5.806 | SearchApp |
| Chrome typed | 6.199 | SearchApp |
| Search tree still loading, no match | 6.534 | SearchApp |
| Chrome result invoked | 7.906 | SearchApp |
| Ctrl+T sent | 9.549 | Chrome |
| New tab and address checked, phrase entered | 10.430 | Chrome |
| Exact phrase read back and submitted | 10.961 | Chrome |
| Search title, document and link verified | 11.771 | Chrome |
| Previous foreground restored | 11.938 | Explorer |

The pointer was (931,551) at every logged stage. The initial seven-second idle interval included time before worker launch. From detection of idle to verifying the result took 6.969 seconds, or 7.136 seconds through focus restoration. The search tab was left open. The worker used shared keyboard input while idle. There was no test of concurrent typing during this run.

## Background command speed

A unique literal command that directly names the one permitted action skips model inference. Longer contextual requests retain local model selection. Eya still checks the selected window and native target and verifies the effect. Each input precheck and post-action verification requests a fresh capture. A trial with a 450 ms image cache took 26.049 s but failed a regression for failed screen captures. The cache was removed. UI Automation filters out individual list rows and caches control properties. When a scroll message times out, Eya reads the list position again instead of repeating the scroll.

The first speed test stopped on a slow accessibility snapshot at 36.587 s. The next stopped at 37.417 s because the list position read timed out despite the form reaching row index 3. Neither failed run is a speed benchmark. After restoring fresh prechecks the three actions passed in 40.021 s. The live stream matched the cursor at all three targets (1, 2 and 1 of 12 frames). Across 1,350 samples the native form did not receive focus, there were no other foreground changes and both user-activity counters remained zero.

The preview now requests a thumbnail at the stream resolution and encodes it as JPEG in Electron. This removes an intermediate PNG encode, decode and resize. Display identity, scale and dimensions are checked across capture. Screen questions still use the full-resolution image. The browser and background benchmarks cover different operations. Compare the three-action native form with its 53.322 s baseline, not with the idle browser run.

### Final native benchmark with direct thumbnails

A single three-action Eya request took **26.836 s** from submission through the renderer response, down from 53.322 s in the prior run. This is a 49.7% reduction for this literal request. It is not a latency promise for other tasks or for local model inference. All three targets were unique literal matches. The model was skipped on these three decisions. The real form confirmed the typed value, one Apply event, the delayed status update, zero Reset events and top index 3.

| Final phases in ms | Type | Apply | Scroll |
|---|---:|---:|---:|
| Additional observation | 3568 | 0 | 0 |
| Dispatch | 3073 | 2808 | 3603 |
| Verify | 2613 | 2641 | 5784 |

A zero additional observation means the previous verification supplied the next decision's state. Each tool still performed its fresh screen check. The 1280×720 stream matched cursor colors near each of the three targets in two of nine frames per target. All 925 samples showed no focus change, no target foreground events, no mouse movement and no Shift activity. Simultaneous input remains unverified. The production build passed. All 296 automated tests in the 13 listed suites passed, including cancellation and permission gating, the Telugu instruction, the literal fast path and protection of a preview during a window change.

## Earlier Windows results before the new idle worker and speed changes

* First approved foreground trial stopped during travel at 238 ms. The system pointer moved from (819,1063) to (425,1024). Start was not clicked. The previous app remained in front.
* Second approved foreground trial reached Start (30,1055) at 500 ms, opened SearchApp at 826 ms and sent Chrome at 1,965 ms. Windows invalidated a result element. The trial stopped at 2,042 ms before Enter. The cursor returned to (992,96). SearchApp retained focus. No Chrome launch, new tab or search for “Windows accessibility” was verified. No launcher was substituted. The later stale-element retry and selected-result checks were compiled only.
* An early unconstrained native trial pressed Reset after Apply. A later model configuration repeatedly waited without acting. The background loop limits execution to one accepted action per requested clause and does not ask for another action after the final verification.
* UIA scrolling activated the test window in an earlier trial (89 samples in front). Native [list-box scrolling](https://learn.microsoft.com/en-us/windows/win32/controls/lb-settopindex) fixed that on this form. A combined run took 37.600 s with zero movement, Shift, target-focus or foreground-change samples in 1,275 samples.
* Instrumented run on 1920×1080 with local 1280×720 frames took 41.196 s. Eya received the request through the built Electron renderer/preload and used local Ollama, the real tool registry and Windows helper. The test suppressed the Eya shell's own foreground windows and used a visible nonactivating WinForms fixture with a delayed Apply callback. Text matched, Apply fired once, Reset never fired and the top row moved from index 0 to 3. Of 15 frames, the cursor color check matched at the projected field, button and list coordinates in 1, 1 and 2 frames respectively. This samples target visibility, not every intermediate point, click animation or hardware event. The fixture sampled 387 pointer-position changes, three foreground transitions, zero target foreground samples and zero Shift samples out of 1,350. The counters cannot authenticate hardware origin or prove uninterrupted typing in another app.

| Phase in ms | Type | Apply | Scroll |
|---|---:|---:|---:|
| Observe | 2469 | 1652 | 5024 |
| Local model | 4118 | 1694 | 1365 |
| Tool dispatch | 3266 | 2186 | 3830 |
| Verify | 4551 | 3796 | 3997 |

Round-trip times include rechecks and other overhead. These measurements predate reusing an immediately verified observation for the next decision.

The earlier rebuild passed TypeScript, the production build and 290 tests across 13 selected suites. The foreground harness passed compile-only validation. In the final strict live run, the app verified all three operations in 53.322 s. Step two reused the preceding verification snapshot (0 ms additional observation). The first model decision took 14.968 s. No end-to-end speedup is established. The stream matched the cursor in 2, 1 and 1 of 14 frames at the three respective targets. The fixture recorded 1,800 samples, zero target foreground samples and one other foreground change. Both activity counters remained at zero. **The strict simultaneous-input assertion failed.** This run is not evidence of uninterrupted user input.

## Files involved

* The one-time foreground worker is in `src/main/screen/idleStart.ts`. The former standalone physical-pointer test source was removed.
* Desktop routing and the agent loop live in `src/main/agent/AgentEngine.ts`, `src/main/live/liveBridge.ts`, `src/main/main.ts` and `src/main/screen/desktopLoop.ts`.
* The Windows helper and input guards live in `src/main/screen/backgroundInput.ts`, `src/main/screen/inputScript.ts`, `src/main/windowsApi/windowControl.ts`, `src/main/tools/impl/desktopTools.ts` and `src/main/tools/impl/screenTools.ts`.
* Automatic observation uses `src/main/screen/screenShare.ts` and `src/main/screen/observeActions.ts`. The microphone startup guard is in `src/renderer/orb.tsx`. Page readiness uses `eya-chrome-extension/injected.js` and `src/main/chrome/ChromeBrowserService.ts`.
* Test coverage includes `tests/desktopLoop.test.ts` and the files under `tests/live` named in the reproduction commands, with `desktop-lab.ps1`, `desktop-loop.cjs` and `src/main/screen/idleStart.ts` as supporting files. The workspace contains other work outside this change.

## Browser checks and automated tests

* Chrome headless with a temporary profile ran the extension's injected function on a local HTML page using a virtual clock. It filled a text box, waited for a delayed click, refused changed and obscured targets and scrolled 450 pixels. It did not exercise the installed extension bridge, physical input or a real search.
* Offscreen Electron ran the page function with a real timer. The delayed button was clicked once after 1,742 ms. A changed label and an obstruction were rejected.
* The regression suites simulate model errors, interrupted execution, pause checkpoints, a lost stream and foreground changes. These tests alone do not establish simultaneous physical input.

## Reproduce

On Windows with project dependencies installed, Chrome available and Ollama serving llama3.2:1b locally, run these commands from the project root. Close other Eya test instances first. Run one desktop test at a time.

```powershell
npm run typecheck
npm run build
node_modules\.bin\vitest.cmd run tests/desktopLoop.test.ts tests/screenShare.test.ts tests/chromeBrowserService.test.ts tests/desktopTools.test.ts tests/screenCapture.test.ts tests/screenTools.test.ts tests/windowButtons.test.ts tests/agentLoop.test.ts tests/agentMode.test.ts tests/access.test.ts tests/liveBridge.test.ts tests/windowControl.test.ts tests/screenSharingEngine.test.ts --maxWorkers=2 --minWorkers=1
node tests/live/chrome-local.cjs
node -e "require('child_process').execFileSync(require('electron'),['tests/live/ready-page.cjs'],{stdio:'inherit'})"
node tests/live/foreground-start.cjs --compile-only
node tests/live/run-desktop-loop.cjs
```

For a strict activity check, set `$env:EYA_REQUIRE_ACTIVITY='1'` before the last command. Move the mouse and briefly hold Shift in a different app during the visible form test. Only aggregate position changes, Shift state and foreground changes are sampled. The strict check fails when either activity counter does not increase. The default reports the missing evidence separately. Temporary profiles are created in the Windows temporary directory.

Only for a separately authorized, idle shared-input test, `node tests/live/foreground-start.cjs --allow-foreground` invokes the actual Start control and sends foreground keys. It may open Chrome, create a tab and submit “Windows accessibility” to the configured search engine. Escape or detected input changes interrupt the test. There are races between checks and input, and focus restoration is best effort. Do not run this while actively using the PC.

