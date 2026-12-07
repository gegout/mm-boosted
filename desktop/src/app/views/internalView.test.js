// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {WebContentsView} from 'electron';

import {createInternalView, hostInternalViews} from './internalView';

jest.mock('electron', () => ({
    WebContentsView: jest.fn().mockImplementation(() => {
        const {EventEmitter} = jest.requireActual('events');
        const mockWebContents = new EventEmitter();
        mockWebContents.loadURL = jest.fn();
        mockWebContents.getURL = jest.fn(() => '');
        mockWebContents.isLoading = jest.fn(() => false);
        mockWebContents.isDestroyed = jest.fn(() => false);

        return {
            webContents: mockWebContents,
            setBackgroundColor: jest.fn(),
        };
    }),
}));
jest.mock('main/utils', () => ({
    getLocalPreload: (file) => `/preload/${file}`,
}));

const INTERNAL = 'mattermost-desktop://renderer/';
const PAGE = 'urlView.html';
const OPEN_TIMEOUT_MS = 1500;

const makeHost = () => ({
    setWindowOpenHandler: jest.fn(),
    isDestroyed: jest.fn(() => false),
    isCrashed: jest.fn(() => false),
    isLoading: jest.fn(() => false),
    getURL: jest.fn(() => `${INTERNAL}index.html`),
    executeJavaScript: jest.fn(() => Promise.resolve()),
});

// A window page that hosts views, and the handler that answers what it opens
const makeHostWithHandler = () => {
    const host = makeHost();
    hostInternalViews(host);
    return {host, handler: host.setWindowOpenHandler.mock.calls[0][0]};
};

const flushPromises = async () => {
    for (let i = 0; i < 10; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Promise.resolve();
    }
};

// What the window page was asked to open: the name is what makes the request ours
const lastRequest = (host) => {
    const script = host.executeJavaScript.mock.calls[host.executeJavaScript.mock.calls.length - 1][0];
    const [, url, name] = script.match(/^void window\.open\("([^"]*)", "([^"]*)"\)$/);
    return {script, url, name};
};

// Ask for a view and say whether it has been handed over yet
const request = (host, page = PAGE, options) => {
    const given = jest.fn();
    createInternalView(host, page, options).then(given);
    return given;
};

const lastView = () => WebContentsView.mock.results[WebContentsView.mock.results.length - 1].value;

describe('app/views/internalView', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        delete process.env.MM_BOOSTED_OWN_PROCESS_VIEWS;
    });

    afterEach(() => {
        // Nothing asked for in one test is still waiting in the next
        jest.runOnlyPendingTimers();
        jest.useRealTimers();
        delete process.env.MM_BOOSTED_OWN_PROCESS_VIEWS;
    });

    describe('hostInternalViews', () => {
        it('should install a window open handler on the window page', () => {
            const host = makeHost();
            hostInternalViews(host);

            expect(host.setWindowOpenHandler).toHaveBeenCalledTimes(1);
            expect(host.setWindowOpenHandler).toHaveBeenCalledWith(expect.any(Function));
        });

        it('should deny everything when no view was asked for', () => {
            const {handler} = makeHostWithHandler();

            expect(handler({url: 'https://example.com/', frameName: ''})).toEqual({action: 'deny'});
            expect(handler({url: INTERNAL + PAGE, frameName: ''})).toEqual({action: 'deny'});
            expect(handler({url: INTERNAL + PAGE, frameName: 'mm-internal-view-0'})).toEqual({action: 'deny'});
            expect(WebContentsView).not.toHaveBeenCalled();
        });

        it('should deny a name that was not asked for, even with the page that was', () => {
            const {host, handler} = makeHostWithHandler();
            request(host);
            const {name} = lastRequest(host);

            expect(handler({url: INTERNAL + PAGE, frameName: `${name}0`})).toEqual({action: 'deny'});
            expect(handler({url: INTERNAL + PAGE, frameName: ''})).toEqual({action: 'deny'});
            expect(handler({url: INTERNAL + PAGE, frameName: '_blank'})).toEqual({action: 'deny'});
        });

        it('should deny another address under the name that was asked for, and keep waiting for the right one', () => {
            const {host, handler} = makeHostWithHandler();
            request(host);
            const {name} = lastRequest(host);

            expect(handler({url: 'https://example.com/', frameName: name})).toEqual({action: 'deny'});
            expect(handler({url: `${INTERNAL}loadingScreen.html`, frameName: name})).toEqual({action: 'deny'});
            expect(handler({url: `${INTERNAL}${PAGE}?x=1`, frameName: name})).toEqual({action: 'deny'});

            expect(handler({url: INTERNAL + PAGE, frameName: name}).action).toBe('allow');
        });

        it('should allow exactly the view that was asked for, once', () => {
            const {host, handler} = makeHostWithHandler();
            request(host);
            const {script, url, name} = lastRequest(host);

            expect(host.executeJavaScript).toHaveBeenCalledWith(script, true);
            expect(url).toBe(INTERNAL + PAGE);
            expect(name).toMatch(/^mm-internal-view-\d+$/);

            const answer = handler({url, frameName: name});
            expect(answer).toEqual({
                action: 'allow',
                overrideBrowserWindowOptions: {webPreferences: {preload: '/preload/internalAPI.js'}},
                createWindow: expect.any(Function),
            });

            expect(handler({url, frameName: name})).toEqual({action: 'deny'});
        });

        it('should give each request a name of its own', () => {
            const {host, handler} = makeHostWithHandler();
            request(host, 'urlView.html');
            const first = lastRequest(host);
            request(host, 'loadingScreen.html');
            const second = lastRequest(host);

            expect(second.name).not.toBe(first.name);

            // Each name opens its own page and no other
            expect(handler({url: second.url, frameName: first.name})).toEqual({action: 'deny'});
            expect(handler({url: first.url, frameName: second.name})).toEqual({action: 'deny'});
            expect(handler({url: first.url, frameName: first.name}).action).toBe('allow');
            expect(handler({url: second.url, frameName: second.name}).action).toBe('allow');
        });
    });

    describe('createWindow', () => {
        const open = (options, viewOptions) => {
            const {host, handler} = makeHostWithHandler();
            const given = request(host, PAGE, viewOptions);
            const {url, name} = lastRequest(host);
            const {createWindow} = handler({url, frameName: name});
            const contents = createWindow(options);
            return {given, contents, view: lastView()};
        };

        it('should put what the page opens in a view made from the given options', () => {
            const options = {webPreferences: {preload: '/preload/internalAPI.js'}, webContents: {}};
            const {contents, view} = open(options);

            expect(WebContentsView).toHaveBeenCalledTimes(1);
            expect(WebContentsView).toHaveBeenCalledWith(options);
            expect(contents).toBe(view.webContents);
            expect(view.webContents.loadURL).not.toHaveBeenCalled();
        });

        it('should hand the view over only once its page is there', async () => {
            const {given, view} = open({});

            // A view opened by a page has no address yet, and says that it is not loading
            await flushPromises();
            jest.advanceTimersByTime(100);
            await flushPromises();
            expect(given).not.toHaveBeenCalled();

            // Its page has started to load
            view.webContents.getURL.mockReturnValue(INTERNAL + PAGE);
            view.webContents.isLoading.mockReturnValue(true);
            jest.advanceTimersByTime(100);
            await flushPromises();
            expect(given).not.toHaveBeenCalled();

            // And is loaded
            view.webContents.isLoading.mockReturnValue(false);
            jest.advanceTimersByTime(10);
            await flushPromises();
            expect(given).toHaveBeenCalledTimes(1);
            expect(given).toHaveBeenCalledWith(view);
        });

        it('should hand the view over when its page says that it has loaded', async () => {
            const {given, view} = open({});
            await flushPromises();
            expect(given).not.toHaveBeenCalled();

            view.webContents.emit('did-finish-load');
            await flushPromises();
            expect(given).toHaveBeenCalledTimes(1);
            expect(given).toHaveBeenCalledWith(view);
        });

        it('should hand over at once a view whose page is already there', async () => {
            const {host, handler} = makeHostWithHandler();
            const given = request(host);
            const {url, name} = lastRequest(host);
            WebContentsView.mockImplementationOnce(() => ({
                webContents: {
                    once: jest.fn(),
                    getURL: jest.fn(() => INTERNAL + PAGE),
                    isLoading: jest.fn(() => false),
                    isDestroyed: jest.fn(() => false),
                },
                setBackgroundColor: jest.fn(),
            }));
            handler({url, frameName: name}).createWindow({});
            await flushPromises();

            expect(given).toHaveBeenCalledWith(lastView());
        });

        it('should hand over a view that was destroyed before its page loaded, for the caller to see', async () => {
            const {given, view} = open({});
            await flushPromises();
            expect(given).not.toHaveBeenCalled();

            view.webContents.isDestroyed.mockReturnValue(true);
            jest.advanceTimersByTime(10);
            await flushPromises();
            expect(given).toHaveBeenCalledWith(view);
        });

        it('should stop waiting for a page that never loads', async () => {
            const {given, view} = open({});
            jest.advanceTimersByTime(OPEN_TIMEOUT_MS);
            await flushPromises();
            expect(given).not.toHaveBeenCalled();

            jest.advanceTimersByTime(20);
            await flushPromises();
            expect(given).toHaveBeenCalledWith(view);
        });

        it('should not make a second view once the page has opened the first', async () => {
            const {given, view} = open({});
            view.webContents.emit('did-finish-load');
            await flushPromises();

            jest.advanceTimersByTime(OPEN_TIMEOUT_MS * 2);
            await flushPromises();

            expect(WebContentsView).toHaveBeenCalledTimes(1);
            expect(given).toHaveBeenCalledTimes(1);
        });

        it('should not make a second view when the page is slow to load after it was opened in time', async () => {
            const {host, handler} = makeHostWithHandler();
            const given = request(host);
            const {url, name} = lastRequest(host);

            jest.advanceTimersByTime(OPEN_TIMEOUT_MS - 1);
            handler({url, frameName: name}).createWindow({});
            jest.advanceTimersByTime(OPEN_TIMEOUT_MS - 1);
            await flushPromises();

            expect(WebContentsView).toHaveBeenCalledTimes(1);
            expect(given).not.toHaveBeenCalled();
        });

        it('should give a transparent view a transparent background', () => {
            const {view} = open({}, {transparent: true});

            expect(view.setBackgroundColor).toHaveBeenCalledWith('#00000000');
        });

        it('should leave the background of other views alone', () => {
            expect(open({}).view.setBackgroundColor).not.toHaveBeenCalled();
            expect(open({}, {transparent: false}).view.setBackgroundColor).not.toHaveBeenCalled();
        });
    });

    describe('a view with a process of its own', () => {
        const expectStandalone = (transparent = false) => {
            expect(WebContentsView).toHaveBeenCalledTimes(1);
            expect(WebContentsView).toHaveBeenCalledWith({webPreferences: {preload: '/preload/internalAPI.js', transparent}});
            const view = lastView();
            expect(view.webContents.loadURL).toHaveBeenCalledWith(INTERNAL + PAGE);
            return view;
        };

        it.each([
            ['there is no window page', () => undefined],
            ['the window page is destroyed', () => {
                const host = makeHost();
                host.isDestroyed.mockReturnValue(true);
                return host;
            }],
            ['the window page has crashed', () => {
                const host = makeHost();
                host.isCrashed.mockReturnValue(true);
                return host;
            }],
            ['the window page is still loading', () => {
                const host = makeHost();
                host.isLoading.mockReturnValue(true);
                return host;
            }],
            ['the window page has no address yet', () => {
                const host = makeHost();
                host.getURL.mockReturnValue('');
                return host;
            }],
            ['the window page is not a page of the application', () => {
                const host = makeHost();
                host.getURL.mockReturnValue('https://example.com/index.html');
                return host;
            }],
            ['MM_BOOSTED_OWN_PROCESS_VIEWS is 1', () => {
                process.env.MM_BOOSTED_OWN_PROCESS_VIEWS = '1';
                return makeHost();
            }],
        ])('should be made when %s, and handed over once its page has loaded', async (why, makeTheHost) => {
            const host = makeTheHost();
            const given = request(host);

            if (host) {
                expect(host.executeJavaScript).not.toHaveBeenCalled();
            }
            const view = expectStandalone();

            await flushPromises();
            jest.advanceTimersByTime(OPEN_TIMEOUT_MS * 2);
            await flushPromises();
            expect(given).not.toHaveBeenCalled();

            view.webContents.emit('did-finish-load');
            await flushPromises();
            expect(given).toHaveBeenCalledTimes(1);
            expect(given).toHaveBeenCalledWith(view);
            expect(WebContentsView).toHaveBeenCalledTimes(1);
        });

        it('should not be made for another value of MM_BOOSTED_OWN_PROCESS_VIEWS', () => {
            process.env.MM_BOOSTED_OWN_PROCESS_VIEWS = '0';
            const host = makeHost();
            request(host);

            expect(host.executeJavaScript).toHaveBeenCalledTimes(1);
            expect(WebContentsView).not.toHaveBeenCalled();
        });

        it('should be transparent when the view asked for is', () => {
            request(undefined, PAGE, {transparent: true});

            const view = expectStandalone(true);
            expect(view.setBackgroundColor).not.toHaveBeenCalled();
        });

        it.each(['did-fail-load', 'destroyed'])('should be handed over on %s, for there is nothing more to wait for', async (event) => {
            const given = request(undefined);
            const view = expectStandalone();
            await flushPromises();
            expect(given).not.toHaveBeenCalled();

            view.webContents.emit(event);
            await flushPromises();
            expect(given).toHaveBeenCalledWith(view);
        });

        it('should be made when the window page cannot run the request', async () => {
            const {host, handler} = makeHostWithHandler();
            host.executeJavaScript.mockImplementation(() => Promise.reject(new Error('Script failed to execute')));
            const given = request(host);
            const {url, name} = lastRequest(host);
            expect(WebContentsView).not.toHaveBeenCalled();

            await flushPromises();
            const view = expectStandalone();
            expect(given).not.toHaveBeenCalled();

            view.webContents.emit('did-finish-load');
            await flushPromises();
            expect(given).toHaveBeenCalledTimes(1);
            expect(given).toHaveBeenCalledWith(view);

            // What was asked of the page is no longer wanted
            expect(handler({url, frameName: name})).toEqual({action: 'deny'});

            // And the timeout does not make one more
            jest.advanceTimersByTime(OPEN_TIMEOUT_MS * 2);
            await flushPromises();
            expect(WebContentsView).toHaveBeenCalledTimes(1);
        });

        it('should be made when the window page does not open the view in time', async () => {
            const {host} = makeHostWithHandler();
            host.executeJavaScript.mockImplementation(() => new Promise(() => {}));
            const given = request(host);

            jest.advanceTimersByTime(OPEN_TIMEOUT_MS - 1);
            await flushPromises();
            expect(WebContentsView).not.toHaveBeenCalled();

            jest.advanceTimersByTime(1);
            await flushPromises();
            const view = expectStandalone();
            expect(given).not.toHaveBeenCalled();

            view.webContents.emit('did-finish-load');
            await flushPromises();
            expect(given).toHaveBeenCalledTimes(1);
            expect(given).toHaveBeenCalledWith(view);
        });

        it('should deny a view that the window page opens after the time is up', async () => {
            const {host, handler} = makeHostWithHandler();
            const given = request(host);
            const {url, name} = lastRequest(host);

            jest.advanceTimersByTime(OPEN_TIMEOUT_MS);
            await flushPromises();
            const view = expectStandalone();

            expect(handler({url, frameName: name})).toEqual({action: 'deny'});
            expect(WebContentsView).toHaveBeenCalledTimes(1);

            view.webContents.emit('did-finish-load');
            await flushPromises();
            expect(given).toHaveBeenCalledTimes(1);
            expect(given).toHaveBeenCalledWith(view);
        });

        it('should not be made when the request fails after the page has opened the view', async () => {
            const {host, handler} = makeHostWithHandler();
            let fail;
            host.executeJavaScript.mockImplementation(() => new Promise((resolve, reject) => {
                fail = reject;
            }));
            const given = request(host);
            const {url, name} = lastRequest(host);
            handler({url, frameName: name}).createWindow({});
            const view = lastView();

            fail(new Error('Script failed to execute'));
            await flushPromises();
            expect(WebContentsView).toHaveBeenCalledTimes(1);

            view.webContents.emit('did-finish-load');
            await flushPromises();
            expect(given).toHaveBeenCalledTimes(1);
            expect(given).toHaveBeenCalledWith(view);
        });
    });
});
