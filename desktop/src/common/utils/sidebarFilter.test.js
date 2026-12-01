// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

'use strict';

import {
    SIDEBAR_HIDDEN_ATTRIBUTE,
    computeHiddenChannelNames,
    markSidebarChannels,
    sameNameSet,
    sanitizeHiddenNames,
} from 'common/utils/sidebarFilter';

const ch = (name, type, lastPostAt, extra = {}) => ({id: name, name, type, last_post_at: lastPostAt, ...extra});

describe('common/utils/sidebarFilter', () => {
    describe('computeHiddenChannelNames', () => {
        it('keeps the N most recent public/private channels and hides the rest', () => {
            const channels = [
                ch('old', 'O', 1),
                ch('newest', 'O', 100),
                ch('middle', 'P', 50),
                ch('older', 'O', 10),
            ];
            expect(computeHiddenChannelNames(channels, 2)).toEqual(['older', 'old']);
        });

        it('never hides direct or group messages', () => {
            const channels = [
                ch('dm1__dm2', 'D', 1),
                ch('groupabc', 'G', 2),
                ch('town-square', 'O', 3),
                ch('off-topic', 'O', 4),
            ];
            expect(computeHiddenChannelNames(channels, 1)).toEqual(['town-square']);
        });

        it('ignores deleted channels and unsafe names', () => {
            const channels = [
                ch('deleted', 'O', 999, {delete_at: 5}),
                ch('Bad Name!', 'O', 998),
                ch('fine', 'O', 1),
                ch('also-fine', 'O', 2),
            ];
            expect(computeHiddenChannelNames(channels, 1)).toEqual(['fine']);
        });

        it('falls back to the default limit for bad limits', () => {
            const channels = Array.from({length: 20}, (_, i) => ch(`c${i}`, 'O', i));
            expect(computeHiddenChannelNames(channels, 0)).toHaveLength(5);
            expect(computeHiddenChannelNames(channels, NaN)).toHaveLength(5);
        });

        it('returns nothing when under the limit', () => {
            expect(computeHiddenChannelNames([ch('a', 'O', 1)], 15)).toEqual([]);
        });
    });

    describe('sanitizeHiddenNames', () => {
        it('keeps channel slugs and drops everything else', () => {
            expect(sanitizeHiddenNames(['ok', 'also-ok_1', 'Not Ok', 5, null, 'bad)'])).toEqual(['ok', 'also-ok_1']);
        });

        it('returns an empty list for anything that is not an array', () => {
            expect(sanitizeHiddenNames('abc')).toEqual([]);
            expect(sanitizeHiddenNames(undefined)).toEqual([]);
        });
    });

    describe('sameNameSet', () => {
        it('ignores order', () => {
            expect(sameNameSet(['a', 'b'], ['b', 'a'])).toBe(true);
        });

        it('detects a different set', () => {
            expect(sameNameSet(['a', 'b'], ['a', 'c'])).toBe(false);
            expect(sameNameSet(['a'], ['a', 'b'])).toBe(false);
            expect(sameNameSet([], [])).toBe(true);
        });
    });

    describe('markSidebarChannels', () => {
        const makeSidebar = (entries) => {
            const items = entries.map(({id, href, marked = false, noItem = false}) => {
                const item = {
                    marked,
                    toggles: 0,
                    hasAttribute: (name) => name === SIDEBAR_HIDDEN_ATTRIBUTE && item.marked,
                    toggleAttribute: (name, force) => {
                        item.marked = force;
                        item.toggles++;
                        return force;
                    },
                };
                const link = {
                    id,
                    getAttribute: (name) => (name === 'href' ? href : null),
                    closest: () => (noItem ? null : item),
                };
                return {item, link};
            });
            return {items, root: {querySelectorAll: () => items.map((entry) => entry.link)}};
        };

        it('marks hidden channels and leaves the others alone', () => {
            const {items, root} = makeSidebar([
                {id: 'sidebarItem_alpha', href: '/team/channels/alpha'},
                {id: 'sidebarItem_beta', href: '/team/channels/beta'},
            ]);
            expect(markSidebarChannels(root, new Set(['beta']))).toBe(1);
            expect(items[0].item.marked).toBe(false);
            expect(items[1].item.marked).toBe(true);
        });

        it('unmarks a channel that is no longer hidden and touches nothing else', () => {
            const {items, root} = makeSidebar([
                {id: 'sidebarItem_alpha', href: '/team/channels/alpha', marked: true},
                {id: 'sidebarItem_beta', href: '/team/channels/beta', marked: true},
            ]);
            expect(markSidebarChannels(root, new Set(['beta']))).toBe(1);
            expect(items[0].item.marked).toBe(false);
            expect(items[1].item.toggles).toBe(0);
        });

        it('does nothing when every entry is already right', () => {
            const {root} = makeSidebar([
                {id: 'sidebarItem_alpha', href: '/team/channels/alpha'},
                {id: 'sidebarItem_beta', href: '/team/channels/beta', marked: true},
            ]);
            expect(markSidebarChannels(root, new Set(['beta']))).toBe(0);
        });

        it('never hides links that are not channels, even with a matching name', () => {
            const {items, root} = makeSidebar([
                {id: 'sidebarItem_threads', href: '/team/threads'},
                {id: 'sidebarItem_abc__def', href: '/team/messages/@someone'},
            ]);
            expect(markSidebarChannels(root, new Set(['threads', 'abc__def']))).toBe(0);
            expect(items[0].item.marked).toBe(false);
        });

        it('skips links outside a sidebar entry', () => {
            const {root} = makeSidebar([{id: 'sidebarItem_alpha', href: '/team/channels/alpha', noItem: true}]);
            expect(markSidebarChannels(root, new Set(['alpha']))).toBe(0);
        });
    });
});
