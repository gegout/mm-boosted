// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {complete, usageOf} from 'main/boosted/modelClient';

describe('main/boosted/modelClient', () => {
    const endpoint = {id: 'e', name: 'E', url: 'https://models.example.com/v1', model: 'm', allowDMs: true, allowChannels: true};
    const messages = [{role: 'system', content: 'x'.repeat(400)}, {role: 'user', content: 'y'.repeat(400)}];

    it('takes the token count the service reports', () => {
        expect(usageOf({usage: {total_tokens: 321}}, messages, 'reply')).toEqual({tokens: 321, estimated: false});
        expect(usageOf({usage: {prompt_tokens: 300, completion_tokens: 12}}, messages, 'reply')).toEqual({tokens: 312, estimated: false});
    });

    it('works the count out from the texts when the service reports none', () => {
        expect(usageOf({}, messages, 'z'.repeat(40))).toEqual({tokens: 210, estimated: true});
        expect(usageOf({usage: {total_tokens: 'many'}}, messages, '')).toEqual({tokens: 200, estimated: true});
    });

    it('reports the use of a request that succeeded, and of no other', async () => {
        const onUsage = jest.fn();
        const fetchMock = jest.spyOn(global, 'fetch');
        fetchMock.mockResolvedValueOnce({ok: true, status: 200, json: async () => ({choices: [{message: {content: '{"ok":true}'}}], usage: {total_tokens: 77}})});
        await expect(complete(endpoint, 'key', messages, 1000, false, onUsage)).resolves.toBe('{"ok":true}');
        expect(onUsage).toHaveBeenCalledWith({tokens: 77, estimated: false});

        onUsage.mockClear();
        fetchMock.mockResolvedValueOnce({ok: false, status: 500, json: async () => ({})});
        await expect(complete(endpoint, 'key', messages, 1000, false, onUsage)).rejects.toThrow('HTTP 500');
        expect(onUsage).not.toHaveBeenCalled();
        fetchMock.mockRestore();
    });
});
