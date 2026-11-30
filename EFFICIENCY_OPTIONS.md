# Mattermost Desktop: efficiency options

> **Status (2026-11-30):** A1 (deferred server load), A3 option 2 (lazy dropdowns) and the
> babel-target part of B1/B4 are implemented. A sidebar filter feature was added on top.
> See `desktop/FORK_NOTES.md` for details and for why a Rust rewrite was skipped.

Based on a read of `desktop/` at commit `cc65013` (2026-11-30). No code was changed.
Numbers below are from the repo itself. Anything marked *estimate* is unmeasured.

## What the app looks like today

- Electron app, ~31.7k lines of TS/JS in `src/`.
- One `WebContentsView` (own renderer process) per server tab. All servers load at startup.
- Six extra renderer processes for internal UI: top bar, server dropdown, downloads dropdown,
  downloads menu, URL view, loading screen. Each is a React 17 app.
- Build: webpack 5 + babel-loader, three sequential-ish configs, 16 renderer entries.
- Deps: ~1,700 packages in the lockfile. React 17, react-beautiful-dnd, react-select, Joi, Sentry.

---

## A. Runtime: memory and CPU

### A1. Lazy-load non-active servers  (big win, medium effort)
- Today: `WebContentsManager.createView` calls `load()` right away for every server.
  With 4 servers, 4 Chromium renderers spin up on launch.
- Option: load the active server only. Load others on first switch, or after an idle delay.
- *Estimate*: startup time and RAM drop roughly in proportion to server count. Measure first.
- Risk: unread badges for inactive servers arrive later. Could keep a lightweight poll instead.

### A2. Hibernate idle server tabs  (big win, higher effort)
- Option: after N minutes in background, destroy the webContents and keep a placeholder.
  Reload on focus. Browsers like Edge do this.
- Risk: lost scroll/draft state. Would need the webapp to persist drafts (it mostly does).

### A3. Merge the small UI renderers  (medium win, medium effort)
- Six renderer processes for dropdowns and bars is a lot. Each costs tens of MB. *Estimate*.
- Option 1: render dropdowns inside the top bar's own window as HTML overlays.
- Option 2: create dropdown views lazily on first open, destroy on close.
- Option 1 saves more. Option 2 is far simpler and low-risk.

### A4. Share one preload bundle, avoid re-parsing  (small win, low effort)
- Preload scripts run per renderer. Keep them tiny. `externalAPI.ts` already is.
- Check what `internalAPI.js` pulls in. Trim anything not needed by every internal view.

### A5. Review the periodic timers  (small win, low effort)
- `performanceMonitor` sends metrics every 60s to all views when metrics are enabled.
- `UserActivityMonitor` polls system idle time on an interval.
- Both are cheap, but confirm they stop when the window is hidden or on battery.

### A6. V8 code cache / snapshot for the main process  (medium win, medium effort)
- Main bundle is built in development mode with inline source maps unless `NODE_ENV=production`.
  Confirm release builds set it (they do via `build-prod`).
- Electron supports V8 snapshots for faster startup. Not certain this is worth it here.
  Verify current Electron docs before trying.

---

## B. Build and developer loop

### B1. Swap babel-loader for a fast transpiler  (big dev win, low-medium effort)
- Options: `esbuild-loader`, `swc-loader`, or move whole build to Vite/Rspack.
- Keeps webpack and plugins. Usually a several-x faster rebuild. *Estimate*.
- Type checking already runs separately with `tsc`, so no type loss.

### B2. Replace webpack with Rspack or Vite  (bigger win, higher effort)
- Rspack is webpack-config-compatible. Lowest migration cost of the two.
- Vite with `vite-plugin-electron` is cleaner but needs a rewrite of the 3 configs.
- 16 renderer entries plus `html-webpack-plugin` each would need porting.

### B3. Cut the 16 HTML entries  (medium win, medium effort)
- Every modal is its own entry + HTML page. One `modals.html` with a route param would
  reduce bundle duplication and HTML plugin instances.
- Pairs well with A3.

### B4. Dependency diet  (medium win, low effort)
- `react-beautiful-dnd` is archived by Atlassian. Only 3 files use it. Swap for `@hello-pangea/dnd`
  (drop-in fork) or `dnd-kit`. Verify current maintenance status before choosing.
- `react-select` + `@floating-ui` + `@emotion` is heavy for a settings dropdown. Check usage.
- `joi` in the main process is fine but large. `zod` or `valibot` are smaller if you ever revisit.
- `uuid` can be replaced by `crypto.randomUUID()` on Node 24.
- `valid-url` is tiny but unmaintained. The `URL` constructor covers it.

### B5. Upgrade React 17 to 18/19  (medium win, medium effort)
- Automatic batching and concurrent features reduce renders. Mostly mechanical for this UI size.
- Must be done with B4 since `react-beautiful-dnd` lags on React 18+.

### B6. Jest speed  (dev win, low effort)
- Try `@swc/jest` as transform instead of babel-jest. Usually a large speedup. *Estimate*.
- Add `--changedSince` in CI for PRs, full run on main.

---

## C. Packaging and install size

### C1. Audit what ships in the asar  (medium win, low effort)
- `electron-builder.ts` already excludes `node_modules` except native modules. Good.
- Check `dist/` for dev-only assets and source maps leaking into release.
- Run `npx electron-builder --dir` and inspect `app.asar` size per folder.

### C2. Native modules  (small win, low effort)
- `koffi`, `registry-js`, `cf-prefs`, `macos-notification-state`, `windows-focus-assist`.
- Each is platform-specific. Confirm `x64ArchFiles` and unpack rules only ship the right arch.
  Already partially done for koffi on mac.

---

## D. CI

### D1. Cache and parallelise  (medium win, low effort)
- Cache `~/.npm` and `node_modules/.cache` (babel/eslint caches) across runs.
- Run lint, type-check and unit tests as parallel jobs, not one `run-p`.

---

## Suggested order

1. **Measure first.** Add a startup timing log and a per-process memory dump. Cheap, 1 day.
2. **A1 lazy server load + A3 option 2 lazy dropdowns.** Biggest user-facing win, contained change.
3. **B1 swc/esbuild loader + B6 swc jest.** Immediate dev-loop payoff, no runtime risk.
4. **B4 dependency diet, then B5 React upgrade.**
5. **A2 hibernation** once A1 has proven the pattern.
6. **B2/B3** only if the build is still the bottleneck after B1.

## Open questions

- Do you care more about end-user runtime (RAM, startup) or dev/CI speed? The order above assumes runtime.
- How many servers does a typical user connect to? A1/A2 only matter past 1.
- Is this a fork you plan to ship, or upstream contributions? Upstream favours small, isolated PRs.
