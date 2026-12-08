// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// The search field of a list window searches messages with the web app's own search: the
// results appear in the web app's panel next to the conversation, with its links to each
// message. The web app's bar is not shown in these windows, so its search is worked from here.

/**
 * Runs inside the web app. Self-contained on purpose: it is sent to the page as text.
 * Opens the web app's search, writes the terms in it and submits. Resolves false when the web
 * app has no search to be found.
 */
async function searchInPage(terms: string): Promise<boolean> {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const field = () => [...document.querySelectorAll('input')].find((input) => {
        const names = `${input.placeholder} ${input.id} ${input.getAttribute('aria-label') ?? ''} ${input.className}`;
        return (/search/i).test(names) && input.type !== 'file' && Boolean(input.offsetParent);
    });
    let input = field();
    if (!input) {
        const opener = document.getElementById('searchFormContainer') ?? document.querySelector<HTMLElement>('#global-header [class*="earch"][role="button"], #global-header [class*="earch"] button');
        opener?.click();
        for (let i = 0; i < 60 && !input; i++) {
            await sleep(50); // eslint-disable-line no-await-in-loop
            input = field();
        }
    }
    if (!input) {
        return false;
    }
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, terms);
    input.dispatchEvent(new Event('input', {bubbles: true}));
    await sleep(150);
    input.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true}));
    return true;
}

export const searchScript = (terms: string) => `(${searchInPage.toString()})(${JSON.stringify(terms)})`;
