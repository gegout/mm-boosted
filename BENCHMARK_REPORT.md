# mm-boosted benchmark report

# Phase 3: lighter in use, quiet when minimised, memory given back

**Verdict: PASS.** Both budgets hold on the final build in the full campaign and in an independent repeat of the soak, the functional campaign passes 42 of 42, and each confirmed bottleneck has a verified fix. One measurement asked for was not made: the paired minimised measurement on the real GNOME session (see Gates)****

- Starting build `51bf877` (end of Phase 2), final build `0c2c023` (frozen as `p3final5`); both measured as frozen
  production bundles, unpackaged, on 2026-12-07.
- One machine (Intel Core 7 250H, 20 logical CPUs, Linux 7.0), headless labwc compositor with
  the GPU on (the compositor that produced the earlier CPU failure), mock Mattermost server
  `mm-mock` in a local container, account `tester`, disposable profile, deterministic model
  stub, all traffic through the counting relay.
- Budgets unchanged (`bench/e2e/budgets.mjs`, fixed 2026-12-03): idle CPU below 1% of one
  logical core, foreground and minimised; soak memory growth at most 5% between the first
  and last idle checkpoints (median PSS of the whole process tree over 8 minutes, same
  windows open, analysis queue drained).

## Starting build, final build, difference

Full campaign (`bench/campaign.mjs`, 42 cases, 75-minute soak in one session).

| Measure | Starting build | Final build | Difference | Samples |
| --- | --- | --- | --- | --- |
| Idle CPU, all windows minimised (% of one core) | **1.24** | **0.41** (repeat 0.38) | −0.83 points | one 8-minute window per run; final build measured in two independent sessions |
| Idle CPU, foreground, first / last checkpoint | 0.44 / 0.47 | 0.50 / 0.37 (repeat 0.44 / 0.42) | within noise | 8-minute windows |
| Memory, three windows idle, first checkpoint (MiB PSS) | 698 | 570 (repeat 573) | −128 (−18%) | median of 96 samples |
| Memory, last checkpoint | 742 | 574 (repeat 589) | −168 (−23%) | median of 96 samples |
| Soak growth, absolute and relative | **+44 MiB, 6.3%** | **+4 MiB, 0.7%** (repeat +16 MiB, 2.8%) | budget 5% | 345–410 activity cycles per run, none failed |
| Peak during the soak (end of an activity phase) | 1,080 | 934 (repeat 890) | −146 (−14%) | single readings |
| Main process, first → last checkpoint | 131 → 150 (+19) | 130 → 141 (+11); repeat 128 → 143 (+15) | −8 / −4 MiB of growth | — |
| Renderer processes, three windows | 6 | 3 | −3 | — |
| Mattermost pages (and their websockets) | 3 | 2 | −1 | — |
| Memory, Main alone after the list windows close | 469 | 482 | +13 (+3%) | single readings |
| Startup, signed in, to first sync (ms, median / p95) | 2,160 / 2,211 | 1,993 / 2,160 | −167 ms (−8%) | 10 launches each |
| Open a list window (ms, median / p95) | 66 / 73 (separate run, median / max of 8) | 63 / 108 first open; 58 / 76 reopen | none | final: 10 first opens, 127 reopens in the campaign |
| Raise an open window (ms, median / max) | 6 / 7 | 6 / 7 | none | 18 each, see note |
| Switch conversation (ms, median / p95) | 275 / 426 | 226 / 359 | −49 / −67 ms | 438–442 |
| Send a message, to its presence on the server (ms, median / p95) | 692 / 731 | 646 / 730 | −46 / −1 ms | 200–202 |
| Incoming message to list update (ms, median / p95) | 684 / 729 | 634 / 681 | −50 / −48 ms | 357–361 |
| Dashboard link to the exact message (ms, median) | 638 | 566 | −72 ms | 3 each |

Note on the two window timings: they were taken by a separate short run on both builds
(`openFrom` in `bench/e2e/lib.mjs`, click to the window and its Mattermost view existing). In
the first final campaign the same case (Q1) reported 385 ms median and failed its 400 ms p95
budget; that time was the harness's own new step of working out which page serves which
window, added for the released background view, and not the application. The step is now
outside the measured time. The run is recorded as it happened (`campaign-p3-final.json`: 41
of 42, Q1 failed).

Variation: the campaign takes each CPU and memory figure once. The final build was therefore measured twice, in two separate sessions (`campaign-p3-final5`, the full campaign, and `campaign-p3-final5-repeat`, the soak alone): minimised CPU 0.41% and 0.38%, growth 0.7% and 2.8%, first checkpoint 570 and 573 MiB, last 574 and 589 MiB. No model request was made in any idle or minimised window of either run. Earlier runs
of the same soak on one build differed by up to 30 MiB at the first checkpoint and by 0.2
points of CPU, so differences of that size between builds mean nothing; the ones claimed here
are several times larger.

What did not improve: Main alone is 13 MiB heavier after the list windows close, because the
view that stays is the list view that was last in use, with what it had loaded.

## Gates

| Gate | Result |
| --- | --- |
| Idle CPU while minimised below 1% | Pass: 0.41% and 0.38% in two independent sessions |
| Idle CPU in the foreground below 1% | Pass: 0.50% and 0.37%; repeat 0.44% and 0.42% |
| Soak memory growth at most 5% | Pass: 0.7% (570 → 574 MiB) and, in the repeat, 2.8% (573 → 589 MiB); original definition |
| Functional campaign | Pass: 42 of 42 on the final build (`campaign-p3-final5`, 87 minutes of the 180 allowed) |
| Rewritten scenarios on the final architecture | Pass: `functional` 10/10, `two` 8/8, `dropdown` 8/8 |
| Unit tests, types, lint (`npm run check`) | Pass: 88 suites, 2,045 tests |
| Paired minimised measurement on the real GNOME session | Not made in this phase: the user chose hand-testing only when asked. The earlier measurement on GNOME (0.24% minimised, GPU 0.02%, build `8dd2b1d`) stands; the cause fixed here does not arise there, because GNOME tells a minimised window that it is suspended |

## What was wrong, what was done, what it changed

Each change was measured against the starting build and the build before it, and committed
on its own.

| # | Finding | Change | Commit | Effect, as measured |
| --- | --- | --- | --- | --- |
| 1 | The downloads dropdown, its menu, the loading screen and the link-address view each had a renderer process of their own while alive | They are opened by the page of their window and live in its process | `ee6d639` | All five small surfaces on screen together: +5 renderers and +88 MiB before, +1 and +44 MiB after. First open: dropdown 110 → 58 ms, menu 92 → 59 ms, link address 130 → 57–92 ms. Repeat open unchanged (2 ms). Two runs each |
| 2 | Minimised CPU, first cause: a server view's 15-second housekeeping repaint is never acknowledged by labwc once the window is minimised, and the GPU process retries it at the refresh rate | Only the active window makes that repaint | `eaca9ef` | Paired runs on one build, one list window minimised: GPU process 0.39% with the repaint, 0.02% without. Windows minimised after two minutes of rest: 0.35%, 0.16%, 0.17% in three ten-minute windows |
| 3 | The sidebar check (every 2.5 s in each list view) was a suspect | None needed | — | 29 runs per view before minimising, 4–5 more in the six minutes after (a sleeping view does not run it); those views at 0.008% CPU |
| 4 | Three Mattermost pages for one account: the background page did nothing a list page does not do | A list view speaks for the server and the background view is released; the last list view to close becomes the background view without a reload | `302c5fc` | Three windows idle: 702 MiB → 575 MiB. A list window costs about 40 MiB instead of 140. Websockets of the web app: 3 → 2 |
| 5 | The main page and the two list pages had a renderer each | The list pages are opened by the main page | `302c5fc` | 575 → 555 MiB, renderers 5 → 3 |
| 6 | Memory growth, main process: after two rounds of activity one collection freed 21.6 MiB of its private memory (119.2 → 97.6 MiB); nothing prompted it to collect while idle | It collects once, twenty seconds after the last view went to sleep | `d378471` | Main process at rest over two rounds: 101 → 105 → 132 MiB before, 97 → 99 → 102 MiB after. Soak growth 6.3% → 1.4% (soak-only run, 408 cycles) |
| 7 | The views' debugging interface kept a copy of every network payload | Buffers set to zero | `d378471` | About 10–20 MiB less per view at rest (one run each way; not separated further) |
| 8 | Minimised CPU, second cause: with change 2 the soak still measured 1.14% (GPU 0.73%), because it minimises windows seconds after use and any frame drawn then sticks, not only the housekeeping one | A guard notices a window whose page believes it is visible but gets no frame, maps it again and minimises it from the application's side | `84385f9` | Isolated window that keeps drawing: GPU 0.5–0.6% minimised, 0% after the guard acted. Three windows used and minimised at once: GPU 0.04%. Campaign soak: 1.24% → 0.51% |

Per-state cost of the three windows (`bench/e2e/p3probe.mjs states`, 180 s per state after
120 s of rest, one run per build):

| State | Starting build | View released (`p3arch`) | Final architecture |
| --- | --- | --- | --- |
| Main alone | 445 MiB, 2 renderers | 434, 2 | 433, 2 |
| Main + Direct messages | 587, 4 | 481, 3 | 471, 2 |
| Main + Channels | 580, 4 | 475, 3 | 455, 2 |
| All three | 702, 6 | 575, 5 | 555, 3 |
| All three, each list window closed and reopened | 708, 6 | 591, 5 | not run |

Architectural conclusion on the three server views: the background view was redundant while
a list window was open and is released; the two list windows keep separate live pages,
because they must show and accept typing in two conversations at once (checked by scenario
`two`: independent drafts, scroll positions, simultaneous sending). What the two remaining
pages still duplicate (the web app's own data and websocket, one each) is inside the web app
and was left alone. The model analysis and the lists were already computed once, in the main
process (scenario `functional` F10: no conversation analysed twice).

## Still true, and not fixed

- Each Mattermost page grows by a few MiB for every few minutes of heavy activity (the web
  app's store of received messages). Over the 75-minute soak this now stays inside the
  budget; it is not bounded.
- The main process still grows 11 to 15 MiB over the soak after its idle collection.
- The guard acts on a compositor's silence. It was verified on labwc. On GNOME it has
  nothing to do; other compositors were not tested.
- Peak memory during activity is 934 MiB against 570 at rest: a page gives back what it no
  longer needs only when it goes to sleep, a minute after the last activity.

## Failed and discarded runs (all on record in `bench/results/`)

- `campaign-p3-baseline`: 40 of 42. K1 (the two budgets). A6 failed on a check that read a
  list entry's "model" mark, which the Phase 2 requests task also sets; the check now tests
  what it names.
- `campaign-p3-soak-gc` (soak only, build before the guard): growth 1.4%, minimised CPU 1.14%,
  failed. This is what showed change 2 to be insufficient.
- `campaign-p3-final`: 41 of 42, Q1 failed on the harness's own identification time (see the
  note above).
- First memory-cycle runs used rest periods too short for the views to go to sleep and were
  stopped; a first per-window minimise run measured before the views slept and a probe
  reported fractions as percent. Neither is used.
- `campaign-p3-final-repeat` (build `84385f9`): 41 of 42. K1 failed: four model requests in
  the minimised window, and minimised CPU 0.95% with the GPU process busy (the guard, then
  triggered by loss of focus only, had not acted). Two causes, two fixes: messages leaving
  the 72-hour window no longer cause a new analysis (`2e7ea89`), and the guard watches every
  window for its whole life (`5961787`).
- `campaign-p3-final2` (stopped) and `campaign-p3-final3`: failures in A5, F6, L3, L4, W4, W5.
  A5 was real: in a conversation longer than the 80 messages a model is given, older
  messages entering and leaving a fetch changed the fingerprint and caused requests
  (`2dc1b0f`). A page opened for a list window closed before it existed is now let go in a
  hidden window (`bf1c027`). W5 and W4 ("the compositor shows 2 windows") were the harness:
  the application of the stopped run was still alive in the same headless compositor and
  was counted. The `campaign-p3-dbg-*` runs are the diagnosis of these; several of them were
  taken with that leftover instance present and their timings are not used.
- The guard now does nothing while any window of the application has the focus
  (`ca157b1`): a fully covered window gets no frames either and must not be minimised. A
  minimised window is therefore settled only once the person leaves the application or
  minimises all of it, which is the state the budget is about.
- `p3-which-focus-hk`: one run still showed the GPU process busy (0.38%) after change 2; two
  later runs did not. In hindsight this was the second cause (change 8).

## Reproduction

```bash
cd desktop && npm ci && npm run build-prod && cd ..
sh bench/e2e/setup-labwc.sh                                     # once
sh bench/e2e/freeze.sh p3final5                                 # freeze the built bundle under a name
BENCH_COMPOSITOR=labwc node bench/campaign.mjs --label run --variant p3final5     # full campaign, about 90 min
BENCH_COMPOSITOR=labwc node bench/bench.mjs run functional --variant p3final5     # also: dropdown, two
BENCH_COMPOSITOR=labwc node bench/e2e/p3probe.mjs minimized --variant p3final5--busy 1 --windows 3 --seconds 600
BENCH_COMPOSITOR=labwc node bench/e2e/p3probe.mjs states --variant p3final
BENCH_COMPOSITOR=labwc node bench/e2e/p3probe.mjs cycles --variant p3final5--rounds 2 --active 300 --rest 300
BENCH_COMPOSITOR=labwc node bench/e2e/gputick.mjs               # isolated window, GPU process while minimised
```

Switches for controlled comparisons, read by the application: `MM_BOOSTED_NO_HOUSEKEEPING`,
`MM_BOOSTED_NO_UNSHOWN_GUARD`, `MM_BOOSTED_KEEP_BACKGROUND_VIEW`, `MM_BOOSTED_OWN_PROCESS_VIEWS`,
`MM_BOOSTED_NO_IDLE_COLLECTION`, `MM_BOOSTED_NETWORK_BUFFERS` (each `=1`).

---

# Phases 1 and before: upstream against the fork (2026-12-01 and 2026-12-02)

**Verdict: BLOCKED.** One completion gate is open: the 95th-percentile time to reopen a thread
is 5.5% higher in the final build than in the starting fork (665 ms against 630 ms, interval
+2.0% to +8.6%, 32 sessions), which the rule frozen before the work classifies as a regression.
No cause was found, so there is no fix. Every other gate passes.

- Final build tested: `b3313a9` (`gegout/mm-boosted`, `main`).
- Upstream baseline: `mattermost/desktop` at `cc650137a3db`. Starting fork: `f17b83a`.
- Measured 2026-12-01 and 2026-12-02 on one machine (Intel Core 7 250H, 20 logical CPUs,
  Linux 7.0, `powersave` governor), in headless Weston compositors with the GPU on, against
  mock Mattermost servers in local containers.

## Headline

Final run, exact final build. Differences are relative to the build named in the column, with
a 95% bootstrap interval. Negative is better everywhere.

| Metric | Upstream | Starting fork | Final | Final vs starting fork | Final vs upstream | Samples |
| --- | --- | --- | --- | --- | --- | --- |
| Startup to usable composer, busy server, warm profile (ms, median) | 3,128 | 3,135 | 3,030 | −5.7% (−7.7% to −0.5%) | −3.0% (−8.8% to +0.8%) | 30 launches each |
| Startup to usable composer, busy server, cold profile (ms, median) | 3,802 | 3,789 | 3,643 | −3.0% (−7.7% to −1.6%) | −4.9% (−7.2% to −1.7%) | 30 launches each |
| Idle memory, quiet foreground (MiB PSS, mean of window medians) | 541 | 516 | 511 | −1.0% (−7.4% to +2.6%) | −5.5% (−7.0% to −4.6%) | 3 ten-minute windows |
| Idle CPU, quiet foreground (% of one core, mean) | 1.83 | 2.99 | 0.69 | −2.30 points (−2.68 to −1.79) | −1.14 points (−1.27 to −1.00) | 3 ten-minute windows |
| Revisit a channel, p95 (ms) | 437 | 432 | 425 | −1.7% (−3.6% to +2.2%) | −2.8% (−6.9% to +2.3%) | 1,920 operations in 32 sessions |
| Send a message, p95 (ms) | 430 | 422 | 432 | +2.2% (−0.7% to +4.3%) | +0.5% (−2.7% to +4.5%) | 1,152 operations in 32 sessions |
| Reopen a thread, p95 (ms) | 646 | 630 | 665 | **+5.5% (+2.0% to +8.6%)** | +2.9% (−1.2% to +6.1%) | 960 operations in 32 sessions |

Independent repeat of the headline runs (fresh launches, 2026-12-02 16:00–19:18 UTC):

| Metric | Upstream | Starting fork | Final | Final vs starting fork | Samples |
| --- | --- | --- | --- | --- | --- |
| Startup, warm (ms, median) | 2,956 | 2,977 | 2,862 | −4.8% (−6.0% to −2.1%) | 10 launches each |
| Startup, cold (ms, median) | 3,567 | 3,593 | 3,513 | −2.2% (−3.7% to −0.2%) | 10 launches each |
| Idle memory (MiB PSS) | 544 | 520 | 508 | −2.4% (−5.9% to +3.0%) | 3 windows |
| Idle CPU (% of one core) | 1.49 | 2.37 | 0.57 | −1.80 points (−2.02 to −1.49) | 3 windows |
| Revisit a channel, p95 (ms) | 427 | 358 | 376 | +4.9% (−3.8% to +16.8%) | 4 sessions |
| Send a message, p95 (ms) | 432 | 416 | 432 | +3.9% (−6.7% to +20.2%) | 4 sessions |
| Reopen a thread, p95 (ms) | 614 | 599 | 562 | −6.3% (−9.9% to −1.4%) | 4 sessions |

## Gates

| Gate | Result |
| --- | --- |
| Startup, warm and cold: no material regression against the starting fork | Pass: improvement in both, in the final run and the repeat |
| Idle memory: no material regression | Pass (upper bound +2.6%; repeat +3.0%) |
| Idle CPU: no regression, and below 1.0% in each of three windows | Pass: 0.70, 0.69, 0.69% (repeat mean 0.57%) |
| Revisit a channel p95 | Pass: no material regression at 32 sessions |
| Send a message p95 | Pass: no material regression at 32 sessions (inconclusive at 16) |
| Reopen a thread p95 | **Fail: regression by the rule at 16 and at 32 sessions** |
| Functional checks | Pass: upstream 16/16, starting fork 23/23, final 26/26 |
| Soak stability | Pass after repeat and examination; the first soak exceeded the 5% bound (see Soak) |
| Smoke test without a debugging port | Pass on headless Weston (all three builds) and on the real desktop (final) |
| Full matrix on the exact final build, independent repeat of headline runs and soak | Done |

## The open gate: thread reopen p95

| Set | Sessions | Final vs starting fork, p95 |
| --- | --- | --- |
| Final run, sessions 1–10 (2026-12-02 04:21–04:58 UTC) | 10 | 739 vs 686 ms, +7.7% (−1.0% to +13.4%) |
| Final run, sessions 11–32 (19:22–20:50 UTC) | 22 | 579 vs 564 ms, +2.8% (−0.7% to +5.9%) |
| Final run, pooled (the decision) | 32 | 665 vs 630 ms, +5.5% (+2.0% to +8.6%): regression |
| Repeat run | 4 | 562 vs 599 ms, −6.3% (−9.9% to −1.4%) |
| Side comparison, private copies of the binaries | 8 | 555 vs 556 ms |

What is known:

- Medians do not differ (459 ms final, 464 ms starting fork, 450 ms upstream). The difference
  is in the slowest tenth of operations.
- Against upstream the final build is inconclusive (+2.9%, −1.2% to +6.1%). In sessions 11–32
  the final build and upstream are equal at p95 (579 and 580 ms), while the starting fork is
  2.8% faster than upstream (−5.0% to −1.1%). So the starting fork had a slightly shorter tail
  than upstream on this operation and the final build does not.
- Every operation was about 20% slower in sessions 1–10 than in the later ones, for all builds.
  The host was equally busy (23–24%). The reason for the two regimes is not known, and the
  first ten sessions could not be shown to be invalid, so they are kept.
- The final build does less work per thread reopen: style recalculation 84 ms against 148 ms,
  total main-thread task time 868 ms against 952 ms (90 operations each, `bench/thrprof.mjs`).
  In a CPU profile of 30 further operations no sample fell in code added by the fork (the
  sidebar observer and marking, the cursor-idle handler).
- The one-pixel repaint is ruled out by a direct A/B on the final build: 379 ms with it, 377 ms
  without (medians, 150 operations each). The cursor-idle state never engages during the test,
  which clicks four times a second.

The interaction sessions were extended in stages (10, then 16, then 32) as the frozen rule
prescribes. Before the last extension it was recorded that the decision at 32 would stand
whatever it was. Testing at several stages makes a "regression" call somewhat more likely by
chance than the nominal 5%. The gate stays failed because the rule says so and no cause was
found that would allow a fix.

## Issues, fixes and outcomes

| # | Issue | Origin | Fix | Acceptance test result |
| --- | --- | --- | --- | --- |
| 1 | The text cursor of the focused composer blinks forever, so three processes draw two frames a second while idle | Upstream | `2f71a20`: the blink stops 10 s after the last key or click and resumes on the next | Pass. Quiet idle 0.70, 0.69, 0.69% (upstream 1.83%, starting fork 2.99%). Cursor behaviour checked in the functional suite |
| 2 | The sidebar filter replaced its stylesheet every 2 minutes and on every change of N, restyling the page | Fork | `2f71a20`: hidden channels are marked with an attribute; one constant rule hides them | Pass. Final idle CPU is 1.14 points below upstream. PSS about 10 s after three changes of N: 656 MiB against 1,476 MiB (starting fork) and 712 MiB (upstream). Sidebar checks for N = 5, 15, 25 pass |
| 3 | First open of a lazily created dropdown is slow | Fork | `55bd6a7`: the dropdown is prepared when the pointer or keyboard focus reaches its button | Pass. With the pointer resting 150 ms: 12.5 and 13 ms (starting fork 105 and 154 ms). No dropdown renderer before first use; freed 60 s after closing (renderers 4 → 5 → 4) |
| 4 | With two servers, the first switch to the second one soon after launch waited for a cold load | Fork | `2c65dbb`: deferred servers load right after the current one has loaded | Pass. First switch 3 s after ready: 108 ms (starting fork 1,788 ms, upstream 121 ms). The second server transfers 8.5 kB before the first is usable, against 731 kB in upstream. Startup of the current server 2,337 ms (starting fork 2,340 ms, 5 launches) |
| 5 | Documentation named the wrong settings tab | Fork | `7d2a887` | Pass |
| 6 | `--data-dir` was honoured too late; some files went to the default folder | Upstream | `ddb4977` | Pass. Nothing is created in the default folder |
| 7 | Loading screen and link-preview renderers stay alive all session | Upstream | `05bd5a8`, reverted in `26cc639` | Not fixed. The change saved about 3.4% of idle PSS, below the 5% its test required, so it was reverted rather than the bar lowered |
| 8 | Once frames stop (fix 1), the GPU process keeps about 25 MiB more driver memory | Side effect of fix 1 | `b3313a9`: one invisible pixel is repainted every 15 s while idle | Pass. Quiet idle graphics memory 82 MiB against 81 MiB for the starting fork, with idle CPU still 0.69% |

The application was also made separate from Mattermost Desktop (`ddb4977`: name, ids, data
folder, URL scheme, update feed off). This is not a performance change.

## Scenario matrix (final run)

| Scenario | Upstream | Starting fork | Final | Notes |
| --- | --- | --- | --- | --- |
| Functional checks passed | 16/16 | 23/23 | 26/26 | Fork-only checks do not apply to upstream |
| PSS 5 s after startup (MiB, median of 30) | 720 | 710 | 684 | |
| Processes 5 s after startup | 16 | 14 | 14 | |
| First dropdown open right after startup, no pointer rest (ms) | 15 | 168 | 157 | Residual cost of lazy creation |
| Quiet idle graphics memory (MiB) | 80 | 81 | 82 | |
| Idle CPU with incoming messages (%) | 9.83 | 10.04 | 9.16 | 58 messages per window; 11 notifications raised by each build; 16/16 messages shown; 0 badge mismatches |
| Idle CPU after traffic stops (%) | 1.89 | 3.65 | 0.75 | |
| Idle CPU, one app running alone (%) | 1.88 | 3.19 | 0.73 | |
| Idle CPU, minimized, quiet (%), three sessions | 2.47, 2.40, 2.75 | 3.31, 1.51, 2.43 | 1.41, 2.26, 2.38 | Measured on unpackaged builds with the main-process inspector attached |
| Idle CPU, minimized, messages arriving (%) | about 7 | about 7 | about 7 | |
| Two servers: first switch 3 s after ready (ms) | 121 | 1,788 | 108 | 5 launches each |
| Two servers: first switch after 30 s (ms) | 110–124 | 110–124 | 110–124 | |
| Dropdown first open (ms, two runs) | 16, 15 | 182, 185 | 14, 14 | Final: pointer reaches the button before the press |
| Dropdown reopened after its 60 s expiry, no pointer rest (ms) | 9–10 | 146, 139 | 148, 136 | |
| Renderers: dropdown never opened / open / 70 s after closing | 7 / 7 / 7 | 4 / 5 / 4 | 4 / 5 / 4 | |
| PSS about 10 s after an interaction session with three changes of N (MiB) | 712 | 1,476 | 656 | |
| First visit to a channel, p95 (ms) | 725 | 713 | 711 | |
| First open of a thread, p95 (ms) | 888 | 880 | 918 | +4.3% (−4.0% to +8.6%), inconclusive, secondary |
| Quick switcher to a channel, p95 (ms) | 661 | 782 | 663 | |
| Smoke test, no debugging port, headless | pass | pass | pass | |
| Smoke test, no debugging port, real desktop | – | – | pass | 13 processes, 616 MiB PSS, 1.10% CPU over 60 s, clean exit |

### Soak (36 minutes of mixed activity, then 10 minutes of rest; PSS in MiB)

| Run | Build | Second checkpoint | Last active checkpoint | After rest | Failed operations of 216 cycles |
| --- | --- | --- | --- | --- | --- |
| Final run | Upstream | 628 | 844 (+34%) | 727 | 3 |
| Final run | Starting fork | 751 | 606 | 600 | 0 |
| Final run | Starting fork (copy) | 595 | 617 | 610 | 1 |
| Final run | Final | 716 | 803 (+12%) | 697 (−3%) | 1 |
| Repeat | Upstream | 745 | 659 | 666 | 0 |
| Repeat | Starting fork | 588 | 608 | 605 | 0 |
| Repeat | Starting fork (copy) | 749 | 801 (+7%) | 778 | 0 |
| Repeat | Final | 593 | 608 (+2.5%) | 614 (+3.4%) | 0 |

In the first soak the final build ended 12% above its second checkpoint, outside the 5% bound.
As the rule requires, the soak was repeated and the growth examined. Process and renderer
counts were constant in every run. A step of about 170 MiB appears at a different checkpoint in
a different build each time, including in only one of two identical copies of the starting
fork. A 57-minute probe that recorded the renderer's memory by mapping (`bench/soakprobe.mjs`)
showed the variation is V8's reserved heap (84–324 MiB reserved while 85–167 MiB was in use);
other allocators stayed flat near 70 MiB, used JavaScript heap stayed between 110 and 150 MiB,
and a forced collection returned the renderer to about 250 MiB with no growth from cycle to
cycle. It is a bounded reservation present in all three builds, not a leak introduced by the
fork. The failed operations are quick-switcher timeouts in the test script.

## Residual costs

- Thread reopen p95 against the starting fork: the open gate above.
- The loading-screen and link-preview renderers stay alive (issue 7), about 10 MiB of private
  memory.
- First use of a dropdown without the pointer resting on the button (keyboard shortcut, very
  fast click) still takes about 140–170 ms; upstream takes about 15 ms and pays for a
  permanent renderer instead.
- Minimized idle CPU is above 1% in every build in the suite sessions. With nothing attached
  the final build measured 0.63% against 3.61% (starting fork) and 2.60% (upstream), one
  5-minute run each. What remains is garbage collection and periodic refetching by the server's
  web application.
- With incoming messages, idle CPU is about 9–10% in every build; the work is in the web
  application.
- V8 keeps up to about 170 MiB of heap reserved after bursts of activity, in every build.

## Limitations

- One machine, shared with a desktop session in use. Host load was 5–25% during valid runs.
  A first attempt at the repeat was discarded whole (60 launches invalid, host above 35%).
- Headless Weston, not the user's GNOME session, except for one smoke test.
- PSS divides shared pages among the processes mapping them. The four builds ran side by side
  from separate copies of the binaries, but shared system libraries are still split.
- Three idle windows per build. The starting fork against its own copy is inconclusive on idle
  memory (−1.3%, −8.4% to +6.7%), so a 5% memory difference is at the edge of what this setup
  resolves.
- Interaction sessions were added in stages and at different times of day (see the open gate).
- Two side experiments overlapped suite measurements: a side interaction run during the first
  two idle windows of the repeat (host 18–24%, still valid), and memory probes during the first
  two minimized-idle sessions.
- Minimized idle in the suite was measured on unpackaged builds because minimizing needs the
  main-process inspector.
- The upstream idle memory from the earlier baseline phase is not used: other instances of the
  same executable were running then.
- The cause of issue 8's extra graphics memory is inferred from experiments, not from Chromium
  source.

## Decision rules (frozen 2026-12-01, before any performance change)

Each comparison is a relative difference against the starting fork measured in the same phase,
with a 95% bootstrap interval (paired by launch for startup, resampled by session for
interactions, paired by window for idle).

- **No material regression:** the interval's upper bound is at or below +5% (idle CPU: +0.25
  percentage points).
- **Improvement:** the interval lies entirely below zero.
- **Regression:** the estimate is beyond the margin and the interval excludes zero.
- **Inconclusive:** anything else. More samples are collected (startup 10 → 30 → 60 pairs,
  interaction sessions 4 → 8 → 16 → 32, idle windows 3 → 6 → 9). A result still inconclusive at
  the cap keeps its gate open.

Idle CPU budget: below 1.0% of one core in each of at least three 10-minute quiet windows.
Soak: process and renderer counts constant; PSS at the last active checkpoint within 5% of the
second; PSS after the rest not more than 5% above the second; a trend beyond that is repeated
and examined before it can be called bounded. A unit is invalid and repeated when the host
averaged more than 35% busy, the app held a connection to anything but a mock server or
loopback, a foreground window was not visible, or more than three operations in a session
failed.

Definitions: startup is process spawn to the composer accepting typed text. Idle memory is the
median process-tree PSS over a 10-minute quiet foreground window after 2 minutes of settling.
Idle CPU is process-tree CPU time over wall time in that window; 100% is one logical core.
Interaction time is input event to the first frame after the visible result.

## Reproduction

Requires Node 24, LXD and the build prerequisites of `desktop/`. State lives in
`~/.local/share/mm-boosted-bench` (override with `BENCH_HOME`); nothing touches the default
profile, and the harness refuses any server that is not a local mock.

```sh
# Setup (mock servers, Weston, builds of the variants, signed-in profiles): bench/README.md
node bench/bench.mjs suite final      # full matrix on upstream, starting fork (twice) and final
node bench/bench.mjs run interact2 --phase final --variants upstream,fork0,fork0b,final --fork fork0,fork0b,final --sessions 32
node bench/bench.mjs suite repeat     # independent repeat of the headline runs and the soak
node bench/bench.mjs report && node bench/tables.mjs final && node bench/tables.mjs repeat
node bench/soakprobe.mjs final --minutes 45   # memory by mapping during a soak
node bench/thrprof.mjs final                  # thread reopen: work per operation and CPU profile
```

Sanitized measurements are in `bench/results/` (`final.json`, `repeat.json`, `side-thread.json`,
`final-v1.json`, `repeat-aborted.json`, `baseline.json`). Raw profiles, traces and application
data stay on the test machine.

# Appendix: generated tables, final run

### Decisions under the frozen rule

| Metric | Comparison | Difference | Relative (95% interval) | Decision | n |
| --- | --- | --- | --- | --- | --- |
| Startup, warm | starting fork vs upstream | −20 | −0.7% (−4.8% to +2.4%) | no material regression | 30 |
| Startup, warm | final vs starting fork | −179 | −5.7% (−7.7% to −0.5%) | improvement | 30 |
| Startup, warm | final vs upstream | −94 | −3.0% (−8.8% to +0.8%) | no material regression | 30 |
| Startup, warm | starting fork vs copy | −12 | −0.4% (−2.5% to +3.5%) | no material regression | 30 |
| Startup, cold | starting fork vs upstream | +63 | +1.7% (−2.8% to +2.8%) | no material regression | 30 |
| Startup, cold | final vs starting fork | −114 | −3.0% (−7.7% to −1.6%) | improvement | 30 |
| Startup, cold | final vs upstream | −186 | −4.9% (−7.2% to −1.7%) | improvement | 30 |
| Startup, cold | starting fork vs copy | +8 | +0.2% (−0.8% to +4.9%) | no material regression | 30 |
| Idle PSS | starting fork vs upstream | −24.4 | −4.5% (−7.1% to +0.5%) | no material regression | 3 |
| Idle PSS | final vs starting fork | −5.1 | −1.0% (−7.4% to +2.6%) | no material regression | 3 |
| Idle PSS | final vs upstream | −29.5 | −5.5% (−7.0% to −4.6%) | improvement | 3 |
| Idle PSS | starting fork vs copy | −6.9 | −1.3% (−8.4% to +6.7%) | inconclusive | 3 |
| Idle PSS + graphics memory | starting fork vs upstream | −22.9 | −3.7% (−5.9% to +0.5%) | no material regression | 3 |
| Idle PSS + graphics memory | final vs starting fork | −4.5 | −0.8% (−6.2% to +2.2%) | no material regression | 3 |
| Idle PSS + graphics memory | final vs upstream | −27.3 | −4.4% (−5.7% to −3.7%) | improvement | 3 |
| Idle PSS + graphics memory | starting fork vs copy | −5.6 | −0.9% (−7.0% to +5.8%) | inconclusive | 3 |
| Idle graphics memory | starting fork vs upstream | +1.5 | +1.9% (+0.4% to +2.9%) | no material regression | 3 |
| Idle graphics memory | final vs starting fork | +0.6 | +0.8% (−0.1% to +2.6%) | no material regression | 3 |
| Idle graphics memory | final vs upstream | +2.1 | +2.7% (+2.1% to +3.0%) | no material regression | 3 |
| Idle graphics memory | starting fork vs copy | +1.3 | +1.6% (0.0% to +2.5%) | no material regression | 3 |
| Idle CPU | starting fork vs upstream | +1.16 points | +0.65 to +1.43 points | regression | 3 |
| Idle CPU | final vs starting fork | −2.30 points | −2.68 to −1.79 points | improvement | 3 |
| Idle CPU | final vs upstream | −1.14 points | −1.27 to −1.00 points | improvement | 3 |
| Idle CPU | starting fork vs copy | −0.13 points | −1.06 to +0.43 points | inconclusive | 3 |
| Revisit p95 | starting fork vs upstream | −5 | −1.2% (−5.7% to +2.0%) | no material regression | 32 |
| Revisit p95 | final vs starting fork | −7 | −1.7% (−3.6% to +2.2%) | no material regression | 32 |
| Revisit p95 | final vs upstream | −12 | −2.8% (−6.9% to +2.3%) | no material regression | 32 |
| Revisit p95 | starting fork vs copy | −1 | −0.1% (−2.5% to +3.0%) | no material regression | 32 |
| Send p95 | starting fork vs upstream | −7 | −1.7% (−4.6% to +2.4%) | no material regression | 32 |
| Send p95 | final vs starting fork | +9 | +2.2% (−0.7% to +4.3%) | no material regression | 32 |
| Send p95 | final vs upstream | +2 | +0.5% (−2.7% to +4.5%) | no material regression | 32 |
| Send p95 | starting fork vs copy | −7 | −1.7% (−3.7% to +1.0%) | no material regression | 32 |
| Thread reopen p95 | starting fork vs upstream | −16 | −2.4% (−6.3% to +1.1%) | no material regression | 32 |
| Thread reopen p95 | final vs starting fork | +35 | +5.5% (+2.0% to +8.6%) | regression | 32 |
| Thread reopen p95 | final vs upstream | +19 | +2.9% (−1.2% to +6.1%) | inconclusive | 32 |
| Thread reopen p95 | starting fork vs copy | +4 | +0.6% (−3.2% to +4.6%) | no material regression | 32 |

### Startup detail

**warm profile**, median (interquartile range), 30 launches per build, host 10% busy, invalid launches repeated: 0

|  | Upstream | Starting fork | Starting fork (copy) | Final |
| --- | --- | --- | --- | --- |
| Shell window visible (ms) | 977 (920–1,099) | 935 (887–967) | 925 (903–971) | 910 (870–946) |
| Channel populated (ms) | 2,955 (2,862–3,117) | 2,949 (2,800–3,097) | 2,947 (2,831–3,042) | 2,855 (2,781–2,925) |
| Composer usable (ms) | 3,128 (3,045–3,328) | 3,135 (3,047–3,239) | 3,155 (3,066–3,230) | 3,030 (2,926–3,095) |
| First channel switch after start (ms) | 402 (382–435) | 399 (367–429) | 398 (378–432) | 381 (362–406) |
| First dropdown open after start, no pointer rest (ms) | 15 (14–17) | 168 (156–183) | 167 (156–180) | 157 (152–169) |
| PSS 5 s after usable (MiB) | 720 (718–722) | 710 (708–712) | 717 (714–719) | 684 (682–685) |
| Peak PSS during startup (MiB) | 721 (718–724) | 711 (708–713) | 719 (716–720) | 685 (683–686) |
| Processes 5 s after usable | 16 (16–16) | 14 (14–14) | 14 (14–14) | 14 (14–14) |
| CPU time to usable (s) | 7.5 (7.1–8.1) | 6.9 (6.7–7.1) | 7.0 (6.9–7.2) | 6.7 (6.2–6.9) |
| Received from server (kB) | 0 (0–0) | 0 (0–0) | 0 (0–0) | 0 (0–0) |
| Disk read (MB) | 0.0 (0.0–0.0) | 0.0 (0.0–0.0) | 0.0 (0.0–0.0) | 0.0 (0.0–0.0) |
| Quit to exit (ms) | 106 (105–156) | 107 (106–109) | 106 (105–107) | 106 (105–107) |

**cold profile**, median (interquartile range), 30 launches per build, host 11% busy, invalid launches repeated: 0

|  | Upstream | Starting fork | Starting fork (copy) | Final |
| --- | --- | --- | --- | --- |
| Shell window visible (ms) | 1,308 (1,244–1,324) | 1,262 (1,224–1,305) | 1,219 (1,185–1,302) | 1,200 (1,163–1,237) |
| Channel populated (ms) | 3,575 (3,524–3,664) | 3,618 (3,538–3,745) | 3,573 (3,490–3,641) | 3,463 (3,375–3,563) |
| Composer usable (ms) | 3,802 (3,697–3,892) | 3,789 (3,679–3,941) | 3,748 (3,662–3,814) | 3,643 (3,500–3,728) |
| First channel switch after start (ms) | 434 (410–471) | 390 (364–408) | 390 (370–423) | 402 (386–424) |
| First dropdown open after start, no pointer rest (ms) | 15 (13–17) | 163 (153–175) | 163 (156–174) | 158 (153–166) |
| PSS 5 s after usable (MiB) | 720 (712–725) | 712 (709–715) | 721 (711–723) | 685 (684–686) |
| Peak PSS during startup (MiB) | 721 (713–726) | 713 (710–715) | 721 (712–723) | 686 (685–688) |
| Processes 5 s after usable | 16 (16–16) | 14 (14–14) | 14 (14–14) | 14 (14–14) |
| CPU time to usable (s) | 9.0 (8.6–9.2) | 8.6 (8.0–8.8) | 8.1 (7.8–8.6) | 8.0 (7.6–8.3) |
| Received from server (kB) | 0 (0–0) | 0 (0–0) | 0 (0–0) | 0 (0–0) |
| Disk read (MB) | 0.0 (0.0–0.0) | 0.0 (0.0–0.0) | 0.0 (0.0–0.0) | 0.0 (0.0–0.0) |
| Quit to exit (ms) | 107 (106–107) | 106 (105–106) | 106 (106–107) | 106 (106–106) |

### Idle detail (foreground, side by side)

**quiet** window, 3 sessions, host busy 5.6, 4.9, 4.4%

|  | Upstream | Starting fork | Starting fork (copy) | Final |
| --- | --- | --- | --- | --- |
| CPU, % of one core | 1.83 (1.69, 1.96, 1.83) | 2.99 (3.12, 3.37, 2.48) | 3.12 (2.70, 3.11, 3.54) | 0.69 (0.70, 0.69, 0.69) |
| PSS, MiB | 541 (538, 541, 543) | 516 (501, 502, 546) | 523 (547, 512, 512) | 511 (513, 516, 505) |
| USS, MiB | 387 (385, 387, 389) | 359 (344, 345, 387) | 352 (376, 341, 340) | 355 (357, 358, 349) |
| RSS, MiB | 1,560 (1,556, 1,560, 1,563) | 1,281 (1,268, 1,265, 1,311) | 1,369 (1,392, 1,356, 1,357) | 1,273 (1,273, 1,278, 1,267) |
| Graphics memory, MiB | 80 (80, 80, 80) | 81 (82, 82, 80) | 80 (80, 80, 80) | 82 (82, 82, 82) |
| Processes | 13 (13, 13, 13) | 10 (10, 10, 10) | 10 (10, 10, 10) | 10 (10, 10, 10) |
| PSS drift over the window, MiB | -3.4 (-6.0, -2.7, -1.5) | -13.5 (-41.7, -6.9, 8.0) | 67.0 (75.7, 63.8, 61.6) | -0.6 (0.1, 1.0, -3.1) |

**traffic** window, 3 sessions, host busy 6.9, 6.2, 6.1%, incoming messages per window 58, 58, 58 (mentions 5, 5, 5, direct 11, 11, 11)

|  | Upstream | Starting fork | Starting fork (copy) | Final |
| --- | --- | --- | --- | --- |
| CPU, % of one core | 9.83 (9.54, 9.71, 10.24) | 10.04 (10.28, 10.22, 9.60) | 10.03 (9.84, 9.96, 10.29) | 9.16 (8.79, 9.64, 9.06) |
| PSS, MiB | 572 (573, 572, 570) | 559 (550, 556, 572) | 561 (562, 561, 561) | 547 (549, 547, 546) |
| USS, MiB | 415 (417, 415, 412) | 398 (389, 395, 409) | 387 (388, 387, 386) | 386 (388, 385, 386) |
| RSS, MiB | 1,658 (1,659, 1,660, 1,656) | 1,392 (1,385, 1,386, 1,406) | 1,483 (1,484, 1,483, 1,483) | 1,378 (1,378, 1,380, 1,377) |
| Graphics memory, MiB | 83 (82, 82, 86) | 86 (82, 84, 90) | 86 (82, 86, 90) | 93 (88, 92, 98) |
| Processes | 14 (14, 14, 14) | 11 (11, 11, 11) | 11 (11, 11, 11) | 11 (11, 11, 11) |
| PSS drift over the window, MiB | 11.4 (51.3, 23.7, -40.9) | -3.3 (-30.1, 38.1, -17.9) | 21.0 (22.3, 27.6, 13.2) | -18.0 (-12.1, -34.2, -7.8) |
| Notifications raised | 11, 11, 11 | 11, 11, 11 | 11, 11, 11 | 11, 11, 11 |
| Messages shown / sent to the open channel | 16/16, 16/16, 16/16 | 16/16, 16/16, 16/16 | 16/16, 16/16, 16/16 | 16/16, 16/16, 16/16 |
| Unread badge mismatches | 0, 0, 0 | 0, 0, 0 | 0, 0, 0 | 0, 0, 0 |

**settled** window, 3 sessions, host busy 5.2, 4.4, 4.8%

|  | Upstream | Starting fork | Starting fork (copy) | Final |
| --- | --- | --- | --- | --- |
| CPU, % of one core | 1.89 (1.84, 1.98, 1.84) | 3.65 (3.43, 3.80, 3.74) | 3.41 (3.51, 3.20, 3.52) | 0.75 (0.96, 0.71, 0.60) |
| PSS, MiB | 571 (569, 575, 569) | 538 (536, 538, 540) | 548 (548, 548, 548) | 542 (542, 542, 543) |
| USS, MiB | 414 (412, 418, 412) | 377 (376, 377, 377) | 374 (373, 374, 374) | 381 (382, 380, 382) |
| RSS, MiB | 1,659 (1,656, 1,663, 1,658) | 1,372 (1,372, 1,370, 1,374) | 1,472 (1,471, 1,472, 1,472) | 1,374 (1,372, 1,375, 1,374) |
| Graphics memory, MiB | 84 (84, 84, 86) | 85 (84, 84, 88) | 85 (83, 83, 88) | 85 (83, 84, 88) |
| Processes | 14 (14, 14, 14) | 11 (11, 11, 11) | 11 (11, 11, 11) | 11 (11, 11, 11) |
| PSS drift over the window, MiB | -11.1 (-34.8, -11.9, 13.5) | -24.6 (-2.0, 2.9, -74.7) | -13.0 (-21.6, -22.1, 4.6) | 5.2 (15.7, 11.1, -11.2) |

### Interaction detail (side by side)

32 sessions, host 24% busy, invalid sessions repeated: 0. Median / p95 in ms (operations).

|  | Upstream | Starting fork | Starting fork (copy) | Final |
| --- | --- | --- | --- | --- |
| Revisit a channel | 269 / 437 (1920) | 254 / 432 (1920) | 258 / 432 (1920) | 256 / 425 (1920) |
| Send a message | 310 / 430 (1152) | 294 / 422 (1152) | 295 / 430 (1152) | 297 / 432 (1152) |
| Reopen a thread | 450 / 646 (960) | 464 / 630 (960) | 462 / 626 (960) | 459 / 665 (960) |
| First visit to a channel | 473 / 725 (320) | 448 / 713 (320) | 449 / 697 (320) | 446 / 711 (320) |
| First open of a thread | 679 / 888 (192) | 672 / 880 (192) | 693 / 967 (192) | 676 / 918 (192) |
| Quick switcher to a channel | 438 / 661 (128) | 475 / 782 (128) | 480 / 724 (128) | 412 / 663 (128) |
| History scroll: older posts loaded (ms, median) | 1,702 | 1,655 | 1,701 | 1,661 |
| History scroll: frames over 50 ms per scroll | 6.1 | 5.9 | 6.0 | 5.8 |
| Image channel scroll: loaded (ms, median) | 1,601 | 1,536 | 1,529 | 1,549 |
| Image channel scroll: frames over 50 ms per scroll | 4.5 | 4.5 | 4.5 | 4.6 |
| PSS right after the workload (MiB, median) | 1,299 | 1,291 | 1,282 | 1,226 |
| PSS about 10 s later, after three changes of N (MiB, median) | 712 | 1,476 | 1,477 | 656 |
| Peak PSS (MiB, median) | 1,324 | 1,452 | 1,468 | 1,265 |
| Failed operations | 0 | 0 | 0 | 0 |

