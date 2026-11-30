# mm-boosted

A lighter fork of the [Mattermost Desktop](https://github.com/mattermost/desktop) app,
tuned for someone who connects to a single server and wants a focused sidebar.

## What's different from upstream

- **Sidebar filter.** The channel sidebar shows only your direct and group messages,
  plus your N most recently active channels. N defaults to 15 and lives in
  Settings → Servers. The filter can be switched off there too.
- **Fewer processes at startup.** The server dropdown, downloads dropdown and downloads
  menu renderers are created on first use and freed a minute after close, instead of
  living from launch.
- **Deferred server loading.** Only the current server loads at startup. Others load
  when you switch to them or shortly after.
- **Modern build targets.** Bundles are compiled for the Electron and Node versions
  actually shipped.

Full details, design choices and known limits are in
[`desktop/FORK_NOTES.md`](desktop/FORK_NOTES.md). The analysis that led here is in
[`EFFICIENCY_OPTIONS.md`](EFFICIENCY_OPTIONS.md).

## Layout

```
desktop/               The forked app (vendored from upstream commit cc650137a3db)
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
