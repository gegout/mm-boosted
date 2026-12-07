# End-to-end stability report: three-window desktop application

**Phase 3 update, 2026-12-07: PASS on build `0c2c023`.** The two items left open below (idle CPU while minimised, soak memory growth) were reopened and fixed in Phase 3. Full campaign `campaign-p3-final5`: 42 of 42; minimised CPU 0.41% (repeat 0.38%), soak growth 0.7% (repeat 2.8%), budgets unchanged. Details, causes and every failed run are in `BENCHMARK_REPORT.md`. What follows is the record as it stood before Phase 3.

**Final verdict: BLOCKED, with both open items deferred by the user.** On 2026-12-05 the user
decided that the soak memory growth and the idle CPU while minimised are minor from now on and will
be looked at later. They no longer hold up other work. The verdict is not changed to PASS: the
original criteria ask for the budgets to hold and the soak to pass, and they do not.

The figures below are from the confirming soak (build `98a1708`); the last full campaign is
described after them.

- **Soak memory growth 6.4%** against a budget of 5% (705 → 750 MiB between the equivalent idle
  checkpoints, 764 MiB after one more round). One cause was found and fixed (notifications kept by
  the main process); the growth is slower than before but the budget does not hold. See
  [Confirming soak](#confirming-soak-after-the-notification-fix-campaign-final3json).
- **Idle CPU while minimised 1.6%** under the headless test compositor. On the real GNOME session
  an earlier build measured 0.24% (see [Real desktop](#real-desktop-gnome)); the excess is specific
  to the test compositor. The harness case still fails and is reported as failing.

Foreground idle CPU held at every checkpoint (0.56–0.62%).

**After the end of Phase 2 (2026-12-06): multi-server and tab code removed, sidebar hiding by
structure, requests and deadlines read by a model.** Run on that build:

- unit tests, types and lint (`npm run check`): 86 suites, 1,787 tests, all pass;
- redesign acceptance (`bench/redesign.mjs`): 35 of 35, with a new check that a request
  written in French is found by the model and explained in the Channels list; the live test
  against a real model (gpt-5.4-mini) passed in a separate run of the same build;
- UI suite (`bench/e2e/ui100.mjs`, headless labwc): 142 of 142;
- `bench/e2e/sidebarprobe.mjs` (new): with every id and class inside the web app's sidebar
  renamed, both list windows hide it again and the conversation does not move. The fixture
  user belongs to one team, so the team sidebar was not exercised.

The full campaign with its 75-minute soak was **not** run again on this build, and the UI
suite was not run again on the real desktop session. The figures below are those of `10965a8`.

**Full campaign on the last build (`10965a8`, `campaign-final6.json`, 2026-12-05): 41 of 42 pass.**

- K1 fails on idle CPU while minimised only (1.93% under the headless compositor, deferred).
  All 346 soak cycles passed. Memory growth was 4.7% (721 → 755 MiB), inside the budget; earlier
  soaks gave 4.0%, 6.4% and 6.7%, so the figure still varies around the 5% limit.
- Startup passes: the median on a quiet machine is 2147 ms against 3000 ms (`campaign-final5.json`).
  The 3072 ms of `campaign-final4.json` was measured with the machine loaded by other applications
  (load average 3.5–4.9); the build that had passed at 2752 ms measured 3096 ms under that load.

The UI suite (now 142 checks) passes 142 of 142 on the real desktop session with the screen
unlocked and frames shown on screen, and 142 of 142 headless, both on `10965a8`. The redesign
checks pass 34 of 34 headless on `10965a8`. On the real desktop they were last run before the window
guard and passed 32 of 34: C2 and K1 fail there on focus after a simulated click.
**Checked by hand by the user (2026-12-05):** with real clicks the header buttons bring the right
window to the front (focus log of `bench/e2e/focuswatch.mjs`); the two failures are a limit of
simulated clicks on GNOME, not a defect.

**Defect found by the user in that manual check, fixed (`windows.ts`):** a direct conversation was
shown inside the Channels window. Nothing kept a window to its own kind of conversation.

- *First fix (`96cb2d5`), wrong.* It sent every conversation of the other kind to the other
  window. In the next full campaign (`campaign-final5.json`, 41 of 42) it got into a back-and-forth
  with the web app: about 190 redirects in 9 seconds, each time, and 5 soak cycles failed ("dms:
  the conversation did not open"). This version was on GitHub for about two hours.
- *Second fix (`10965a8`).* A window is corrected at most twice in ten seconds (back to its last
  own conversation, then to the first entry of its list) and is then left alone, with a warning in
  the log. A conversation of the other kind is opened in the other window only when the user acted
  in the first window in the three seconds before; otherwise the change is undone quietly.
- *What the campaign showed.* In `campaign-final6.json` the guard acted 7 times, always in the
  Channels window, never after a user action, each time about 3.5 s after a pop-out window was
  closed, and never reached its limit. So the web app does move the Channels window to a direct
  conversation by itself; that is very likely what the user saw. Why it does so is not established
  (hypothesis: it falls back to the conversation last viewed, which the windows share). The guard
  corrects the effect; the cause is still in place.

Five checks in the UI suite cover the guard, in both directions, with and without a user action,
and its limit. The packaged build was not rebuilt.

The packaged build's higher CPU in the first minutes after launch (1.39% in minutes 2–10, 0.24%
settled) was accepted by the user as settling time; it is no longer counted against the verdict.

**Intervention needed:** none to continue. Anything that has to be seen on the monitor itself
needs the screen unlocked.

**Initial verdict (separate): FAIL** — 28 PASS, 10 FAIL, 1 BLOCKED on commit `d9da653`.

## Builds, fixture, time

| | |
|---|---|
| Initial commit | `d9da653` |
| Final product commit | `a26aa99` for the verdict below; `476a433` adds the follow-up at the end |
| Final harness commit | `97ed163` (the fifth campaign ran on it) |
| Application | Electron 45.2.1, production bundle (`npm run build-prod`), GPU on |
| Server | `mm-mock` at `http://10.106.248.197:8065`, reached through a loopback relay (port 18065) |
| Accounts | `tester` on the desktop; `alice`, `bob`, `carol` plus generated users as correspondents |
| Fixture | 10 direct conversations, 10+ channels (quiet request, busy chatter, muted, archived, left, threads, attachments, hostile text), rebuilt for each run and removed afterwards |
| Profile | disposable and signed out at the start of every run; login through the normal login page |
| Initial campaign | 2026-12-03 03:29:27 – 06:29:27 UTC, exactly 180 minutes, no product change inside it |
| Repair and verification | 2026-12-03 06:29 UTC – 2026-12-04 00:00 UTC, about 17.5 hours, five full verification campaigns |
| Messages checked for exact delivery | 945 in the final campaign, none lost or duplicated |

The default profile and `chat.canonical.com` were never used. No credential, cookie, token or raw
message text is in the committed results.

The campaign drives the production bundle unpackaged, because the packaged build disables the
inspector that the harness needs to identify native windows. The packaged build is checked
separately (see [Packaged build](#packaged-build)).

## Budgets

Fixed in `bench/e2e/budgets.mjs` before any product change, and not changed since.

| Budget | Limit | Initial (`d9da653`) | Final (`a26aa99`) | Holds |
|---|---|---|---|---|
| Quiet idle CPU, foreground (start / end of soak) | < 1% of one core | 2.02% / 2.91% | 0.64% / 0.66% | yes |
| Quiet idle CPU, minimised | < 1% of one core | 3.59% ¹ | 1.72% (1.13–1.22% in earlier runs) | **no** |
| Soak memory growth, first to last idle checkpoint | ≤ 5% | 13.9% (808 → 920 MiB) | 3.9% (803 → 834 MiB) | yes |
| Startup, median | ≤ 3000 ms | 2314 ms | 2393 ms | yes |
| Open a list window first time, p95 | ≤ 1500 ms | 93 ms | 104 ms | yes |
| Raise an open window, p95 | ≤ 400 ms | 47 ms | 53 ms | yes |
| Switch conversation, p95 | ≤ 2500 ms | 347 ms | 348 ms | yes |
| Dashboard link to exact message, p95 | ≤ 4000 ms | 638 ms | 596 ms | yes |
| Send to server, p95 | ≤ 3000 ms | 3126 ms | 780 ms | yes |
| Incoming message to list reorder, p95 | ≤ 3000 ms | 723 ms | 745 ms | yes |

¹ Measured under Weston, which could not really minimise or restore a window; the final figures are
under labwc, which can. The two minimised figures are therefore not a like-for-like comparison.

Final soak: 342 mixed cycles (684 messages sent), no failed cycle, renderer count unchanged, 1 of
the sends needed a retry.

## Coverage matrix

| Case | Area | What it checks | Initial | Final |
|---|---|---|---|---|
| L1 | Login | wrong password refused, nothing private shown | PASS | PASS |
| L2 | Login | login as `tester`, identity and first sync | PASS | PASS |
| L3 | Login | session expiry returns to login and clears content | FAIL | PASS |
| L4 | Login | login again, sign out clears every window | PASS | PASS |
| S1 | Login | list windows share the session | PASS | PASS |
| W1 | Windows | six navigation paths, one native window per view | PASS | PASS |
| W2 | Windows | same view opened twice at once gives one window | PASS | PASS |
| W3 | Windows | opened window takes focus | BLOCKED | PASS |
| W4 | Windows | minimise/restore, close/reopen orders, Main closed first | FAIL | PASS |
| W5 | Windows | list window closed while loading: no stray window, no error | (added) | PASS |
| W6 | Windows | conversation never covers the list | (added) | PASS |
| M1 | Messaging | channel post, DM, thread reply arrive once | PASS | PASS |
| M2 | Messaging | incoming message shown and marked unread | PASS | PASS |
| X1 | Messaging | Unicode, multiline, long, attachment, burst | PASS | PASS |
| X2 | Messaging | draft survives activity and rapid switching | PASS | PASS |
| Z1 | Messaging | every campaign message exists exactly once | PASS | PASS |
| C1 | Configuration | profile field and status edited from Main | PASS | PASS |
| C2 | Configuration | N and M apply at once; invalid input refused | PASS | PASS |
| D1 | Recent DMs | ordering by latest message | PASS | PASS |
| D2 | Recent DMs | N / N+1 boundary, unread transitions | FAIL ² | PASS |
| R1 | Channels | direct request outranks chatter; reasons and links | FAIL | PASS |
| R2 | Channels | M / M+1 boundary; handled request drops | PASS | PASS |
| R3 | Channels | muted below unmuted; archived and left disappear | FAIL | PASS |
| A1 | Model | each task to its model; DM privacy setting respected | PASS | PASS |
| A2 | Dashboard | topics, duplicate and completed actions, links | FAIL | PASS |
| A3 | Dashboard | edited and deleted evidence | PASS | PASS |
| A4 | Dashboard | links reach the exact message | PASS | PASS |
| A5 | Model | windows do not multiply analysis | PASS | PASS |
| A6 | Model | malformed, rate-limited, fabricated, injected answers | PASS | PASS |
| Z3 | Model | traffic only to the relay and the model stub | PASS | PASS |
| E1 | Concurrency | settings changed under traffic, view closed during analysis, access revoked | FAIL | PASS |
| F1 | Recovery | server unreachable for 25 s | PASS | PASS |
| F2 | Recovery | acknowledgements delayed 4 s | PASS | PASS |
| F3 | Recovery | model endpoint outage, analysis resumes | FAIL | PASS |
| F4 | Recovery | mock server restart | PASS | PASS |
| F5 | Recovery | crashed conversation renderer | PASS | PASS |
| F6 | Recovery | abrupt termination | PASS | PASS |
| Z2 | Recovery | clean restart, graceful shutdown | PASS | PASS |
| K1 | Resources | 75-minute soak (10 idle, 20 mixed, 10 minimised, 25 mixed, 10 idle) | FAIL | **FAIL** (minimised idle CPU only) |
| Q1 | Resources | responsiveness budgets | FAIL ² | PASS |
| Q2 | Resources | memory returns when list windows close | PASS | PASS |
| Z4 | Resources | no uncaught error in the whole session | (added) | PASS |

² Harness defects, not product defects: D2 was a race in the harness; the Q1 send figure came from
the harness pressing Enter before the web app accepts it (see Caveats).

## Confirmed issues and their fixes

| Issue (initial campaign) | Fix | Commit | Verified by |
|---|---|---|---|
| Channel without recent posts had no link | every ranked channel gets a link | `934b064` | R1 |
| Muted channel ranked like an unmuted one | muted channels rank only by what is addressed to the user | `934b064` | R3 |
| Same topic raised in two places listed twice | topics merge across places | `934b064` | A2 |
| Link pushed to a window during reopen was lost | navigation deferred until the view is ready | `c787312` | E1 |
| Analysis did not resume after a model outage | endpoint back-off no longer blocks the job | `c787312` | F3 |
| Revoked session left content on screen | 401 or removed cookie takes the sign-out path | `c787312` | L3, W4 |
| `saveSettings(null)` silently reset the settings | invalid settings refused | `c787312` | C2 |
| Closing a list window within 4 s of opening raised an error dialog | timer cancelled with the window | `c787312` | W5, Z4 |
| Idle CPU 2–3% in the foreground | views frozen after 60 s without activity, polling reduced, unchanged state not broadcast | `c787312` | K1 foreground 0.64% / 0.66% |
| Conversation covered the list after loading | list window layout | `db25df4` | W6 |
| Woken views stayed hidden, so conversations missed new messages (found in the first verification run, caused by the freezer) | a woken view is shown again; garbage collected before freezing | `bea8f47` | K1: 342 cycles, none failed |
| Freeze → pointer-leave event → wake loop, idle CPU 8–11% (second verification run, caused by the freezer) | pointer events caused by the freeze itself are ignored | `a9c115b` | K1 foreground idle |
| Memory growth 13.9% over the soak | garbage collected before freezing; the remaining step is the web app's cache of conversations already shown, which levels off | `bea8f47` | K1 growth 3.9% |

`a26aa99` adds a trace of what wakes a sleeping view (`MM_BOOSTED_FREEZE_TRACE=1`) and changes no
behaviour. Unit tests: 1780 pass.

## The open item: idle CPU while minimised

Final soak, minimised checkpoint, 8 minutes: 1.72% in total, of which the GPU process 1.08%, the
main process 0.21%, two conversation views 0.19% and 0.18%. In the foreground the same GPU process
uses 0.02%.

What was established:

- A Wayland protocol trace of the application (`WAYLAND_DEBUG=1`) shows that when labwc minimises a
  window, the application commits one last frame and asks for a frame callback and presentation
  feedback. labwc answers neither for as long as the window stays minimised, and it does not send
  the `suspended` window state. The application sends nothing further to the compositor.
- During that time the GPU process's frame timer keeps running at about 120 ticks a second, waiting
  for the frame that is never acknowledged. This happens with view freezing switched off as well, so
  the freezer is not the cause.
- On Wayland a compositor-side minimise is not reported to the application, so the application
  cannot tell that it is minimised unless the compositor sends `suspended`.

What was not established: whether GNOME behaves like labwc here. GNOME's compositor is known to send
`suspended` to hidden windows, and Chromium stops drawing when it receives it, but this was not
measured, because the instructions for this session rule out a nested GNOME shell and require asking
before launching anything on the real desktop.

Options if the real desktop shows the same excess:

1. Accept it as a compositor-specific cost (about 0.5–1% of one core while minimised).
2. An application-side workaround: detect that frames are no longer presented and stop the window's
   drawing. It would have to guess at a state the platform does not report, and it risks leaving a
   window blank after restore — the kind of defect the first verification run found with the freezer.
3. Report it upstream to Chromium/Electron (frame timer keeps running while a frame callback is
   outstanding).

## Packaged build

Rebuilt from the final commit (`npm run package:linux`; the x64 package was produced, the arm64
cross-build stopped because this machine has no arm64 compiler). Checked with
`bench/e2e/packaged.mjs` under labwc, foreground only, because the packaged build has no inspector
and the harness cannot minimise its windows.

| Measure | Budget | Packaged build |
|---|---|---|
| Startup, median of 5 | ≤ 3000 ms | 2237 ms and 2289 ms (two runs) |
| Open list windows | ≤ 1500 ms | 44 ms and 86 ms |
| Idle CPU, 8 minutes starting 2 minutes after launch | < 1% | **1.39%** (both runs) |
| Idle CPU, starting 12–14 minutes after launch | < 1% | 0.23% and 0.24% (two runs) |
| Memory, three windows | — | 763 MiB PSS |

The check as written **fails on idle CPU**, and the minute-by-minute series
(`bench/results/packaged-series.json`) shows why. The views freeze 60 s after the windows open. Over
the following five minutes the three conversation renderers do about 6 s of CPU work in bursts
(garbage collection before freezing, then Chromium discarding memory of the frozen pages):

| Minute after windows open | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| CPU, % of one core | 28 | 1.39 | 5.59 | 1.84 | 0.21 | 1.12 | 1.44 | 0.23 | 0.26 | 0.24 | 0.33 | 0.19 |

From minute 8 the application stays at 0.2–0.3%, almost all of it the main process. So the packaged
build's steady idle is well inside the budget, but a window that starts two minutes after a fresh
launch catches the cost of going to sleep and averages above 1%. The soak's idle checkpoints, taken
the same way later in a session, include the same kind of bursts and average 0.64–0.66%. The
unpackaged bundle was not measured minute by minute after a fresh launch, so whether it behaves
identically there is not established.

This is reported as it was measured and not counted as passed. It needs a decision: either the
going-to-sleep cost is accepted as part of settling (then the check should measure after it), or it
is to be reduced, for example by dropping the garbage collection before freezing — which was added
to keep memory growth under 5% and would have to be re-verified with a full soak.

## Follow-up: helper pages on demand (`476a433`)

Made after the verdict above, at the user's request, to reduce memory. Every window kept two helper
pages alive, each with a renderer process of its own: the loading screen and the view that shows a
link's address. They now exist only while needed (the loading screen until 30 s after it has gone,
the address view until a minute after the last link).

Verified with a full campaign and a second 75-minute soak on this build, plus
`bench/e2e/helperviews.mjs` (no helper renderer 45 s after the windows open; the address view
appears for a link and is gone 65 s later). Unit tests: 1786 pass.

| Measure | Before (`a26aa99`) | After, full campaign | After, second soak |
|---|---|---|---|
| Cases | 41 pass, 1 fail (K1) | 41 pass, 1 fail (K1) | soak only |
| Renderer processes, three windows idle | 12 | 6 | 6 |
| Memory, first idle checkpoint | 803 MiB | 695 MiB | 728 MiB |
| Memory, last idle checkpoint | 834 MiB | 754 MiB | 746 MiB |
| Soak memory growth (budget 5%) | 3.9% | **8.5%** | 2.5% |
| Idle CPU foreground, start / end | 0.64% / 0.66% | 0.49% / 0.52% | 0.54% / 0.49% |
| Idle CPU minimised (budget 1%) | 1.72% | 1.30% | 1.13% |
| Soak cycles, failed | 342, 0 | 329, 0 | 377, 0 |
| Startup median / p95 | 2393 / 2686 ms | 2645 / 3489 ms | — |
| Switch conversation, median / p95 | 243 / 348 ms | 383 / 596 ms | — |

What this shows and does not show:

- Memory with three windows is about 80–110 MiB lower (10–13%).
- The growth budget failed in one of the two runs on this build. The two runs end at the same level
  (754 and 746 MiB) and differ at the first checkpoint (695 and 728 MiB); the difference is in the
  three Mattermost conversation pages, which this change does not touch. So the growth figure
  varies between runs by more than the budget allows for, and a single run of it — including the
  3.9% above — is weaker evidence than it looked.
- The full campaign on this build ran in the daytime while the machine was in use (load average
  about 6); the earlier ones ran overnight. Its slower timings are within budget, but whether the
  change itself costs any latency is not separated from that load.
- The verdict is unchanged: BLOCKED, for the same two idle-CPU items.

## Real desktop (GNOME)

Measured with the user's permission on the real session (GNOME Shell 50.1, Wayland): a test
instance with a disposable profile against `mm-mock`, three windows, `bench/e2e/desktopidle.mjs`.

| Idle CPU, percent of one core | Before `8dd2b1d` | With `8dd2b1d` |
|---|---|---|
| Foreground | 2.0–2.3% | 0.25% |
| Minimised | 4.5–8.6% | 0.24% |
| GPU process, minimised | 0.02–0.07% | 0.02% |

- **A defect the headless runs could not show.** While somebody is active on the machine, the
  desktop sends every view a "user is active" update each minute. Each update counted as the view
  being used, so the views never went to sleep. A headless session has no system idle time, so the
  update was never sent there. Fix: sleeping views are not woken for it, and the background service
  reports the activity to the server instead (`user_update_active_status`).
- **The compositor question is answered.** The GPU process stays at 0.02% when minimised on GNOME;
  the frame-timer cost described above belongs to labwc.
- Not verified: a compositor-initiated minimise (Super+H) — the measurement minimised the windows
  the way the title-bar button does; and that the account stays "online" over a long period with
  the views asleep (the server accepts the message; the long-run effect was not observed).

## Header buttons (`71f6181`)

At the user's request the web app's product menu (grid button, "Mattermost / TEAM EDITION", its
dropdown) and the back and forward arrows are hidden in every window. Checked with
`bench/e2e/headerprobe.mjs` in all three windows.

## Final campaign (`8dd2b1d`)

`campaign-final2.json`: 41 pass, 1 fail (K1), 87 minutes, 330 soak cycles with no failed cycle.

| Measure | Result | Budget |
|---|---|---|
| Idle CPU foreground, start / end of soak | 0.56% / 0.56% | < 1% |
| Idle CPU minimised (labwc) | **1.35%** | < 1% |
| Soak memory growth | **6.1%** (721 → 765 MiB) | ≤ 5% |
| Startup median / p95 | 2752 / 3077 ms | median ≤ 3000 ms |
| Open list window first time, p95 | 94 ms | 1500 ms |
| Raise an open window, p95 | 70 ms | 400 ms |
| Switch conversation, p95 | 585 ms | 2500 ms |
| Dashboard link, p95 | 726 ms | 4000 ms |
| Send, p95 | 918 ms | 3000 ms |
| Incoming message to list reorder, p95 | 786 ms | 3000 ms |

## Soak memory growth

| Soak | Build | First idle | Last idle | Growth |
|---|---|---|---|---|
| Fifth verification run | `a26aa99` | 803 MiB | 834 MiB | 3.9% |
| Helper pages on demand, full campaign | `476a433` | 695 MiB | 754 MiB | 8.5% |
| Helper pages on demand, second soak | `476a433` | 728 MiB | 746 MiB | 2.5% |
| Final campaign | `8dd2b1d` | 721 MiB | 765 MiB | 6.1% |

Where the growth of the final campaign is (44 MiB):

- **The channel page used for the checkpoints, about 15 MiB.** It shows 1291 elements at the first
  checkpoint and 2213 at the last, because the soak itself posts into that channel and the web app
  then shows more messages. The element count is the same at the minimised checkpoint and the last
  one in every run (about 2200), which suggests it fills up and stops. In the one soak that passed
  with margin (2.5%), the checkpoint pages were already that full at the first checkpoint. So the
  two checkpoints are not fully equivalent, and that is a weakness of the test, not yet shown to be
  a product defect.
- **The main process, about 13 MiB, in every one of the four soaks** (123 → 137, 123 → 139,
  130 → 143, 130 → 145 MiB). Its JavaScript heap is flat (17–19 MiB), so this is native memory.
  Not explained. It is the part that could be a slow leak.
- The rest is spread over the two other conversation pages.

### Longer soak (`campaign-final2-long.json`)

The standard soak followed by two more rounds of 25 minutes of activity and 10 minutes idle, in one
session (829 cycles, no failed cycle). The extra rounds take no part in the case's verdict.

| Checkpoint | Total | Main process | Renderers | GPU | Idle CPU |
|---|---|---|---|---|---|
| First idle | 736 MiB | 123 MiB | 454 MiB | 95 MiB | 0.55% |
| Minimised (labwc) | 737 MiB | 133 MiB | 444 MiB | 97 MiB | 1.26% |
| Last idle of the standard soak (75 min) | 745 MiB | 140 MiB | 447 MiB | 93 MiB | 0.61% |
| After one more round (110 min) | 767 MiB | 147 MiB | 462 MiB | 94 MiB | 0.57% |
| After two more rounds (145 min) | 790 MiB | 152 MiB | 481 MiB | 94 MiB | 0.56% |

- The standard soak grew 1.2% in this run, inside the budget. That it passed here and failed in the
  full campaign confirms the figure depends on how full the checkpoint pages are at the first
  checkpoint.
- **Memory does not level off.** It rises by about 22 MiB per extra round, 7.3% from the first
  checkpoint to the last after 145 minutes.
- **The main process grows at every checkpoint** (123 → 152 MiB, about 6 MiB per half hour of
  activity), with a flat JavaScript heap. This is a confirmed slow growth in native memory and its
  cause is not known. It is the open issue behind the verdict.
- The conversation pages grow too in the extra rounds (447 → 481 MiB) while showing the same number
  of elements; their JavaScript heaps rise by a few MiB each. This is inside the upstream web app
  and may be its store of received messages; not investigated.
- The load is heavy compared with normal use: a conversation switch and two incoming messages every
  few seconds for 105 of the 145 minutes. How fast memory grows in ordinary use was not measured.

### Cause found: notifications kept by the main process (`dae7e24`)

A probe (`bench/e2e/mainleak.mjs`) repeats one kind of activity at a time and reads the main
process's memory around it. Idle time, harness polling and window reopening cost nothing
measurable; incoming messages cost about 130–200 KB each. Upstream keeps every mention notification
in a map until the desktop reports it closed, which a silent or unattended session never does. The
fix closes the oldest beyond 30. With it, 120 messages cost 196 KB each in the first round (filling
the 30), then 32 and 18 KB each in the next two rounds (`mainleak-cap.json`). A residue of 2–4 MiB
per 120 messages and about 6–7 MiB per 120 conversation switches is not explained. One more small
source is known and not fixed: the idle freezer adds a window-focus listener on each timer restart.

### Confirming soak after the notification fix (`campaign-final3.json`)

Build `98a1708`, headless labwc, standard soak plus one extra round (444 cycles in the last mixed
phase, no failed cycle).

| Checkpoint | Total | Main process | Renderers | Idle CPU |
|---|---|---|---|---|
| First idle | 705 MiB | 122 MiB | 427 MiB | 0.62% |
| Last idle of the standard soak | 750 MiB | 140 MiB | 452 MiB | 0.61% |
| After one more round | 764 MiB | 145 MiB | 461 MiB | 0.56% |

- Growth between the equivalent checkpoints is 6.4%: **the budget fails.** Minimised idle CPU was
  1.6%.
- The main process grows 18 MiB in the standard soak and 5 MiB in the extra round (before the fix:
  about 7 MiB per round, without slowing). The slowing fits the cap filling up, but one extra round
  is not enough to say memory levels off.
- The renderers grow 25 MiB, then 9 MiB. As before, part of that is the checkpoint page filling
  with the soak's own messages.

## UI suite on the real desktop session (137 checks at first, 142 now)

`bench/e2e/ui100.mjs` (asked for: 100; written: 137). It signs in to the mock server as `tester`,
seeds edge-case content (a 150-character word, markup and script in a message, Chinese, Arabic and
emoji, multi-line text, a thread, unowned requests, a 44-character channel name, forced tone scores
from −1 to +1) and checks behaviour and drawing: header (8), empty and error states (8), Needs my
reply (14), Open requests by topic (7), Waiting on others (7), What changed (6), last review (10),
the Sentiment switch (11), Conversation tone (15), layout at six widths and two zoom levels (15),
colours, pixels and contrast (8), Settings (8), live changes (7), the other windows (6),
accessibility (3), restart (4). Pixel checks read screenshots (`bench/e2e/pixels.py`).

| Run | Pass | Fail | Result file |
|---|---|---|---|
| Real GNOME session (`BENCH_DISPLAY=desktop`) | 137 | 0 | `bench/results/ui100-desktop.json` |
| Headless Weston | 137 | 0 | `bench/results/ui100-weston.json` |

Both runs were repeated at 142 of 142 on `10965a8`, on the desktop with the screen unlocked.

**Limit of the first desktop run: the screen was locked.** GNOME presents no window while locked (the
page got 1 frame in 2 s). The suite forces each frame by taking a screenshot of the page, so what
was checked is what the application draws, on the real session's GPU and fonts. What the monitor
shows, window decorations and focus were not observed.

**Orange text darkened at the user's request.** The orange `#e95420` on white has a contrast of
3.65:1; small text is asked 4.5:1 (WCAG AA). Text in orange (links, the counter, the active tab) is
now `#c7400f` on a light page (5.0:1) and `#f2703d` on a dark one (5.5:1 or more). Bars, the switch,
the tab underline and the marker of the first request keep `#e95420`. The contrast check, which
failed before (136 of 137), now passes without exception for orange.

Defects the suite found, all fixed and passing on both runs:

| Defect | Cause | Fix |
|---|---|---|
| The Sentiment switch stayed grey when on (since `98a1708`) | A nested style rule compiled to a selector that matches nothing | Selector written out |
| A model that failed was never asked again when two models are in use; the dashboard said "idle" and its tasks (importance, tone) stayed empty | One timer for the earliest pause only; another model's success cleared the error | A resume is planned for every paused model; errors are kept per model; Refresh asks a paused model at once |
| At 520 px wide the Refresh button was cut off | The title row could not wrap | It wraps; smaller title below 600 px |
| "What changed" columns did not line up between rows | Last column sized by its content, per row | Fixed width, long names cut with an ellipsis |
| "Last updated" note at 3.6:1 contrast | Grey too light | Darker grey (about 4.9:1) |
| Tone scores stayed on screen after the model for tone was unassigned, beside the hint to assign one | Cached results shown regardless of the assignment | Results of a task no model may run on a conversation are not shown |

The retry defect stopped the very first pass at check 16. The first complete headless pass had 17
failures: 6 checks from the other five defects, the orange contrast check, and 10 checks that were
wrong in the suite itself (pixel areas below the visible part of the page, text cut by an ellipsis
counted as overlapping or spilling, thresholds for thin text and light lines, a window read before
its list had loaded).

## Caveats

- **Two compositors.** The initial campaign ran under headless Weston, which cannot restore a
  minimised window or give keyboard focus. The "empty message list after restore" seen there was
  Weston, not the product. Verification ran under headless labwc, which does both; W3 became testable.
- **Warm-up and garbage collection in the soak.** The final soak opens every soak conversation once
  before the first checkpoint, and collects the harness's own polling garbage before each memory
  checkpoint (3000 state polls leave 28–53 MiB of collectable garbage in the main page). Without
  these two harness changes the third verification run measured 6.9% growth; with them 3.9%. The
  product was the same in both.
- **Send timing.** The upstream web app ignores Enter for a short time after a conversation opens.
  The harness now waits 1 s after opening before typing, as a person would. Send p95 went from
  3168 ms to 780 ms from that change alone.
- **Fourth verification run is invalid.** Five application instances left over from killed probe
  runs shared the compositor and the binaries. Its results are kept as
  `campaign-verify-aadbfcf-polluted.json` and not used. The harness now removes leftovers first.
- **Minimised idle varies between runs** (1.13%, 1.22%, 1.72%); all are over budget.

## Reproduction

```sh
cd ~/projects/mm-boosted/desktop && npm run build-prod
cd ../bench

# Full campaign (about 90 minutes including the 75-minute soak)
BENCH_COMPOSITOR=labwc node campaign.mjs --label final

# Soak only
BENCH_COMPOSITOR=labwc node campaign.mjs --label soak --only P4

# Idle CPU by process: foreground, minimised, restored
BENCH_COMPOSITOR=labwc node e2e/idlecpu.mjs --no-profile

# Minimised idle with the Wayland protocol trace (application log in $BENCH_HOME/runs/e2e-soakprobe/app.log)
WAYLAND_DEBUG=1 BENCH_COMPOSITOR=labwc node e2e/soakprobe.mjs --idle 5 --cycles 1 --after 60 --settle 100 --minimize

# Packaged build: headline figures, then CPU minute by minute after launch
cd ../desktop && npm run package:linux && cd ../bench && BENCH_COMPOSITOR=labwc node e2e/packaged.mjs
BENCH_COMPOSITOR=labwc node e2e/packaged.mjs --series 12 --starts 1 --idle 240
```

Results: `bench/results/campaign-initial*.json` (initial), `campaign-verify-*.json` (verification
runs; `campaign-verify-a26aa99.json` is the fifth and final one, also kept as `campaign-final.json`),
`campaign-optA.json` and `campaign-optA-soak2.json` (follow-up).
