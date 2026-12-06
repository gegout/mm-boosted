# src/app/views/ — Views

## Concepts

The app has two layers of abstraction for what the user sees:

- **Views** are Electron `WebContentsView` instances — the actual rendered content. `MattermostWebContentsView` wraps one per server, loading the web app with the external preload script. 

Other views include `LoadingScreen`, `DownloadsDropdownView`, and modal views. These are overlays on windows that provide additional functionality.

- mm-boosted has no tabs: the main window has one server view (`ViewType.MAIN`) and every other view has a window of its own (`ViewType.WINDOW`).

## Managers

- **`WebContentsManager`** (`webContentsManager.ts`): Creates, destroys, and coordinates `MattermostWebContentsView` instances. Owns the lifecycle of the Electron `WebContentsView` objects.
- **`MainView`** (`../mainWindow/mainView.ts`): Owns the server view of the main window — shown while signed out, in the background while signed in, lent to the main page for the web app's dialogs.
- **`WebContentsEventManager`** (`webContentEvents.ts`): Core security boundary. Attaches navigation guards to every `webContents` instance to control where content can navigate.
- **`PluginsPopUpsManager`** (`pluginsPopUps.ts`): Manages popup windows from Mattermost plugins. Restricts navigation to the originating server's domain.
- **`ModalManager`** (`mainWindow/modals/`): Queue-based modal system. Shows one modal at a time as a `WebContentsView` layered on the main window.

## Overlay views on the main window

`DownloadsDropdownView` and `DownloadsDropdownMenuView` (`mainWindow/`) are `WebContentsView` overlays rendered on top of the main window content.

## Adding new WebContentsViews (overlays)

For views that render on top of existing windows: create a `WebContentsView` with the internal preload script, load via `mattermost-desktop://renderer/myView.html`, add/remove from the parent window's `contentView`, and handle bounds changes on parent resize.
