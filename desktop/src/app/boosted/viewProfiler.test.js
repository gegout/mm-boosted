// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {summarise} from 'app/boosted/viewProfiler';

describe('app/boosted/viewProfiler', () => {
    it('adds up the time by function, leaves idle time out and puts the most first', () => {
        const frame = (functionName, columnNumber) => ({functionName, scriptId: '1', url: 'https://chat.example.com/static/9170.abc.js?v=1', lineNumber: 0, columnNumber});
        const summary = summarise({
            nodes: [{id: 1, callFrame: frame('(idle)', 0)}, {id: 2, callFrame: frame('render', 10)}, {id: 3, callFrame: frame('', 99)}],
            samples: [1, 2, 3, 2, 1],
            timeDeltas: [5000, 2000, 1000, 2000, 10000],
        });
        expect(summary.busyMs).toBe(5);
        expect(summary.busyPercent).toBe(25);
        expect(summary.top).toEqual(['4 ms  render 9170.abc.js:1:11', '1 ms  (anonymous) 9170.abc.js:1:100']);
    });
});
