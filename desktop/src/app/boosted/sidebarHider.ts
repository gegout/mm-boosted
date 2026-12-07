// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// The list windows show a conversation next to the window's own list, so the web app's own
// navigation columns (the channel sidebar and, with several teams, the team sidebar) are hidden.
//
// They are hidden in two ways. The first is a style rule on the names the web app gives them
// today: it applies before anything is drawn. The second does not rely on any name. It runs in
// the page and recognises a navigation column by what it is: a tall, narrow column at the left
// edge that holds links to conversations (/<team>/channels/<name>, /<team>/messages/<name>) or to
// teams (/<team>). The application already depends on those routes to open conversations, and a
// web app that renamed its elements would still have them. A column found this way is marked,
// and the style rule hides what is marked.

export const HIDDEN_MARK = 'data-mm-boosted-hidden';

export const SIDEBAR_CSS = `#SidebarContainer, #sidebar-left, .team-sidebar, #team_sidebar, [${HIDDEN_MARK}] { display: none !important; }`;

/**
 * Runs inside the web app. Self-contained on purpose: it is sent to the page as text, so it may
 * use nothing from this file but its two arguments.
 */
function watchSidebars(mark: string, everyMs: number) {
    const w = window as unknown as {mmBoostedSidebars?: boolean};
    if (w.mmBoostedSidebars) {
        return;
    }
    w.mmBoostedSidebars = true;

    const CONVERSATION = /^\/[^/]+\/(channels|messages)\/[^/]+\/?$/;
    const MESSAGE = /^\/[^/]+\/pl\/[^/]+\/?$/;
    const TEAM = /^\/[^/]+\/?$/;

    const pathOf = (a: HTMLAnchorElement) => {
        try {
            const url = new URL(a.href, location.href);
            return url.origin === location.origin ? url.pathname : '';
        } catch {
            return '';
        }
    };

    // The outermost element around a link that is still a column at the left edge: at most
    // maxWidth wide, at least six tenths of the page high.
    const columnOf = (element: Element, maxWidth: number) => {
        let found: Element | null = null;
        for (let node: Element | null = element; node && node !== document.body; node = node.parentElement) {
            const box = node.getBoundingClientRect();
            if (box.width > maxWidth) {
                break;
            }
            if (box.left <= 100 && box.height >= window.innerHeight * 0.6) {
                found = node;
            }
        }
        return found;
    };

    // A column of navigation holds several links of the wanted kind and nothing to write in.
    // The conversation itself can be narrow too (a small window with a thread open), and its
    // messages can link to channels: it is told apart by its text box and by the link every
    // message carries to itself.
    const findColumn = (wanted: RegExp, maxWidth: number) => {
        const counts = new Map<Element, number>();
        for (const anchor of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
            if (!wanted.test(pathOf(anchor))) {
                continue;
            }
            const box = anchor.getBoundingClientRect();
            if (!box.width || box.right > maxWidth) {
                continue;
            }
            const column = columnOf(anchor, maxWidth);
            if (column) {
                counts.set(column, (counts.get(column) ?? 0) + 1);
            }
        }
        for (const [column, links] of counts) {
            if (links < 2 || column.querySelector('textarea, [contenteditable="true"]')) {
                continue;
            }
            const messages = Array.from(column.querySelectorAll<HTMLAnchorElement>('a[href]')).filter((a) => MESSAGE.test(pathOf(a))).length;
            if (messages < links) {
                return column;
            }
        }
        return null;
    };

    const check = () => {
        // How often this ran, where a test can read it.
        document.documentElement.dataset.mmbSidebarChecks = String(Number(document.documentElement.dataset.mmbSidebarChecks || 0) + 1);
        if (document.visibilityState !== 'visible' || !window.innerWidth) {
            return;
        }
        const channels = findColumn(CONVERSATION, window.innerWidth * 0.45);
        if (channels) {
            channels.setAttribute(mark, 'channels');
        }
        const teams = findColumn(TEAM, 120);
        if (teams) {
            teams.setAttribute(mark, 'teams');
        }
    };

    // The web app draws its columns some time after the page has loaded, and can draw them
    // again later (a reconnection, a change of team). A look every few seconds costs a list of
    // the page's links, and a frozen view does not run it at all.
    check();
    const timer = everyMs > 0 ? setInterval(check, everyMs) : undefined;

    // The view leaves its list window: the columns come back and nothing is looked for again.
    (window as unknown as {mmBoostedSidebarsStop?: () => void}).mmBoostedSidebarsStop = () => {
        clearInterval(timer);
        w.mmBoostedSidebars = false;
        document.querySelectorAll(`[${mark}]`).forEach((element) => element.removeAttribute(mark));
    };
}

/** The text to run in a view of a list window, once per page. */
// MM_BOOSTED_SIDEBAR_WATCH_MS changes the pace for controlled comparisons (0: one look, no repeat).
const WATCH_MS = process.env.MM_BOOSTED_SIDEBAR_WATCH_MS === undefined ? 2500 : Number(process.env.MM_BOOSTED_SIDEBAR_WATCH_MS) || 0;

export const SIDEBAR_SCRIPT = `(${watchSidebars.toString()})(${JSON.stringify(HIDDEN_MARK)}, ${WATCH_MS})`;

/** The text to run in a view that leaves its list window. */
export const SIDEBAR_STOP_SCRIPT = '(() => { const stop = window.mmBoostedSidebarsStop; if (stop) { stop(); } })()';
