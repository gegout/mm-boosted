// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {isSingleSignOnURL} from 'app/boosted/loginWindow';

jest.mock('electron', () => ({BrowserWindow: jest.fn(), session: {defaultSession: {}}}));
jest.mock('app/mainWindow/mainWindow', () => ({get: jest.fn()}));

describe('app/boosted/loginWindow', () => {
    const server = new URL('https://chat.example.com/');
    it.each([
        ['https://chat.example.com/oauth/openid/login?desktop_token=abc', true],
        ['https://chat.example.com/oauth/gitlab/signup', true],
        ['https://chat.example.com/login/sso/saml?action=login&desktop_token=abc', true],
        ['https://chat.example.com/login', false],
        ['https://chat.example.com/team/channels/town-square', false],
        ['https://chat.example.com/oauth/authorize?client_id=x', false],
        ['https://evil.example.org/oauth/openid/login', false],
    ])('%s -> %s', (url, expected) => {
        expect(isSingleSignOnURL(server, new URL(url))).toBe(expected);
    });
    it('understands a server under a sub-path', () => {
        expect(isSingleSignOnURL(new URL('https://example.com/mm/'), new URL('https://example.com/mm/login/sso/saml'))).toBe(true);
    });
});
