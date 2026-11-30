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

// Mattermost channel names are lower-case slugs. Anything else is refused so
// that it can never break out of the CSS selector we build from it.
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

/**
 * Builds the CSS that hides the given channels in the Mattermost web app
 * sidebar. Sidebar links carry the id `sidebarItem_<channel name>`.
 */
export function buildSidebarHideCSS(hiddenNames: string[]): string {
    if (!hiddenNames.length) {
        return '';
    }
    const selectors = hiddenNames.
        filter((name) => SAFE_CHANNEL_NAME.test(name)).
        map((name) => `.SidebarChannel:has(#sidebarItem_${name})`);
    if (!selectors.length) {
        return '';
    }
    return `${selectors.join(',\n')} { display: none !important; }`;
}
