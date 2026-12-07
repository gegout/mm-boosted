// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {BrowserWindow, WebContentsView} from 'electron';

import {createInternalView, discardOpenedPage, hostInternalViews, openInternalWindow} from './internalView';

jest.mock('electron', () => ({
    BrowserWindow: jest.fn().mockImplementation(() => ({
        webContents: {discarded: true},
        isDestroyed: jest.fn(() => false),
        destroy: jest.fn(),
    })),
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

const lastWindow = () => BrowserWindow.mock.results[BrowserWindow.mock.results.length - 1].value;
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

    describe('openInternalWindow', () => {
        const WINDOW_PAGE = 'boosted.html?view=dms';

        // Ask for a window: what builds it, and whether the answer has come yet
        const requestWindow = (host, page = WINDOW_PAGE) => {
            const contents = {id: 7};
            const build = jest.fn(() => contents);
            const answered = jest.fn();
            openInternalWindow(host, page, build).then(answered);
            return {build, answered, contents};
        };

        it('should ask the window page to open the page under a name of its own', () => {
            const {host} = makeHostWithHandler();
            const {build, answered} = requestWindow(host);
            const {script, url, name} = lastRequest(host);

            expect(host.executeJavaScript).toHaveBeenCalledTimes(1);
            expect(host.executeJavaScript).toHaveBeenCalledWith(script, true);
            expect(url).toBe(INTERNAL + WINDOW_PAGE);
            expect(name).toMatch(/^mm-internal-view-\d+$/);
            expect(build).not.toHaveBeenCalled();
            expect(answered).not.toHaveBeenCalled();
        });

        it('should allow exactly the window that was asked for, once', () => {
            const {host, handler} = makeHostWithHandler();
            requestWindow(host);
            const {url, name} = lastRequest(host);

            expect(handler({url, frameName: `${name}0`})).toEqual({action: 'deny'});
            expect(handler({url, frameName: ''})).toEqual({action: 'deny'});
            expect(handler({url: 'https://example.com/', frameName: name})).toEqual({action: 'deny'});
            expect(handler({url: `${INTERNAL}boosted.html?view=channels`, frameName: name})).toEqual({action: 'deny'});
            expect(handler({url: `${INTERNAL}boosted.html`, frameName: name})).toEqual({action: 'deny'});

            expect(handler({url, frameName: name})).toEqual({
                action: 'allow',
                overrideBrowserWindowOptions: {webPreferences: {preload: '/preload/internalAPI.js'}},
                createWindow: expect.any(Function),
            });

            expect(handler({url, frameName: name})).toEqual({action: 'deny'});
        });

        it('should let the caller build the window around what the page opens, and answer true', async () => {
            const {host, handler} = makeHostWithHandler();
            const {build, answered, contents} = requestWindow(host);
            const {url, name} = lastRequest(host);
            const {createWindow} = handler({url, frameName: name});
            await flushPromises();
            expect(build).not.toHaveBeenCalled();
            expect(answered).not.toHaveBeenCalled();

            const options = {webPreferences: {preload: '/preload/internalAPI.js'}, webContents: {}};
            expect(createWindow(options)).toBe(contents);

            expect(build).toHaveBeenCalledTimes(1);
            expect(build).toHaveBeenCalledWith(options);
            expect(WebContentsView).not.toHaveBeenCalled();
            await flushPromises();
            expect(answered).toHaveBeenCalledTimes(1);
            expect(answered).toHaveBeenCalledWith(true);

            // The time that was given changes nothing afterwards
            jest.advanceTimersByTime(OPEN_TIMEOUT_MS * 2);
            await flushPromises();
            expect(build).toHaveBeenCalledTimes(1);
            expect(answered).toHaveBeenCalledTimes(1);
        });

        it('should give each request a name of its own, views and windows alike', () => {
            const {host, handler} = makeHostWithHandler();
            request(host);
            const view = lastRequest(host);
            const first = requestWindow(host, 'boosted.html?view=dms');
            const dms = lastRequest(host);
            const second = requestWindow(host, 'boosted.html?view=channels');
            const channels = lastRequest(host);

            expect(new Set([view.name, dms.name, channels.name]).size).toBe(3);
            expect(handler({url: channels.url, frameName: dms.name})).toEqual({action: 'deny'});
            expect(handler({url: dms.url, frameName: channels.name})).toEqual({action: 'deny'});

            handler({url: channels.url, frameName: channels.name}).createWindow({});
            expect(second.build).toHaveBeenCalledTimes(1);
            expect(first.build).not.toHaveBeenCalled();

            handler({url: dms.url, frameName: dms.name}).createWindow({});
            expect(first.build).toHaveBeenCalledTimes(1);
            expect(WebContentsView).not.toHaveBeenCalled();
        });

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
        ])('should answer false at once, having asked and built nothing, when %s', async (why, makeTheHost) => {
            const host = makeTheHost();
            const {build, answered} = requestWindow(host);

            await flushPromises();
            expect(answered).toHaveBeenCalledTimes(1);
            expect(answered).toHaveBeenCalledWith(false);
            expect(build).not.toHaveBeenCalled();
            expect(WebContentsView).not.toHaveBeenCalled();
            if (host) {
                expect(host.executeJavaScript).not.toHaveBeenCalled();
            }
        });

        it('should ask the window page for another value of MM_BOOSTED_OWN_PROCESS_VIEWS', async () => {
            process.env.MM_BOOSTED_OWN_PROCESS_VIEWS = '0';
            const host = makeHost();
            const {answered} = requestWindow(host);

            await flushPromises();
            expect(host.executeJavaScript).toHaveBeenCalledTimes(1);
            expect(answered).not.toHaveBeenCalled();
        });

        it('should answer false when the window page cannot run the request, and deny what it opens later', async () => {
            const {host, handler} = makeHostWithHandler();
            host.executeJavaScript.mockImplementation(() => Promise.reject(new Error('Script failed to execute')));
            const {build, answered} = requestWindow(host);
            const {url, name} = lastRequest(host);

            await flushPromises();
            expect(answered).toHaveBeenCalledTimes(1);
            expect(answered).toHaveBeenCalledWith(false);

            expect(handler({url, frameName: name})).toEqual({action: 'deny'});
            jest.advanceTimersByTime(OPEN_TIMEOUT_MS * 2);
            await flushPromises();
            expect(build).not.toHaveBeenCalled();
            expect(answered).toHaveBeenCalledTimes(1);
        });

        it('should answer false when the window page does not open the window in time', async () => {
            const {host} = makeHostWithHandler();
            host.executeJavaScript.mockImplementation(() => new Promise(() => {}));
            const {build, answered} = requestWindow(host);

            jest.advanceTimersByTime(OPEN_TIMEOUT_MS - 1);
            await flushPromises();
            expect(answered).not.toHaveBeenCalled();

            jest.advanceTimersByTime(1);
            await flushPromises();
            expect(answered).toHaveBeenCalledTimes(1);
            expect(answered).toHaveBeenCalledWith(false);
            expect(build).not.toHaveBeenCalled();
        });

        it('should deny a window that the window page opens after the time is up', async () => {
            const {host, handler} = makeHostWithHandler();
            const {build, answered} = requestWindow(host);
            const {url, name} = lastRequest(host);

            jest.advanceTimersByTime(OPEN_TIMEOUT_MS);
            await flushPromises();
            expect(answered).toHaveBeenCalledWith(false);

            expect(handler({url, frameName: name})).toEqual({action: 'deny'});
            expect(build).not.toHaveBeenCalled();
            expect(answered).toHaveBeenCalledTimes(1);
        });

        it('should build a window that is opened just in time', async () => {
            const {host, handler} = makeHostWithHandler();
            const {build, answered} = requestWindow(host);
            const {url, name} = lastRequest(host);

            jest.advanceTimersByTime(OPEN_TIMEOUT_MS - 1);
            handler({url, frameName: name}).createWindow({});
            jest.advanceTimersByTime(OPEN_TIMEOUT_MS);
            await flushPromises();

            expect(build).toHaveBeenCalledTimes(1);
            expect(answered).toHaveBeenCalledTimes(1);
            expect(answered).toHaveBeenCalledWith(true);
        });

        it('should still answer true when the request fails after the page has opened the window', async () => {
            const {host, handler} = makeHostWithHandler();
            let fail;
            host.executeJavaScript.mockImplementation(() => new Promise((resolve, reject) => {
                fail = reject;
            }));
            const {build, answered} = requestWindow(host);
            const {url, name} = lastRequest(host);
            handler({url, frameName: name}).createWindow({});

            fail(new Error('Script failed to execute'));
            await flushPromises();

            expect(build).toHaveBeenCalledTimes(1);
            expect(answered).toHaveBeenCalledTimes(1);
            expect(answered).toHaveBeenCalledWith(true);
        });

        it('should answer false and let go of the page when the window cannot be built around it', async () => {
            const {host, handler} = makeHostWithHandler();
            const answered = jest.fn();
            const build = jest.fn(() => {
                throw new Error('no window');
            });
            openInternalWindow(host, WINDOW_PAGE, build).then(answered);
            const {url, name} = lastRequest(host);
            const {createWindow} = handler({url, frameName: name});
            expect(BrowserWindow).not.toHaveBeenCalled();

            const options = {webPreferences: {preload: '/preload/internalAPI.js'}, webContents: {}, show: true};
            const contents = createWindow(options);

            // The page gets a hidden window of its own, and that is what the browser is given
            expect(build).toHaveBeenCalledTimes(1);
            expect(build).toHaveBeenCalledWith(options);
            expect(BrowserWindow).toHaveBeenCalledTimes(1);
            expect(BrowserWindow).toHaveBeenCalledWith({...options, show: false});
            const discarded = lastWindow();
            expect(contents).toBe(discarded.webContents);
            expect(discarded.destroy).not.toHaveBeenCalled();
            expect(WebContentsView).not.toHaveBeenCalled();

            await flushPromises();
            expect(answered).toHaveBeenCalledTimes(1);
            expect(answered).toHaveBeenCalledWith(false);

            jest.advanceTimersByTime(0);
            expect(discarded.destroy).toHaveBeenCalledTimes(1);

            // Nothing more comes of it: not a second answer, not a second window
            expect(handler({url, frameName: name})).toEqual({action: 'deny'});
            jest.advanceTimersByTime(OPEN_TIMEOUT_MS * 2);
            await flushPromises();
            expect(build).toHaveBeenCalledTimes(1);
            expect(answered).toHaveBeenCalledTimes(1);
            expect(BrowserWindow).toHaveBeenCalledTimes(1);
        });
    });

    describe('discardOpenedPage', () => {
        it('should give the page a hidden window made from the options, and hand back its page', () => {
            const options = {webPreferences: {preload: '/preload/internalAPI.js'}, webContents: {}, width: 300};
            const contents = discardOpenedPage(options);

            expect(BrowserWindow).toHaveBeenCalledTimes(1);
            expect(BrowserWindow).toHaveBeenCalledWith({...options, show: false});
            expect(contents).toBe(lastWindow().webContents);
            expect(options).not.toHaveProperty('show'); // the options are left as they were
        });

        it('should hide the window whatever the options say', () => {
            discardOpenedPage({show: true, width: 300});

            expect(BrowserWindow).toHaveBeenCalledWith({show: false, width: 300});
        });

        it('should destroy the window right after, and not before', () => {
            discardOpenedPage({});
            const window = lastWindow();
            expect(window.destroy).not.toHaveBeenCalled();

            jest.advanceTimersByTime(0);
            expect(window.isDestroyed).toHaveBeenCalledTimes(1);
            expect(window.destroy).toHaveBeenCalledTimes(1);
        });

        it('should leave alone a window that is destroyed already', () => {
            discardOpenedPage({});
            const window = lastWindow();
            window.isDestroyed.mockReturnValue(true);

            jest.advanceTimersByTime(0);
            expect(window.isDestroyed).toHaveBeenCalledTimes(1);
            expect(window.destroy).not.toHaveBeenCalled();
        });
    });
});
