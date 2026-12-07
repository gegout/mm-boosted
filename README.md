# mm-boosted

A fork of the [Mattermost Desktop](https://github.com/mattermost/desktop) app for one
person on one server: three windows built around what needs your attention, on a lighter
runtime.

## What's different from upstream

- **Three windows.** *Main* holds your profile, all mm-boosted settings and a dashboard of
  key topics and open actions, each linked to its message. *Direct messages* shows your N
  most recent conversations. *Channels* shows the M channels most relevant to you, with the
  reason and the discussion behind each rank. Reading, replying and threads work in both.
- **Optional model analysis.** Off by default. You add OpenAI-compatible endpoints, choose
  which model extracts topics, extracts actions and scores importance, and decide for each
  endpoint whether it may see direct messages, channels or both. A model can also read what
  is asked of you and by when, in any language. Without a model, channels are ranked by
  mentions, requests (English wording only), unread activity and recency.
- **One server, no tabs.** Upstream's multi-server and tab code is removed.
- **One Mattermost page per list window.** The background page is released while a list
  window is open, and the application's own pages share one renderer: three windows idle
  use about 555 MiB and 3 renderer processes (702 MiB and 6 before).
- **Quiet when minimised**, also under compositors that do not tell a window it was
  minimised, and memory is given back once the windows are idle.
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

## Layout

```
desktop/               The forked app (vendored from upstream commit cc650137a3db)
bench/                 Benchmark harness (see bench/README.md)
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

Packaging targets (`npm run package:mac`, `package:windows`, `package:linux`) are
unchanged from upstream.

## Upstream

Imported from `mattermost/desktop` at commit `cc650137a3db` (2026-11-30).
Apache-2.0, see `desktop/LICENSE.txt` and `desktop/NOTICE.txt`.
