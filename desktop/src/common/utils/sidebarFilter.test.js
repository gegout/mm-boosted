// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

'use strict';

import {buildSidebarHideCSS, computeHiddenChannelNames} from 'common/utils/sidebarFilter';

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

    describe('buildSidebarHideCSS', () => {
        it('returns empty for no channels', () => {
            expect(buildSidebarHideCSS([])).toBe('');
        });

        it('builds a hide rule per channel', () => {
            const css = buildSidebarHideCSS(['abc', 'def-1']);
            expect(css).toContain('.SidebarChannel:has(#sidebarItem_abc)');
            expect(css).toContain('.SidebarChannel:has(#sidebarItem_def-1)');
            expect(css).toContain('display: none !important');
        });

        it('drops unsafe names', () => {
            expect(buildSidebarHideCSS(['ok', 'not ok)'])).not.toContain('not ok');
        });
    });
});
