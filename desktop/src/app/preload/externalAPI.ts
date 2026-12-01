// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {IpcRendererEvent} from 'electron';
import {contextBridge, ipcRenderer, webFrame} from 'electron';

import type {DesktopAPI} from '@mattermost/desktop-api';

import {
    NOTIFY_MENTION,
    SESSION_EXPIRED,
    REACT_APP_INITIALIZED,
    USER_ACTIVITY_UPDATE,
    BROWSER_HISTORY_PUSH,
    GET_VIEW_INFO_FOR_TEST,
    CALLS_JOIN_CALL,
    CALLS_JOINED_CALL,
    CALLS_LEAVE_CALL,
    DESKTOP_SOURCES_MODAL_REQUEST,
    CALLS_WIDGET_SHARE_SCREEN,
    CALLS_ERROR,
    CALLS_JOIN_REQUEST,
    GET_IS_DEV_MODE,
    TOGGLE_SECURE_INPUT,
    GET_APP_INFO,
    REQUEST_BROWSER_HISTORY_STATUS,
    BROWSER_HISTORY_STATUS_UPDATED,
    NOTIFICATION_CLICKED,
    CALLS_WIDGET_RESIZE,
    CALLS_LINK_CLICK,
    CALLS_POPOUT_FOCUS,
    CALLS_WIDGET_OPEN_THREAD,
    CALLS_WIDGET_OPEN_STOP_RECORDING_MODAL,
    CALLS_WIDGET_OPEN_USER_SETTINGS,
    GET_DESKTOP_SOURCES,
    UNREADS_AND_MENTIONS,
    TAB_LOGIN_CHANGED,
    SESSION_ATTRIBUTES_MANIFEST_INVALIDATED,
    SESSION_ATTRIBUTES_RESEND_REQUESTED,
    SESSION_ATTRIBUTES_FIELD_UPDATED,
    METRICS_SEND,
    METRICS_REQUEST,
    METRICS_RECEIVE,
    UPDATE_SERVER_THEME,
    UPDATE_THEME,
    DARK_MODE_CHANGE,
    GET_DARK_MODE,
    CAN_POPOUT,
    OPEN_POPOUT,
    CAN_USE_POPOUT_OPTION,
    SEND_TO_PARENT,
    SEND_TO_POPOUT,
    MESSAGE_FROM_PARENT,
    MESSAGE_FROM_POPOUT,
    POPOUT_CLOSED,
    WINDOW_CLOSE,
    UPDATE_POPOUT_TITLE_TEMPLATE,
    SIDEBAR_FILTER_UPDATE,
} from 'common/communication';
import {SIDEBAR_FILTER_CSS, markSidebarChannels, sanitizeHiddenNames} from 'common/utils/sidebarFilter';

import type {ExternalAPI} from 'types/externalAPI';

const createListener: ExternalAPI['createListener'] = (channel: string, listener: (...args: never[]) => void) => {
    const listenerWithEvent = (_: IpcRendererEvent, ...args: unknown[]) =>
        listener(...args as never[]);
    ipcRenderer.on(channel, listenerWithEvent);
    return () => {
        ipcRenderer.off(channel, listenerWithEvent);
    };
};

const desktopAPI: DesktopAPI = {

    // Initialization
    isDev: () => ipcRenderer.invoke(GET_IS_DEV_MODE),
    getAppInfo: () => ipcRenderer.invoke(GET_APP_INFO),
    reactAppInitialized: () => {
        getThemeValues();
        ipcRenderer.send(REACT_APP_INITIALIZED);
    },

    // Session
    setSessionExpired: (isExpired) => ipcRenderer.send(SESSION_EXPIRED, isExpired),
    onUserActivityUpdate: (listener) => createListener(USER_ACTIVITY_UPDATE, listener),

    onLogin: () => ipcRenderer.send(TAB_LOGIN_CHANGED, true),
    onLogout: () => ipcRenderer.send(TAB_LOGIN_CHANGED, false),
    invalidateSessionAttributeManifest: () => ipcRenderer.send(SESSION_ATTRIBUTES_MANIFEST_INVALIDATED),
    resendSessionAttributes: () => ipcRenderer.send(SESSION_ATTRIBUTES_RESEND_REQUESTED),
    updateSessionAttribute: (field) => ipcRenderer.send(SESSION_ATTRIBUTES_FIELD_UPDATED, field),

    // Unreads/mentions/notifications
    sendNotification: (title, body, channelId, teamId, url, silent, soundName) =>
        ipcRenderer.invoke(NOTIFY_MENTION, title, body, channelId, teamId, url, silent, soundName),
    onNotificationClicked: (listener) => createListener(NOTIFICATION_CLICKED, listener),
    setUnreadsAndMentions: (isUnread, mentionCount) => ipcRenderer.send(UNREADS_AND_MENTIONS, isUnread, mentionCount),

    // Navigation
    requestBrowserHistoryStatus: () => ipcRenderer.invoke(REQUEST_BROWSER_HISTORY_STATUS),
    onBrowserHistoryStatusUpdated: (listener) => createListener(BROWSER_HISTORY_STATUS_UPDATED, listener),
    onBrowserHistoryPush: (listener) => createListener(BROWSER_HISTORY_PUSH, listener),
    sendBrowserHistoryPush: (path) => ipcRenderer.send(BROWSER_HISTORY_PUSH, path),

    updateTheme: (theme) => ipcRenderer.send(UPDATE_THEME, theme),
    getDarkMode: () => ipcRenderer.invoke(GET_DARK_MODE),
    onDarkModeChanged: (listener) => createListener(DARK_MODE_CHANGE, listener),

    // Calls
    joinCall: (opts) => ipcRenderer.invoke(CALLS_JOIN_CALL, opts),
    leaveCall: () => ipcRenderer.send(CALLS_LEAVE_CALL),

    callsWidgetConnected: (callID, sessionID) => ipcRenderer.send(CALLS_JOINED_CALL, callID, sessionID),
    resizeCallsWidget: (width, height) => ipcRenderer.send(CALLS_WIDGET_RESIZE, width, height),

    sendCallsError: (err, callID, errMsg) => ipcRenderer.send(CALLS_ERROR, err, callID, errMsg),
    onCallsError: (listener) => createListener(CALLS_ERROR, listener),

    getDesktopSources: (opts) => ipcRenderer.invoke(GET_DESKTOP_SOURCES, opts),
    openScreenShareModal: () => ipcRenderer.send(DESKTOP_SOURCES_MODAL_REQUEST),
    onOpenScreenShareModal: (listener) => createListener(DESKTOP_SOURCES_MODAL_REQUEST, listener),

    shareScreen: (sourceID, withAudio) => ipcRenderer.send(CALLS_WIDGET_SHARE_SCREEN, sourceID, withAudio),
    onScreenShared: (listener) => createListener(CALLS_WIDGET_SHARE_SCREEN, listener),

    sendJoinCallRequest: (callId) => ipcRenderer.send(CALLS_JOIN_REQUEST, callId),
    onJoinCallRequest: (listener) => createListener(CALLS_JOIN_REQUEST, listener),

    openLinkFromCalls: (url) => ipcRenderer.send(CALLS_LINK_CLICK, url),

    focusPopout: () => ipcRenderer.send(CALLS_POPOUT_FOCUS),

    openThreadForCalls: (threadID) => ipcRenderer.send(CALLS_WIDGET_OPEN_THREAD, threadID),
    onOpenThreadForCalls: (listener) => createListener(CALLS_WIDGET_OPEN_THREAD, listener),

    openStopRecordingModal: (channelID) => ipcRenderer.send(CALLS_WIDGET_OPEN_STOP_RECORDING_MODAL, channelID),
    onOpenStopRecordingModal: (listener) => createListener(CALLS_WIDGET_OPEN_STOP_RECORDING_MODAL, listener),

    openCallsUserSettings: () => ipcRenderer.send(CALLS_WIDGET_OPEN_USER_SETTINGS),
    onOpenCallsUserSettings: (listener) => createListener(CALLS_WIDGET_OPEN_USER_SETTINGS, listener),

    onSendMetrics: (listener) => createListener(METRICS_SEND, listener),

    // Utility
    unregister: (channel) => ipcRenderer.removeAllListeners(channel),
    closeWindow: () => ipcRenderer.send(WINDOW_CLOSE),

    // Popouts
    canPopout: () => ipcRenderer.invoke(CAN_POPOUT),
    openPopout: (path, props) => ipcRenderer.invoke(OPEN_POPOUT, path, props),
    canUsePopoutOption: (optionName) => ipcRenderer.invoke(CAN_USE_POPOUT_OPTION, optionName),
    sendToParent: (channel, ...args) => ipcRenderer.send(SEND_TO_PARENT, channel, ...args),
    onMessageFromParent: (listener) => createListener(MESSAGE_FROM_PARENT, listener),
    sendToPopout: (id, channel, ...args) => ipcRenderer.send(SEND_TO_POPOUT, id, channel, ...args),
    onMessageFromPopout: (listener) => createListener(MESSAGE_FROM_POPOUT, listener),
    onPopoutClosed: (listener) => createListener(POPOUT_CLOSED, listener),
    updatePopoutTitleTemplate: (titleTemplate) => ipcRenderer.send(UPDATE_POPOUT_TITLE_TEMPLATE, titleTemplate),
};
contextBridge.exposeInMainWorld('desktopAPI', desktopAPI);

ipcRenderer.on(METRICS_REQUEST, async (_, name, serverId) => {
    const memory = await process.getProcessMemoryInfo();
    ipcRenderer.send(METRICS_RECEIVE, name, {serverId, cpu: process.getCPUUsage().percentCPUUsage, memory: memory.residentSet ?? memory.private});
});

// Call this once to unset it to 0
process.getCPUUsage();

// Specific info for the testing environment
if (process.env.NODE_ENV === 'test') {
    contextBridge.exposeInMainWorld('testHelper', {
        getViewInfoForTest: () => ipcRenderer.invoke(GET_VIEW_INFO_FOR_TEST),
    });
}

/****************************************************************************
 * window/document listeners
 * These are here to perform specific tasks when global window or document events happen
 * Avoid using these unless absolutely necessary
 ****************************************************************************
 */

// Enable secure input on macOS clients when the user is on a password input
let isPasswordBox = false;
const shouldSecureInput = (element: {tagName?: string; type?: string} | null, force = false) => {
    const targetIsPasswordBox = (element && element.tagName === 'INPUT' && element.type === 'password');
    if (targetIsPasswordBox && (!isPasswordBox || force)) {
        ipcRenderer.send(TOGGLE_SECURE_INPUT, true);
    } else if (!targetIsPasswordBox && (isPasswordBox || force)) {
        ipcRenderer.send(TOGGLE_SECURE_INPUT, false);
    }

    isPasswordBox = Boolean(targetIsPasswordBox);
};
window.addEventListener('focusin', (event) => {
    shouldSecureInput(event.target as Element);
});
window.addEventListener('focus', () => {
    shouldSecureInput(document.activeElement, true);
});

// exit fullscreen embedded elements like youtube - https://mattermost.atlassian.net/browse/MM-19226
ipcRenderer.on('exit-fullscreen', () => {
    if (document.fullscreenElement && document.fullscreenElement.nodeName.toLowerCase() === 'iframe') {
        document.exitFullscreen();
    }
});

// --- mm-boosted: sidebar filter ------------------------------------------------
// The main process sends the names of the channels to hide. Entries are marked
// here, in the page, and one constant rule hides marked entries. When the list
// changes only the entries that changed are touched, so the page is never
// restyled as a whole.
const SIDEBAR_CONTAINER_ID = 'SidebarContainer';
let hiddenChannels = new Set<string>();
let sidebarObserver: MutationObserver | undefined;
let sidebarMarkQueued = false;

const markSidebar = () => {
    sidebarMarkQueued = false;
    markSidebarChannels(document.getElementById(SIDEBAR_CONTAINER_ID) ?? document, hiddenChannels);
};

const queueSidebarMark = () => {
    if (!sidebarMarkQueued) {
        sidebarMarkQueued = true;
        queueMicrotask(markSidebar);
    }
};

// React re-renders the sidebar whenever channels, unreads or categories change.
// Re-mark after any change inside it, and when the sidebar itself is (re)created.
const onSidebarMutations = (records: MutationRecord[]) => {
    for (const record of records) {
        const target = record.target as Element;
        if (target.nodeType === Node.ELEMENT_NODE && target.closest(`#${SIDEBAR_CONTAINER_ID}`)) {
            queueSidebarMark();
            return;
        }
        for (const node of record.addedNodes) {
            const element = node as Element;
            if (element.nodeType === Node.ELEMENT_NODE && (element.id === SIDEBAR_CONTAINER_ID || element.querySelector(`#${SIDEBAR_CONTAINER_ID}`))) {
                queueSidebarMark();
                return;
            }
        }
    }
};

ipcRenderer.on(SIDEBAR_FILTER_UPDATE, (_, names: unknown) => {
    hiddenChannels = new Set(sanitizeHiddenNames(names));
    if (hiddenChannels.size && !sidebarObserver && document.documentElement) {
        sidebarObserver = new MutationObserver(onSidebarMutations);
        sidebarObserver.observe(document.documentElement, {childList: true, subtree: true});
    } else if (!hiddenChannels.size && sidebarObserver) {
        sidebarObserver.disconnect();
        sidebarObserver = undefined;
    }
    markSidebar();
});

// --- mm-boosted: stop the text cursor blinking when nobody is typing ----------
// A focused text field keeps its cursor blinking for as long as the window has
// focus, which makes the renderer, the compositor and the GPU process draw two
// frames a second around the clock. Like GTK applications do by default, stop
// the blink after ten seconds without a key press or click (the cursor stays
// visible, steady) and start it again on the next one.
const CARET_IDLE_ATTRIBUTE = 'data-mmb-caret-idle';
const CARET_IDLE_TIMEOUT_MS = 10 * 1000;
let caretIdleTimer: ReturnType<typeof setTimeout> | undefined;

const onCaretActivity = () => {
    const root = document.documentElement;
    if (!root) {
        return;
    }
    if (root.hasAttribute(CARET_IDLE_ATTRIBUTE)) {
        root.removeAttribute(CARET_IDLE_ATTRIBUTE);
    }
    clearTimeout(caretIdleTimer);
    caretIdleTimer = setTimeout(() => {
        document.documentElement?.setAttribute(CARET_IDLE_ATTRIBUTE, '');
    }, CARET_IDLE_TIMEOUT_MS);
};

for (const type of ['keydown', 'mousedown', 'focusin', 'input']) {
    window.addEventListener(type, onCaretActivity, {capture: true, passive: true});
}
window.addEventListener('DOMContentLoaded', onCaretActivity, {once: true});

// Only text-entry elements are named, so toggling the attribute restyles those
// elements and nothing else.
const CARET_IDLE_CSS = `html[${CARET_IDLE_ATTRIBUTE}] :is(textarea, input, [contenteditable]) { caret-animation: manual !important; }`;

const insertBoostedCSS = () => {
    webFrame.insertCSS(`${SIDEBAR_FILTER_CSS}\n${CARET_IDLE_CSS}`);
};
if (document.documentElement) {
    insertBoostedCSS();
} else {
    window.addEventListener('DOMContentLoaded', insertBoostedCSS, {once: true});
}

// --- mm-boosted: let the GPU process give memory back while the window is idle --
// Chromium frees GPU resources it no longer uses after drawing a frame. Once the
// cursor has stopped blinking an idle window draws no frames at all, so whatever
// the last burst of activity left behind (about 30 MiB of driver memory on the
// reference machine) would stay allocated until the next repaint. While idle,
// repaint one invisible pixel every 15 seconds: enough for the cleanup to run,
// at a cost too small to measure against the frames it replaces.
const HOUSEKEEPING_FRAME_INTERVAL_MS = 15 * 1000;
let housekeepingPixel: HTMLElement | undefined;
let housekeepingFlip = false;

setInterval(() => {
    if (document.visibilityState !== 'visible' || !document.body || !document.documentElement.hasAttribute(CARET_IDLE_ATTRIBUTE)) {
        return;
    }
    if (!housekeepingPixel || !housekeepingPixel.isConnected) {
        housekeepingPixel = document.createElement('div');
        housekeepingPixel.setAttribute('aria-hidden', 'true');
        housekeepingPixel.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0.01;pointer-events:none;z-index:2147483647;background:#000;';
        document.body.appendChild(housekeepingPixel);
    }
    housekeepingFlip = !housekeepingFlip;
    housekeepingPixel.style.opacity = housekeepingFlip ? '0.02' : '0.01';
}, HOUSEKEEPING_FRAME_INTERVAL_MS);

// mattermost-webapp is SPA. So cache is not cleared due to no navigation.
// We needed to manually clear cache to free memory in long-term-use.
// http://seenaburns.com/debugging-electron-memory-usage/
const CLEAR_CACHE_INTERVAL = 6 * 60 * 60 * 1000; // 6 hours
setInterval(() => {
    webFrame.clearCache();
}, CLEAR_CACHE_INTERVAL);

// Do not allow window.close to be called from the renderer process
// Instead, force it through the main process
contextBridge.executeInMainWorld({
    func: () => {
        Object.defineProperty(window, 'close', {
            configurable: false,
            enumerable: false,
            writable: false,
            value: () => {
                (window as unknown as {desktopAPI: Pick<DesktopAPI, 'closeWindow'>}).desktopAPI.closeWindow();
            },
        });
    },
});

function getThemeValues() {
    const style = window.getComputedStyle(document.body);
    ipcRenderer.send(UPDATE_SERVER_THEME, {
        sidebarBg: style.getPropertyValue('--sidebar-bg'),
        sidebarText: style.getPropertyValue('--sidebar-text'),
        sidebarUnreadText: style.getPropertyValue('--sidebar-unread-text'),
        sidebarTextHoverBg: style.getPropertyValue('--sidebar-text-hover-bg'),
        sidebarTextActiveBorder: style.getPropertyValue('--sidebar-text-active-border'),
        sidebarTextActiveColor: style.getPropertyValue('--sidebar-text-active-color'),
        sidebarHeaderBg: style.getPropertyValue('--sidebar-header-bg'),
        sidebarTeamBarBg: style.getPropertyValue('--sidebar-team-bar-bg'),
        sidebarHeaderTextColor: style.getPropertyValue('--sidebar-header-text-color'),
        onlineIndicator: style.getPropertyValue('--online-indicator'),
        awayIndicator: style.getPropertyValue('--away-indicator'),
        dndIndicator: style.getPropertyValue('--dnd-indicator'),
        mentionBg: style.getPropertyValue('--mention-bg'),
        mentionColor: style.getPropertyValue('--mention-color'),
        centerChannelBg: style.getPropertyValue('--center-channel-bg'),
        centerChannelColor: style.getPropertyValue('--center-channel-color'),
        newMessageSeparator: style.getPropertyValue('--new-message-separator'),
        linkColor: style.getPropertyValue('--link-color'),
        buttonBg: style.getPropertyValue('--button-bg'),
        buttonColor: style.getPropertyValue('--button-color'),
        errorTextColor: style.getPropertyValue('--error-text'),
        mentionHighlightBg: style.getPropertyValue('--mention-highlight-bg'),
        mentionHighlightLink: style.getPropertyValue('--mention-highlight-link'),
        codeTheme: style.getPropertyValue('--code-theme'),
    });
}
