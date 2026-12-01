# mm-boosted benchmark report

**Status: in progress.** Baseline measurement is running. This file currently holds the
decision rules and per-issue acceptance tests, frozen before any performance change was made
to the product. Results, fixes and the verdict are added as they are verified.

## Decision rules (frozen 2026-12-01, before any performance change)

Frozen at fork commit `f17b83a` ("starting fork"). The only product edits made before this
point are the application-identity changes requested separately (names, ids, data folder,
URL scheme, update feed off, early `--data-dir`); they are not performance fixes and ship
only in the final candidate.

### What is compared

| Name | Build |
| --- | --- |
| upstream | `mattermost/desktop` at `cc650137a3db` (the vendored tree is byte-identical: same git tree hash) |
| starting fork | `gegout/mm-boosted` at `f17b83a`, frozen |
| final | the candidate at the end of this session |

All three are packaged production builds (`npm run build-prod`, `electron-builder --linux dir`),
same Electron 45.2.1, built with the same Node 24.16.0 and GCC 15.2. The starting fork is also
run under a second name (`fork0b`) to measure the harness against itself.

### Primary metrics (busy single-server fixture, GPU on, signed in)

| Metric | Definition |
| --- | --- |
| Startup | Process spawn to composer accepting typed text, warm and cache-cold profile |
| Idle memory | Median process-tree PSS over a 10-minute quiet foreground window, after 2 minutes of settling |
| Idle CPU | Process-tree CPU time over wall time in the same window; 100% = one logical core |
| Interaction p95 | Input event to first frame after the visible result, for revisiting a channel, sending a message and reopening a thread |

Everything else (first-use delays, first visits, scrolling, dropdown lifecycle, background and
traffic idle, two servers, soak) is secondary: reported, and used for the per-issue tests below.

### How a comparison is decided

Each comparison is a relative difference of the candidate against the frozen starting fork
measured in the same phase, with a 95% bootstrap interval (paired by launch for startup,
resampled by session for interactions, paired by window for idle).

- **No material regression:** the interval's upper bound is at or below +5% (idle CPU:
  +0.25 percentage points).
- **Improvement:** the interval lies entirely below zero.
- **Regression:** the estimate is beyond the margin and the interval excludes zero.
- **Inconclusive:** anything else. More samples are collected (startup 10 → 30 → 60 pairs,
  interaction sessions 4 → 8 → 16 → 32, idle windows 3 → 6 → 9). A result still inconclusive
  at the cap is reported as inconclusive and its gate stays open.

Absolute budget, an engineering target rather than a measured fact: quiet foreground idle
CPU below 1.0% of one core, as the mean of each of at least three 10-minute windows.

Soak stability: after warm-up, process count and renderer count constant; PSS at the last
active checkpoint within 5% of the second; PSS after the final 10-minute rest not above the
second checkpoint by more than 5%; any upward trend beyond that is repeated and examined
with retained-object evidence before it can be called bounded.

Functional gate: every functional check passes (message delivery, unread badges, sidebar
contents for N = 5, 15, 25, notifications raised, settings, menus, minimise/restore state,
quit and relaunch, no orphan processes, connections only to the mock servers).

### Invalid runs (declared in advance)

A unit is discarded and repeated when the host averaged more than 35% busy across all cores,
when the app held a TCP connection to anything but a mock server or loopback, when a
foreground window was not visible at a check, or when more than three operations in a
session failed.

### Why the margins need these sample sizes

Baseline against itself (same build, two names), first pass:

| Metric | Samples | Difference between identical builds (95% interval) |
| --- | --- | --- |
| Startup to usable, cold | 10 pairs | −2.2% (−5.7% to +2.1%) |
| Startup to usable, warm | 10 pairs | −11.1% (−13.1% to +2.9%) |
| PSS 5 s after startup, warm | 10 pairs | +0.1% (−0.1% to +4.6%) |
| Channel switch p95 | 4 + 3 sessions | +16% (−12% to +33%) |
| Send p95 | 4 + 3 sessions | −7% (−16% to +8%) |
| Thread open p95 | 4 + 3 sessions | −2% (−14% to +6%) |

The host is a desktop in use (about 20% of 20 cores busy, `powersave` governor), so ten
sequential pairs do not resolve a 5% margin. Two changes follow, applied to all variants
alike in the final phase: startup pairs are raised as in the escalation rule, and interaction
sessions run the variants side by side in separate compositors with a random slot each, so
host load is common to all of them. Channel-switch p95 was dominated by the first visit to
each channel (about 460–680 ms against about 300 ms for a revisit), so first visits and
revisits are reported separately and the revisit is the primary interaction.

## Issue ledger with acceptance tests (defined before each fix)

| # | Issue | Evidence at baseline | Acceptance test |
| --- | --- | --- | --- |
| 1 | Idle CPU above the 1% target in every build: a focused composer keeps the text cursor blinking forever, so the renderer, compositor and GPU process draw two frames a second. | Quiet foreground idle 1.6–1.8% (upstream), 2.4–2.9% (fork). With nothing attached: 1.79% upstream; 0.72% with the composer unfocused; 0.58% focused with cursor animation off. | Quiet foreground idle below 1.0% in each of three 10-minute windows. The cursor still blinks while typing and for 10 s after the last key or click, and resumes on the next one. Interaction latency: no material regression. |
| 2 | The fork replaces the sidebar filter's stylesheet every 2 minutes and on every change of N, even when nothing changed. Each replacement restyles the whole page. | Idle CPU fork 2.61% vs 1.91% with the filter off (1.79% upstream). About 225 ms of main-thread work per replacement. Renderer PSS after an interaction session: 1,263 MiB with three N changes vs 970 MiB with the filter off. | Fork idle CPU not above upstream's by more than 0.25 points in the same windows. No style recalculation when the hidden set is unchanged. After three N changes, end-of-session renderer PSS within 5% of the filter-off run. Sidebar checks for N = 5, 15, 25, DMs and unread badges still pass. |
| 3 | First open of a lazily created dropdown is slow. | Server dropdown first open 195–240 ms (fork) vs 22–25 ms (upstream); after expiry 125–254 ms vs 14–16 ms. | With the pointer resting on the button for 150 ms before the press, first-open median at or below 100 ms. Unopened state still has no dropdown renderer; it is still freed 60 s after closing. |
| 4 | With two servers, switching to the second one soon after launch waits for a cold load. | First switch 3 s after ready: 2,378 ms (fork) vs 210 ms (upstream). After 30 s both about 150 ms. | First switch 3 s after ready at or below half the baseline median. Startup of the current server: no material regression. The second server is still not loading while the first one starts. |
| 5 | The fork's documentation points to the wrong settings tab. | README and FORK_NOTES say Settings → Servers; the controls are under Settings → General. | Documentation matches the tab the functional test finds the control on. |
| 6 | `--data-dir` is honoured too late: some stores still write to the default folder. | A packaged run with `--data-dir` created `app-state.json`, `downloads.json`, `permissions.json`, `secure/` and `logs/` under `~/.config/Mattermost`. | A run with `--data-dir` creates nothing in the default folder. |
| 7 | Two helper renderers stay alive for the whole session although each is needed only briefly: the loading screen and the link-address preview. | With nothing attached, quiet idle: loading screen 20.1 MiB PSS, address preview 16.1 MiB, of 432 MiB for the fork's whole process tree (8.4%), near-zero CPU. | Quiet idle PSS at least 5% below the starting fork, interval excluding zero; two fewer processes in quiet idle. The loading screen still appears on a reload and the address preview still appears when a link is hovered. Startup: no material regression. |
| 8 | Side effect of the fix for issue 1, found while measuring it: once the window stops drawing frames, the GPU process keeps more driver memory, because Chromium frees unused GPU resources after each frame. | Quiet idle graphics memory 103 MiB with the first candidate against 80–84 MiB for the other builds. Same candidate, nothing attached: 108 MiB when idle, 77 MiB with the cursor forced to keep blinking, 77 MiB with one invisible one-pixel repaint every 5 or 15 s (idle CPU 0.74% → 0.66–0.77%). | Quiet idle graphics memory not above the starting fork's by more than 5 MiB in the same windows, with the idle CPU budget of issue 1 still met. |

**Issue 7 outcome (recorded 2026-12-01, before the final measurement):** the fix was built and
measured side by side from separate binaries. Quiet idle PSS was 481 and 487 MiB against
493–512 MiB for the starting fork (about −3.4%), with two fewer processes. That is below the
5% the test requires. The baseline evidence was overstated: the 36 MiB had been measured while
other instances of the same executable were running, which makes PSS attribute shared pages
differently. Measured privately held memory (USS) differed by about 10 MiB. The change is
reverted rather than the bar lowered, and the two helper renderers are listed as a residual
cost.

Further candidates are added here, with their test, before any fix for them is written.
