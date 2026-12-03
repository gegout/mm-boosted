# mm-boosted fork notes

This is a fork of [mattermost/desktop](https://github.com/mattermost/desktop),
imported at upstream commit `cc650137a3db` (2026-11-30). Goal of the fork:
a three-window client for one user on one server, with lower RAM and faster startup.

Everything below is in `src/`. Upstream tests still pass (`npm run check`).

## Features

### Three windows and model analysis (Phase 1 redesign)

The sidebar filter of earlier versions is gone. Its job (show less, show what matters) is
done by three native windows that share one session, one configuration and one background
service.

| Window | What it is | Code |
| --- | --- | --- |
| Main | The application's main window. Signed out, it shows the server's login page as before. Signed in, the server view is detached (it keeps running for notifications and unread counts) and the window shows the dashboard, the profile form and the settings. | `src/renderer/boosted/BoostedMain.tsx`, `BoostedSettingsPanel.tsx`, `src/app/tabs/tabManager.ts` (`isCovered`) |
| Direct messages | The N most recent direct and group conversations, newest first, next to a Mattermost view. A model may flag one as important and say why; that never changes the order. | `src/renderer/boosted.tsx`, `src/app/windows/popoutManager.ts` |
| Channels | The M most relevant channels with the reasons for each rank and a link to the discussion behind it, next to a Mattermost view. | same |

- The two list windows are built on upstream's pop-out windows (`ViewType.WINDOW` with a
  `boostedKind`), so login state, permissions, downloads and link handling are upstream's.
  They are created on demand, one per kind (`src/app/boosted/windows.ts`); asking again
  focuses the existing one. The web app's own sidebars are hidden in them by one CSS rule.
- Links (dashboard items, "Open the discussion", notification clicks) go through
  `BoostedWindows.openLink`: the service resolves the message or conversation id to the
  window it belongs to and a route (`/team/pl/<post id>`), and the Mattermost view navigates
  there. The lists are computed from service state only, so a destination outside N or M
  does not change them.
- Only the background view raises notifications and feeds the unread badge.

**The service** (`src/main/boosted/service.ts`) runs in the main process while the user is
signed in. It reads the user's channels, memberships and the posts of the analysis window
through the REST API with the browser session (`mmClient.ts`), keeps them current through
the server's websocket with polling as a fallback, and publishes one state object to all
windows. Windows never fetch or compute: opening one costs no request.

**Ranking without a model** (`src/common/boosted/analysis.ts`, `channelFeatures`): unread
mentions, mentions in the window, requests and deadlines in messages that concern the user,
unread messages, the user's own posts and recency, combined with fixed weights. Same input,
same order.

**Model analysis** is off until switched on in Main → Settings.

- Endpoints are OpenAI-compatible (`POST <url>/chat/completions`). Each has a URL, a model,
  a credential and two permissions: may receive direct messages, may receive channels. Each
  of the three tasks (topics, actions, importance) is assigned to an endpoint; tasks that
  share an endpoint share one request per conversation.
- Work is incremental: a conversation is sent again only when a message in it was added,
  edited or deleted (`conversationDigest`), at most two requests at a time, and a failing
  endpoint is paused for a minute. Replies are sent with the first message of their thread.
- Message text is data: it travels as JSON inside the request, with an instruction never to
  follow it. Messages are referred to by short references; the reply is validated
  (`parseModelReply`) and every reference is resolved locally to a post id we sent. A topic,
  action or importance statement without a valid source is dropped, an owner must be a
  participant, a due date must be a real date, and model text is rendered as plain text.
- Credentials are stored by the main process in `boosted-credentials` (encrypted with the
  system keyring when there is one, otherwise a file only the user can read). Windows only
  learn whether a key exists. Requests to models use plain `fetch`, not the browser
  session, so no Mattermost cookie can reach an endpoint.
- When a model is slow or down, lists fall back to the deterministic ranking, DM order is
  unaffected, and the dashboard keeps the last results with their time
  (`boosted-cache.json`).

- Sign-in through an identity provider (OAuth, OpenID, SAML) happens in a "Sign in" window of
  the application (`src/app/boosted/loginWindow.ts`), not in the system browser, whose
  `mattermost://` callback belongs to whichever Mattermost application registered it.
- Main → Settings has four panels: Status (availability, custom status, log out, set through
  the REST API), Profile and Mattermost settings (the web app's own dialogs), and mm-boosted.
  The two web app dialogs open
  inside Main → Settings: the background server view is placed in the page with everything
  but its dialogs and menus hidden (`BoostedWindows.showPanel`). Both, and the product menu,
  are hidden in the list windows.
- Closing Main while a list window is open only hides Main; closing the last window quits.
- At start-up, providers found in `.model_api_keys` in the configuration folder
  (`OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, optional `*_BASE_URL`) are added
  as endpoints with their key, once, with no permission to see any conversation.
- The logo is `src/assets/boosted/logo.svg`; Linux icons are rendered from it. The macOS and
  Windows icon files and the tray icons are still upstream's.

Settings live in `boosted.json` in the data folder. Known limits:

- Three Mattermost views run when all windows are open (background, direct messages,
  channels). Reducing that is optimisation work for a later phase.
- Hiding the web app's sidebars depends on its element ids (`SidebarContainer`,
  `sidebar-left`, `team-sidebar`).
- Request and deadline detection without a model is English-only pattern matching.
- Notifications are suppressed for the conversation selected through a list or link in a
  focused window; navigation inside the Mattermost view itself is not tracked.
- The profile form edits names, nickname, position and username. Email and password
  changes need the current password and stay in Mattermost.
- Upstream's tab strip is hidden while signed in; multi-server and tab features are still
  in the code but have no interface in this design.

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

The renderer is also created as soon as the pointer or keyboard focus reaches the
dropdown's button (`prepareServersDropdown` / `prepareDownloadsDropdown`), so the page is
normally loaded by the time the button is pressed. A prepared renderer that is never opened
is freed after 15 seconds (`DROPDOWN_PREPARED_DESTROY_MS`).

Cost: opening a dropdown without first resting the pointer on its button, for example from
a keyboard shortcut after a quiet period, still waits for the page to load (about 150 ms).

### Deferred loading of other servers

Only the current server's view loads at startup. Views for other servers are created
empty and load when you switch to them, or one second after the current server has finished
loading (`DEFERRED_SERVER_LOAD_AFTER_CURRENT_MS` in `src/app/tabs/tabManager.ts`), or after
20 seconds if the current server never finishes. Their unread badges catch up as soon as
they load. With a single server this path is never used.

### Text cursor stops blinking when idle

A focused text field keeps its cursor blinking for as long as the window has focus, which
makes the renderer, the compositor and the GPU process draw two frames a second around the
clock, about 1.2% of a CPU core on the reference machine. Like GTK applications do by
default, the server view now stops the blink after 10 seconds without a key press or click:
the cursor stays visible, steady, and blinks again from the next key press or click
(`CARET_IDLE_TIMEOUT_MS` in `src/app/preload/externalAPI.ts`; implemented with the CSS
`caret-animation` property, toggled through one attribute on the root element).

Chromium frees GPU resources it no longer uses after drawing a frame, so a window that draws
nothing would keep what the last burst of activity left behind (about 30 MiB of driver memory
on the reference machine). While the cursor is idle the view therefore repaints one invisible
pixel every 15 seconds (`HOUSEKEEPING_FRAME_INTERVAL_MS`), which is enough for that cleanup.

### Idle views are frozen

Files: `src/app/boosted/idleFreezer.ts` (+ test), hooks in `src/app/views/webContentsManager.ts`,
`src/app/views/MattermostWebContentsView.ts`, `src/app/boosted/windows.ts`,
`src/main/app/initialize.ts`.

The application keeps up to three live Mattermost pages (the background view of the main window
and one per list window). Each costs CPU around the clock, even with nothing happening. A view
that has seen no input, navigation, request or server event for 60 seconds is put in the page
lifecycle state `frozen` (what browsers do to background tabs): its content stays on screen and
its connection stays open, but it runs nothing. Chromium also returns the memory a frozen page
no longer needs (one short burst of work per view, within about three minutes of freezing).

A frozen view is woken at once by: input on it (pointer or keyboard), any window of the
application taking focus, navigation, anything the application sends it (links, panels,
reload), and every event the server sends for the account. The background service hears those
events on its own connection, so a message reaches an awake page and notifications are raised
as before.

A view is never frozen while it loads, plays sound, has a request under way (an upload), has
its developer tools open, or while a call is running.

The lifecycle state is only reachable through the debugging interface, so each server view has
an in-process debugger session attached (`webContents.debugger`). Set
`MM_BOOSTED_KEEP_VIEWS_ACTIVE=1` to switch freezing off; `MM_BOOSTED_FREEZE_AFTER_MS` changes
the delay.

Related changes in the background service (`src/main/boosted/service.ts`): while its live
connection is up it polls the server every 5 minutes instead of every 30 seconds (events drive
the updates), and it only wakes the windows when what they show has changed.

### Session ended by the server

When the server refuses the session (expired, revoked, signed out elsewhere) the service treats
it as a sign-out: the list windows close, the state is cleared and the main window shows the
login page. It notices through a 401 answer, the closing of its connection, or the removal of
the session cookie.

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
- **Freeing the loading-screen and link-address-preview renderers when unused.** Built and
  measured: two fewer processes but only about 3% less memory, below the 5% set as the bar
  for the extra moving parts, so it was reverted.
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
- The three-window acceptance checks: `node bench/redesign.mjs` from the repository root
  (needs the mock server and headless compositor described in `bench/README.md`). It seeds
  its own team and users, uses a deterministic model stub, and writes
  `bench/results/redesign.json`. Set `MM_BOOSTED_LIVE_URL`, `MM_BOOSTED_LIVE_MODEL` and
  `MM_BOOSTED_LIVE_KEY` to add a smoke test against a real endpoint.
