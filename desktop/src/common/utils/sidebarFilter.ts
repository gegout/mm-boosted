// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

/**
 * Pure helpers for the sidebar channel filter.
 *
 * The filter keeps every direct (D) and group (G) message channel the user
 * belongs to, plus the N most recently active public (O) / private (P)
 * channels. Everything else is hidden from the server web app's sidebar.
 */

export type SidebarChannel = {
    id: string;
    name: string;
    type: string;
    last_post_at?: number;
    delete_at?: number;
};

// Mattermost channel names are lower-case slugs. Anything else is refused.
const SAFE_CHANNEL_NAME = /^[a-z0-9_-]{1,128}$/;

export const DEFAULT_SIDEBAR_CHANNEL_LIMIT = 15;

/**
 * Returns the channel names that should be hidden from the sidebar.
 * Direct/group messages are never hidden. Unknown shapes are skipped.
 */
export function computeHiddenChannelNames(channels: SidebarChannel[], limit: number): string[] {
    const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : DEFAULT_SIDEBAR_CHANNEL_LIMIT;

    const ranked = channels.
        filter((channel) => channel && (channel.type === 'O' || channel.type === 'P')).
        filter((channel) => !channel.delete_at).
        filter((channel) => typeof channel.name === 'string' && SAFE_CHANNEL_NAME.test(channel.name)).
        sort((a, b) => (b.last_post_at ?? 0) - (a.last_post_at ?? 0));

    return ranked.slice(safeLimit).map((channel) => channel.name);
}

// How a hidden channel is marked in the server web app. The server view's preload script sets
// this attribute on the sidebar entries to hide; one constant rule does the hiding. Nothing
// about the rule changes when the hidden set changes, so the page is never restyled as a whole.
export const SIDEBAR_HIDDEN_ATTRIBUTE = 'data-mmb-hidden';
export const SIDEBAR_FILTER_CSS = `.SidebarChannel[${SIDEBAR_HIDDEN_ATTRIBUTE}] { display: none !important; }`;

const SIDEBAR_LINK_PREFIX = 'sidebarItem_';
const MAX_HIDDEN_NAMES = 10000;

/**
 * Validates a list of channel names received over IPC. Anything that is not a
 * plain channel slug is dropped.
 */
export function sanitizeHiddenNames(names: unknown): string[] {
    if (!Array.isArray(names)) {
        return [];
    }
    return names.
        filter((name): name is string => typeof name === 'string' && SAFE_CHANNEL_NAME.test(name)).
        slice(0, MAX_HIDDEN_NAMES);
}

/**
 * True when both lists name the same channels, in any order.
 */
export function sameNameSet(a: string[], b: string[]): boolean {
    if (a.length !== b.length) {
        return false;
    }
    const seen = new Set(a);
    return b.every((name) => seen.has(name));
}

type SidebarLink = {
    id: string;
    getAttribute: (name: string) => string | null;
    closest: (selector: string) => SidebarItem | null;
};

type SidebarItem = {
    hasAttribute: (name: string) => boolean;
    toggleAttribute: (name: string, force?: boolean) => boolean;
};

type SidebarRoot = {
    querySelectorAll: (selector: string) => Iterable<SidebarLink>;
};

/**
 * Marks or unmarks the sidebar entries under `root` so that exactly the
 * channels in `hidden` carry the hidden attribute. Only entries whose state
 * is wrong are touched. Returns how many were changed.
 *
 * Sidebar links carry the id `sidebarItem_<channel name>` and sit inside an
 * element with the class `SidebarChannel`. Links that do not lead to a
 * channel (Threads, Drafts) are never marked, whatever their id.
 */
export function markSidebarChannels(root: SidebarRoot, hidden: Set<string>): number {
    let changed = 0;
    for (const link of root.querySelectorAll(`a[id^="${SIDEBAR_LINK_PREFIX}"]`)) {
        const item = link.closest('.SidebarChannel');
        if (!item) {
            continue;
        }
        const isChannel = (link.getAttribute('href') ?? '').includes('/channels/');
        const hide = isChannel && hidden.has(link.id.slice(SIDEBAR_LINK_PREFIX.length));
        if (item.hasAttribute(SIDEBAR_HIDDEN_ATTRIBUTE) !== hide) {
            item.toggleAttribute(SIDEBAR_HIDDEN_ATTRIBUTE, hide);
            changed++;
        }
    }
    return changed;
}
