# mm-boosted fork notes

This is a fork of [mattermost/desktop](https://github.com/mattermost/desktop),
imported at upstream commit `cc650137a3db` (2026-11-30). Goal of the fork:
lower RAM and faster startup for a user who connects to one server, plus a
focused channel sidebar.

Everything below is in `src/`. Upstream tests still pass (`npm run check`).

## Features

### Sidebar filter (new)

The server web app's channel sidebar is trimmed to:

- every direct and group message you are part of, and
- your **N most recently active** public/private channels, where you are a member.
  "Most recent" means highest `last_post_at`.

Everything else you are a member of is hidden. N defaults to **15** and is set in
**Settings → General → "Number of recent channels to show"**. The whole filter can be
switched off with "Show only my direct messages and most recent channels".

How it works (`src/app/views/sidebarFilter.ts`, `src/common/utils/sidebarFilter.ts`):

1. After each page load of a server view, right after a login, and every 2 minutes,
   the main process calls `GET /api/v4/users/me/channels` on that server using the existing
   session cookies. This endpoint needs server 6.1 or newer.
2. Channels are ranked. Only O/P channels past position N go on a deny-list.
3. A stylesheet is injected into the server view with `webContents.insertCSS`,
   hiding `.SidebarChannel:has(#sidebarItem_<name>)` for each denied channel.
   On a config change the stylesheet is swapped. When disabled, it is removed.

Design choices and limits:

- Deny-list, not allow-list. If the request fails, the user is logged out, or the
  server is too old, nothing is hidden. It fails open.
- Channel names are validated against `^[a-z0-9_-]{1,128}$` before being put in a selector.
- It relies on two DOM hooks of the Mattermost web app: the `SidebarChannel` class and
  the `sidebarItem_<channel name>` id. These have been stable for years but are not an
  API. If upstream renames them, the filter silently stops hiding. Nothing breaks.
- Hidden channels still receive messages. Unread counts in the team sidebar and
  desktop badges are unchanged. A hidden channel with unreads stays hidden until it
  climbs back into the top N.
- The web app's own "Unreads" filter and custom categories are not touched.

### Separate application identity

mm-boosted is its own application, not a build of Mattermost Desktop:

- product name and data folder `mm-boosted` (`~/.config/mm-boosted` on Linux),
- executable `mm-boosted`, application id `io.github.gegout.mm-boosted`,
- deep-link scheme `mm-boosted://` (`mm-boosted-dev://` for development runs),
- Windows AppUserModelID `Gegout.MMBoosted`,
- update checks disabled, because the upstream feed offers Mattermost Desktop builds.

Both apps can be installed and run at the same time. `--data-dir` is applied before any
store resolves its file (`src/main/app/earlyDataDir.ts`); upstream applies it later, after
some stores are already bound to the default folder.

Not changed: the Windows registry and macOS managed-preferences keys that carry
administrator policy are still the upstream ones, and the in-process
`mattermost-desktop://` scheme that serves the app's own pages is internal and never
registered with the system.

### Lazy dropdown renderers

Upstream creates three extra Chromium renderer processes at startup, one each for
the server dropdown, the downloads dropdown and the downloads context menu. They
sat idle most of the time.

Now (`src/app/mainWindow/*DropdownView.ts`):

- the renderer is created on first open,
- it is destroyed 60 seconds after it was last closed (`DROPDOWN_IDLE_DESTROY_MS`).

Cost: the very first open of a dropdown after a quiet period takes a little longer
while the page loads. Everything else is unchanged.

### Deferred loading of other servers

Only the current server's view loads at startup. Views for other servers are created
empty and load either when you switch to them or 20 seconds after startup
(`DEFERRED_SERVER_LOAD_MS` in `src/app/tabs/tabManager.ts`), so their unread badges
still catch up. With a single server this path is never used.

### Build targets

`babel.config.js` now targets Electron 45 / Node 24, the versions actually shipped,
instead of Electron 29 / Node 20. Less transpiled output in every bundle.

## What was deliberately not done

- **Rust.** The RAM in this app is Chromium renderers and the Mattermost web app, not
  the ~30k lines of TypeScript in the main process. Rewriting main-process code in
  Rust (via a native module) would not move RAM or startup in a measurable way, and
  would add a native build per platform and architecture to the release pipeline.
  The only native code already here (koffi, registry-js, cf-prefs, notification state)
  is small and platform glue. If a Rust piece ever makes sense, it is a sidecar for
  CPU-heavy work the web app offloads, and nothing in scope today qualifies.
- **Tab hibernation** (unloading idle server views). Not useful with one server.
- **Merging the top bar and dropdowns into one renderer.** Larger UI rewrite; the lazy
  approach above gets most of the saving with far less risk.

## Verifying

```bash
npm run check          # lint, build config, types, unit tests
npm run build-prod     # production bundles into dist/
```

Runtime checks to do on a real machine (not possible in the CI container):

- Activity Monitor / Task Manager process count right after launch, before and after
  opening a dropdown.
- Sidebar shows only DMs plus N channels; change N in Settings and watch it update
  within a couple of seconds.
- Toggle the filter off and confirm all channels come back.
