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
| Main | The application's main window. Signed out, it shows the server's login page as before. Signed in, the server view is detached (it keeps running for notifications and unread counts) and the window shows the dashboard, the profile form and the settings. | `src/renderer/boosted/BoostedMain.tsx`, `BoostedSettingsPanel.tsx`, `src/app/mainWindow/mainView.ts` (`isCovered`) |
| Direct messages | The N most recent direct and group conversations, newest first, next to a Mattermost view. A model may flag one as important and say why; that never changes the order. | `src/renderer/boosted.tsx`, `src/app/windows/popoutManager.ts` |
| Channels | The M most relevant channels with the reasons for each rank and a link to the discussion behind it, next to a Mattermost view. | same |

- The two list windows are built on upstream's pop-out windows (`ViewType.WINDOW` with a
  `boostedKind`), so login state, permissions, downloads and link handling are upstream's.
  They are created on demand, one per kind (`src/app/boosted/windows.ts`); asking again
  focuses the existing one. The web app's own sidebars are hidden in them (see "Sidebars of
  the web app" below).
- Links (dashboard items, "Open the discussion", notification clicks) go through
  `BoostedWindows.openLink`: the service resolves the message or conversation id to the
  window it belongs to and a route (`/team/pl/<post id>`), and the Mattermost view navigates
  there. The lists are computed from service state only, so a destination outside N or M
  does not change them.
- One view speaks for the server (raises notifications, feeds the unread badge, reports the
  end of the session): the background view while no list window is open, a list view
  otherwise (see "One Mattermost page per list window").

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

- Each Mattermost page still grows by a few MiB per period of activity (the web app's own
  store of received messages); nothing in the application bounds that.
- Request and deadline detection without a model is English-only pattern matching. With a
  model assigned to "Requests and deadlines" it holds in any language (see below).
- The web app's settings and profile dialogs shown in Main → Settings are still opened through
  element ids of the web app (`PANEL_OPEN` in `src/app/boosted/windows.ts`).
- Notifications are suppressed for the conversation selected through a list or link in a
  focused window; navigation inside the Mattermost view itself is not tracked.
- The profile form edits names, nickname, position and username. Email and password
  changes need the current password and stay in Mattermost.
- mm-boosted is built and tested for Ubuntu only. The macOS and Windows icon files and the
  tray icons are upstream's and are not maintained.

### One server, no tabs

Upstream is built around several servers, each with several tabs. mm-boosted has one server
and three windows, and the code for the rest is gone:

- `ServerManager` (`src/common/servers/serverManager.ts`) holds one server. There is no server
  list, order or switch, no server dropdown, no "Sign in to Another Server", and no deferred
  loading of other servers. Setting a server replaces the one before it. A configuration file
  written by a version with several servers is reduced, at the first start, to the server that
  was last in use: the others are removed from the file.
- The server is set on the welcome screen. Afterwards it can be edited or removed in
  Settings (upstream's settings dialog); "Add a server" is offered only when there is none.
- The tab manager, the tab bar, tab menus and shortcuts, and moving a view between the main
  window and a window of its own are removed. The main window has one server view
  (`ViewType.MAIN`, owned by `src/app/mainWindow/mainView.ts`); every other view has its own
  window (`ViewType.WINDOW`).
- Links to the server (`mm-boosted://` links, links clicked in a view, in the calls widget or
  in a plugin window) go through `NavigationManager.openLink`. Signed in, the conversation
  opens in the list window it belongs to (`BoostedWindows.openPath`); signed out, the main
  window loads the link behind the login page. A link to another server is refused with a
  message, except when no server is configured yet: it then starts the set-up with that address.
- The server id is still passed around inside the main process (views, permissions, session
  state are keyed by it). It names the one server; nothing chooses between several.

### Sidebars of the web app

The list windows hide the web app's channel sidebar and team sidebar
(`src/app/boosted/sidebarHider.ts`), in two ways:

1. a style rule on the names the web app uses today (`#SidebarContainer`, `#sidebar-left`,
   `.team-sidebar`, `#team_sidebar`), which applies before anything is drawn;
2. a check that runs in the page every 2.5 seconds and uses no name. It looks for a tall,
   narrow column at the left edge that holds at least two links to conversations
   (`/<team>/channels/<name>`, `/<team>/messages/<name>`) or to teams (`/<team>`), has nothing
   to write in, and is not made of messages. Such a column is marked and hidden.

So a web app that renames its elements shows its sidebar for at most a few seconds after a
page load, then loses it again. `bench/e2e/sidebarprobe.mjs` renames every id and class inside
the sidebars of the running web app and checks that they are hidden again and that the
conversation stays where it was. The check does depend on the web app's routes, which the
application relies on anyway to open conversations.

### Requests and deadlines read by a model

A fifth analysis task, "Requests and deadlines addressed to you" (`requests`), sits next to
topics, actions, importance and tone. The model reports the messages that ask the user for
something and the dates set for them, in whatever language they are written, each with the
messages it rests on. The same checks apply as for the other tasks: a finding without a
message we sent is dropped, a due date must be a real date.

- In the Channels ranking the findings replace the English patterns for the messages the
  model has read: they are what "requests to you" and "deadlines" count, the latest two are
  quoted in the reasons ("asked of you: …", "deadline 2026-12-10: …"), and the latest
  one is the discussion the entry links to. A finding whose message was written by the user
  or no longer exists is ignored.
- Messages newer than the model's last reading, and every message when no model is assigned,
  are still matched against the patterns, so nothing waits for a model.
- In Direct messages the findings are shown as a note under the conversation. They never
  flag or reorder it.
- Settings saved before this task existed give it the model that scores importance: that
  model already receives the same conversations, so nothing new leaves the machine. It can
  be unassigned in Main → Settings like any other task. Tasks that share a model share one
  request per conversation, so this adds no request in that case.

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

### One Mattermost page per list window (Phase 3)

With both list windows open the application used to run three Mattermost pages for one
account: the background view of the main window and one per list window, each with its own
copy of the data and its own websocket. Now:

- A list view that has loaded becomes the view that speaks for the server
  (`ViewManager.getReportingView`), and five seconds later the background view is released
  (`MainView.release`). Two list windows: two pages. One: one.
- When the last list window closes, or on sign-out, its view is kept and becomes the
  background view as it is (`PopoutManager.removeOrPromote`, `ViewManager.promoteToMain`):
  no reload and no moment without a view to raise notifications.
- Main → Settings → Profile and Mattermost settings need the web app's dialogs: the
  background view is made again for them (`MainView.ensure`), which takes a second or two
  the first time, and released again after they close.
- `MM_BOOSTED_KEEP_BACKGROUND_VIEW=1` keeps the background view always.

Measured (labwc, three windows idle): 702 MiB and 6 renderer processes before, 555 MiB and 3
after, together with the next section.

### The application's own pages share one renderer (Phase 3)

The main page, the two list pages, the downloads dropdown and its menu, the loading screens
and the link-address views are pages of the application. Each used to get a renderer process
of its own. They are now opened by the page of the window they belong to
(`src/app/views/internalView.ts`: the page calls `window.open`, the main process puts what
was opened into a view or a window), so they live in that page's process; the list windows'
pages are opened by the main window's page. A page that cannot be opened this way (its
window's page is still loading or has crashed) gets its own process as before. Dialogs keep
a process of their own: they carry credential prompts. `MM_BOOSTED_OWN_PROCESS_VIEWS=1`
restores a process per page.

### Quiet when minimised (Phase 3)

On Wayland a compositor minimises a window without telling it. GNOME then tells the window
it is suspended and the browser stops drawing. labwc (and other wlroots compositors) say
nothing and stop acknowledging the window's frames; the next frame the window draws is never
shown and the GPU process retries it at the refresh rate until the window is restored (0.5 to
0.7% of a core). Two things deal with it:

- the 15-second housekeeping repaint of a server view is only made by the active window
  (`src/app/preload/externalAPI.ts`);
- `src/app/windows/unshownGuard.ts` looks at a window that lost the focus (after 2 s, 5 s,
  then every 15 s): when its page says it is visible and gets no animation frame twice in a
  row, the window is mapped again and minimised by the application, which leaves it minimised
  in the task bar and lets the browser know. `MM_BOOSTED_NO_UNSHOWN_GUARD=1` switches it off.

### Memory given back when idle (Phase 3)

- Once every view has been asleep for twenty seconds the main process collects its garbage
  once (`src/app/boosted/idleFreezer.ts`). Much of what it handles for the views are small
  objects that hold memory outside the JavaScript heap, which nothing collected while it sat
  idle (about 20 MiB after half an hour of activity). `MM_BOOSTED_NO_IDLE_COLLECTION=1`
  switches it off.
- The debugging interface the freezer uses to follow a page's requests no longer keeps a copy
  of what the page received and sent (`MM_BOOSTED_NETWORK_BUFFERS=1` for the default).

### Lazy dropdown renderers

Upstream creates three extra Chromium renderer processes at startup, one each for
the server dropdown, the downloads dropdown and the downloads context menu. They
sat idle most of the time. The server dropdown no longer exists (one server); the two
downloads renderers are created on demand.

Now (`src/app/mainWindow/*DropdownView.ts`):

- the view is created on first open (since Phase 3 inside the main page's renderer),
- it is destroyed 60 seconds after it was last closed (`DROPDOWN_IDLE_DESTROY_MS`).

The renderer is also created as soon as the pointer or keyboard focus reaches the
dropdown's button (`prepareDownloadsDropdown`), so the page is
normally loaded by the time the button is pressed. A prepared renderer that is never opened
is freed after 15 seconds (`DROPDOWN_PREPARED_DESTROY_MS`).

Cost: opening a dropdown without first resting the pointer on its button, for example from
a keyboard shortcut after a quiet period, still waits for the page to load (about 150 ms).

### One view listens for the server (6.5.3)

Found in use on a large server: with both list windows open the application used two thirds of
a core on average and a window stopped answering after 26 minutes. On such a server events
never stop, every event woke every Mattermost view, and every awake view works on every event.
Reproduced on the mock server with `bench/e2e/loadprobe.mjs` (ten events a second: 35 to 45%
of a core for each view, growing with time).

- One view, the one that speaks for the server (notifications, unread counts), is woken by
  every event as before. Any other view is kept awake by events only while somebody used it in
  the last five minutes (`MM_BOOSTED_BACKGROUND_AFTER_MS`). After that it sleeps, and wakes on
  input, when its window takes focus, when the application sends it somewhere, and at most
  every three minutes (`MM_BOOSTED_FOLLOW_EVERY_MS`) when something arrives in the conversation
  it shows in a window that is not minimised.
- Such a view closes its connections before it sleeps (`mmBoostedHangUp`, set up by the
  views' preload script): the web app then asks the server where things stand when it wakes,
  as after any loss of connection, instead of working through everything sent meanwhile.
  Measured: back in step about one second after its window is used again.
- A window taking focus wakes the views of that window, no longer every view.
- The background service asks the server at most every two seconds while events keep coming
  (`MM_BOOSTED_EVENT_SYNC_GAP_MS`); before, each burst of events delayed it further.
- `ViewWatchdog`: a view that stops responding is written to the log with its process's CPU
  and memory, and after 45 seconds its process is ended and the view loaded again where it
  was (`MM_BOOSTED_NO_VIEW_RECOVERY=1` to only log). What made the window stop answering on
  the large server was not reproduced on the mock server; the log line is there to find out.
- The unshown-window guard does nothing under GNOME and KDE, where the compositor tells a
  window that it is no longer shown: it had minimised a window that was only covered.

### The listening view rests too (6.5.4)

Found over a night on a large server with 6.5.3: nobody at the machine, one list window open,
30% of a core and 1.25 GB for eight hours. The view that listens for the server was woken by
every event, and on such a server events never stop, so it never slept. The same evening a
view stopped answering for two and a half minutes and the watchdog of 6.5.3 said nothing:
Electron does not report such a view as unresponsive.

- Once nobody has used the application for five minutes (`MM_BOOSTED_BACKGROUND_AFTER_MS`),
  the listening view is woken at once only by what the person would want to know now: a
  message in a direct or group conversation, a message that mentions them or answers a thread
  they follow, an event sent to them alone (`isUrgentEvent`). It is then awake for twenty
  seconds. Everything else it catches up with every three minutes
  (`MM_BOOSTED_FOLLOW_EVERY_MS`); its connection stays open, so nothing is lost. A
  notification for a channel set to notify on every message can so be up to three minutes
  late while the application is not in use. `MM_BOOSTED_LISTENER_ALWAYS=1` brings back the
  old behaviour. Measured with `bench/e2e/loadprobe.mjs --channels-only --rate 10`: 55% of a
  core before the view rests, 6% while it does, one half minute at 53% for each catch-up.
- `ViewWatchdog` asks every awake view for a sign of life every five seconds. One that owes
  an answer for ten seconds is written to the log with the place its script is in (function,
  file, line: the debugger is enabled on each view for this, and a page that pauses for any
  other reason is resumed at once; `MM_BOOSTED_NO_VIEW_STACK=1` switches it off). After 45
  seconds it is loaded again as before. Checked by `bench/e2e/stuckprobe.mjs`.
- Every ten minutes one `activity` line in the log: the kinds of events the server sent and
  how many, the share of the time each view was awake, CPU and memory of the application
  (`MM_BOOSTED_ACTIVITY_EVERY_MS`). No names, no text.

### Tone as bars, tokens of the day (6.5.5)

- Conversation tone: each conversation's score is drawn as a bar from a middle line, to the
  left when negative and to the right when positive, with a legend under the two lists. The
  number is in the row's tooltip and read out by screen readers. A conversation no model has
  read yet has a dashed track.
- The gauge beside Refresh shows the tokens used today as well as the average per hour.
- `ViewWatchdog`: frames carry the file of their script, a stuck view is looked at up to four
  times, and every other time the first look waits a few seconds (on the large server every
  stall ended within a second of the look: this tells whether the look ends it).

### Refresh says what it does; a silent view is probed in steps (6.5.6)

- Refresh reads the server again and asks the models only about what changed, so often
  nothing on the page moves. The button now reads "Refreshing…" until the server was read and
  the analysis is done, and the header shows when the server was last read.
- On the large server the views the watchdog reported were not at work: each answered within
  a second of being looked at, whether the look came at once or three seconds later, and they
  come every three minutes, when the resting view wakes to catch up. A view that owes an
  answer is now asked through the debugger first (with what the freezer knows of it in the
  log), then told again that it is awake (`IdleFreezer.reassert`), then looked at, a moment
  apart; a view the debugger gets no answer from is at work and is looked at straight away.
- `ViewProfiler`: when the resting view wakes to catch up, at most every twenty minutes, what
  its script spends the next seconds in goes to the log: functions, files, and a short piece
  of the code at the first few places (code of the page, never what it shows). On the large
  server a catch-up keeps the view busy for ten to twenty seconds at more than a full core,
  which makes resting worth little there; this is to find what the work is.
  `MM_BOOSTED_NO_VIEW_PROFILE=1` switches it off. The first half minute after a view has
  loaded is looked at the same way.
- Seen on the large server: a list window just opened sat on "Loading…" at 140% of a core,
  the watchdog loaded it again after 45 seconds, and it started over. A view is now given
  four minutes after it has loaded before it may be loaded again (`MM_BOOSTED_STARTING_MS`),
  and is loaded again at most once in ten minutes (`MM_BOOSTED_RELOAD_AGAIN_MS`).
  The debugger is made ready once a page has been up for half a minute
  (`MM_BOOSTED_PREPARE_AFTER_MS`): switched on while the web app starts, it slowed the start
  enough for the app to miss what was asked of it (the "Browse" check failed every other run).
- Dashboard updates per hour (Settings, two by default, 1 to 60): the models are asked by
  themselves at most that often. What changes in between waits, the dashboard says how much
  and until when, and Refresh, a change of settings and the first reading after the start do
  not wait. Lists and unread counts are not concerned: they follow the server as before.
  Checked by `bench/e2e/updates.mjs`; the other checks run without the limit
  (`MM_BOOSTED_UPDATES_PER_HOUR=0`, set by the harness).

### Conversations that notified the user, under "Needs my reply" (6.5.7)

- `listMentioned` (`common/boosted/analysis.ts`) lists the conversations whose membership
  carries `mention_count > 0`: the server's own count, the red "@N" badge of the sidebar.
  In a direct or group conversation every unread message counts. No model is involved and
  the update limit does not apply: the rows follow the server live and leave once the
  conversation is read.
- Each row names the conversation, shows the badge, and quotes the latest unread message
  that mentions the user when the service holds it (else the latest unread message of
  someone else); it opens that message, or the conversation when no message is held.
- The rows come first in the rubric (`#boosted-mentions`, above `#boosted-actions`). They
  take half of the ten places at most while requests found by a model fill the other half.
  A row whose message a listed request already points at is left out.
- Checked by `bench/e2e/mentions.mjs` (5 checks) and unit tests of `listMentioned`.

### "user_updated" events are held back in the views (6.5.7)

- Found on a large server with the view profiles of 6.5.6: the server sends some 130
  `user_updated` events in ten minutes (anybody's profile or status text, to everybody), and
  the web app answers each by working out the names of all group conversations again,
  searching the whole list of users once per participant. Views were busy with this for
  10 to 14 seconds at a time when catching up.
- `wrapSockets` (`app/preload/socketWrapper.ts`, run in the page's world by the preload)
  replaces the page's WebSocket. An update about somebody else is kept, the latest per
  person, and all are handed to the web app's store in one action
  (`RECEIVED_PROFILES_LIST`) every five minutes: one round of work instead of one per event.
- The web app counts events and reconnects when a number is missing, so the held event is
  replaced by an empty event of an unknown kind (`mm_boosted_held`) with the same number.
- An update about the user passes untouched. So does everything when `window.store` is
  missing or refuses the action. `MM_BOOSTED_USER_UPDATES=all` switches the filter off;
  `MM_BOOSTED_USER_UPDATES_EVERY_MS` sets the interval.
- Cost: another person's new name, picture or status text shows up to five minutes late in
  a view, and a custom emoji in a status text is not fetched ahead. Online and away states
  travel in another event and are not affected.
- The function is handed over as text and may use nothing outside its body: no object
  spread, which compiles into a call to an outside helper.
- The `activity` log line gives, per view, the events held, the profiles handed over and in
  how many rounds.
- Checked by `bench/e2e/userupdates.mjs` against the real web app (7 checks) and unit tests.

### A new group conversation stays in the Direct messages window (6.5.8)

- The web app shows a group conversation the user has just created at
  `/team/channels/<its name>` before moving on to `/team/messages/...`. The windows told the
  kind of a conversation from that one word of the address, so the Direct messages window
  was sent back and the Channels window was opened on the group.
- `listOfPath` (`common/boosted/analysis.ts`) now also looks at the name: forty hexadecimal
  digits is a group, two user ids joined by two underscores a direct conversation. Both
  belong to the Direct messages window whatever the address says.
- The `activity` log line gives the views' filter counters as text (they were printed as
  `[Object]`).
- Checked by `bench/e2e/newgroup.mjs` (4 checks; it fails 3 of them on 6.5.7).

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
