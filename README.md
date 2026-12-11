# mm-boosted

A fork of the [Mattermost Desktop](https://github.com/mattermost/desktop) app for one
person on one server: three windows built around what needs your attention, on a lighter
runtime.

## What's different from upstream

- **Three windows.** *Main* holds your profile, all mm-boosted settings and a dashboard of
  key topics and open actions, each linked to its message. *Direct messages* shows your N
  most recent conversations. *Channels* shows the M channels most relevant to you, with the
  reason and the discussion behind each rank; channels with unread mentions of you always
  come first, the more mentions the higher. Reading, replying and threads work in both.
- **Start a conversation from the lists.** *New message* in Direct messages, *New channel*
  and *Browse* in Channels open Mattermost's own dialogs in the window. Conversations with a
  message you started and did not send are listed first, under *Drafts* (as the server keeps
  them: a draft appears once you have left its conversation).
- **A dashboard on one screen.** Ten entries a rubric at most, all visible without scrolling
  the page, and next to *Refresh* the tokens the models used per hour today.
  *Needs my reply* starts with the conversations in which the server counts unread mentions
  of you (the red badge of the sidebar), with or without a model.
- **One top bar in every window.** The list windows carry the same bar and header row as
  the main window (Dashboard, Settings, Direct messages, Channels, your account), with a
  search field that searches every conversation or only the one shown. Results open in
  Mattermost's own search panel next to the conversation.
- **Optional model analysis.** Off by default. You add OpenAI-compatible endpoints, choose
  which model extracts topics, extracts actions and scores importance, and decide for each
  endpoint whether it may see direct messages, channels or both. A model can also read what
  is asked of you and by when, in any language. Without a model, channels are ranked by
  mentions, requests (English wording only), unread activity and recency.
- **One server, no tabs.** Upstream's multi-server and tab code is removed.
- **One Mattermost page per list window.** The background page is released while a list
  window is open, and the application's own pages share one renderer: three windows idle
  use about 570 MiB and 3 renderer processes (about 700 MiB and 6 before).
- **One page listens, the other rests.** On a busy server every Mattermost page works on
  every event, all day. One page keeps listening (notifications, unread counts). The page
  of a window you have not used for five minutes disconnects and sleeps; it wakes when you
  come back, and at most every three minutes when something arrives in the conversation it
  shows. A page that stops responding is reported in the log and, after 45 seconds, loaded
  again where it was.
- **Quiet when minimised**, also under compositors that do not tell a window it was
  minimised (0.4% of one core, budget 1%), and memory is given back once the windows are
  idle (0.7% to 2.8% growth over a 75-minute soak, budget 5%). Figures, method and every
  failed run are in [`BENCHMARK_REPORT.md`](BENCHMARK_REPORT.md).
- **Fewer processes at startup.** The downloads dropdown and downloads
  menu renderers are created when needed (starting as the pointer reaches their button) and
  freed a minute after close, instead of living from launch.
- **Quiet when idle.** The text cursor stops blinking after 10 seconds without input, so an
  idle window stops drawing frames.
- **Modern build targets.** Bundles are compiled for the Electron and Node versions
  actually shipped.

Full details, design choices and known limits are in
[`desktop/FORK_NOTES.md`](desktop/FORK_NOTES.md). The analysis that led here is in
[`EFFICIENCY_OPTIONS.md`](EFFICIENCY_OPTIONS.md).

## A separate app from Mattermost Desktop

mm-boosted installs and runs next to Mattermost Desktop without sharing anything with it:

| | mm-boosted | Mattermost Desktop |
| --- | --- | --- |
| Settings and data (Linux) | `~/.config/mm-boosted` | `~/.config/Mattermost` |
| Executable | `mm-boosted` | `com.Mattermost.Desktop` |
| Application id | `io.github.gegout.mm-boosted` | `com.Mattermost.Desktop` |
| Link scheme it registers | `mm-boosted://` | `mattermost://` |
| Update checks | off | Mattermost release feed |

Links that a Mattermost server generates with the `mattermost://` scheme keep opening in
Mattermost Desktop when it is installed. Nothing is migrated from an existing Mattermost
Desktop profile: add your server and sign in once in mm-boosted.

## Status

Version 6.5.7. Developed and tested on Ubuntu only (Wayland, GNOME). Phases 1 to 3 of the
plan are done: the three-window design, single server, model analysis, and the Phase 3
performance work (42 of 42 campaign cases on the final build).

## Using it

1. Start mm-boosted and enter your server's address, then sign in on the server's own
   login page. Nothing is taken from an existing Mattermost Desktop profile.
2. *Main* opens on the dashboard. **Direct messages ↗** and **Channels ↗** in the header
   open the two list windows; each exists once and is raised when asked for again.
3. In a list window, pick a conversation on the left. The star keeps it under Favourites.
   The buttons next to the window's name start a new conversation.
   The field above the list finds people and conversations; the field in the header
   searches messages, in all conversations or in the one shown.
4. *Settings* in the main window holds the list sizes (N and M), your Mattermost profile
   and settings, and the optional model endpoints. Without a model nothing leaves the
   application except to your server.

## Layout

```
desktop/               The forked app (vendored from upstream commit cc650137a3db)
bench/                 Benchmark and end-to-end harness (see bench/README.md)
BENCHMARK_REPORT.md    Measured results, phase by phase
E2E_STABILITY_REPORT.md  Functional campaign results
EFFICIENCY_OPTIONS.md  Audit of where the app spends RAM, startup time and build time
```

## Build and run

Requires Node 24 or newer.

```bash
cd desktop
npm install
npm run check        # lint, type check, unit tests
npm run build-prod   # production bundles into dist/
npm start            # run the app
```

### Package for Ubuntu

```bash
cd desktop
npm run build-prod
npx electron-builder --linux dir --x64 --publish=never    # release/linux-unpacked/mm-boosted
../snap-package/build.sh                                  # snap-package/mm-boosted_<version>_amd64.snap
sudo snap install --dangerous ../snap-package/mm-boosted_*_amd64.snap
sudo snap connect mm-boosted:password-manager-service     # optional: keep secrets in the keyring
```

The snap is described in `snap-package/snap/snapcraft.yaml` (base core24 with the GNOME
extension, which is what makes it start on a Wayland session) and built by snapcraft from
`release/linux-unpacked`. `build.sh` uses snapcraft's own LXD container, or, with
`SNAPCRAFT_IN=<container>`, an Ubuntu 24.04 LXD container that has snapcraft installed.
electron-builder's own snap target is not used: its runtime is too old and crashes at start
on Wayland.

The snap keeps its settings and session under `~/snap/mm-boosted/`, apart from a build run
from the sources (`~/.config/mm-boosted`). Other platforms are not built or tested.

### Benchmarks and end-to-end tests

`bench/` drives the built application against a mock Mattermost server in a local
container, under a headless compositor. See [`bench/README.md`](bench/README.md);
reproduction commands for the published figures are at the end of
[`BENCHMARK_REPORT.md`](BENCHMARK_REPORT.md).

## Upstream

Imported from `mattermost/desktop` at commit `cc650137a3db` (2026-11-30).
Apache-2.0, see `desktop/LICENSE.txt` and `desktop/NOTICE.txt`.
