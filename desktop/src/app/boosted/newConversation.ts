// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// The list windows hide the web app's own navigation column, and with it the only buttons that
// start a conversation. The windows have buttons of their own for it; each opens the web app's
// own dialog (new message to one or several people, new channel, list of channels to join) in
// the window's conversation view, so that everything such a dialog offers is there.

export type NewConversation = 'message' | 'channel' | 'browse';

/**
 * Runs inside the web app. Self-contained on purpose: it is sent to the page as text.
 * Opens the menu behind the web app's "add" button and chooses the entry wanted, by its
 * identifier or, failing that, by its words. Resolves false when either is not to be found.
 */
async function chooseInAddMenu(wanted: string): Promise<boolean> {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const ids: Record<string, RegExp> = {
        message: /direct.?message/i,
        channel: /new.?channel|create.?channel/i,
        browse: /more.?channels|browse.?channels/i,
    };
    const words: Record<string, RegExp> = {
        message: /^(open a )?direct message$/i,
        channel: /^create (a )?new channel$/i,
        browse: /^browse channels$/i,
    };
    const button = document.getElementById('browseOrAddChannelMenuButton') ??
        [...document.querySelectorAll<HTMLElement>('button[aria-label]')].find((b) => (/browse or create/i).test(b.getAttribute('aria-label') ?? ''));
    if (!button) {
        return false;
    }
    button.click();
    for (let i = 0; i < 20; i++) {
        await sleep(50); // eslint-disable-line no-await-in-loop
        const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menu"] li, .Menu__content li')];
        const item = items.find((e) => ids[wanted].test(e.id)) ?? items.find((e) => words[wanted].test((e.textContent ?? '').trim()));
        if (item) {
            item.click();
            return true;
        }
    }

    // The menu opened without the entry: close it again
    document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true}));
    document.getElementById('backdropForMenuComponent')?.click();
    return false;
}

export const addMenuScript = (wanted: NewConversation) => `(${chooseInAddMenu.toString()})(${JSON.stringify(wanted)})`;

/** Whether one of the web app's dialogs is open. */
export const DIALOG_IS_OPEN = "Boolean(document.querySelector('body > .modal, .modal.in, [role=\"dialog\"]'))";

/** The web app's keyboard shortcut for the same dialog, where it has one. */
export const SHORTCUT: Partial<Record<NewConversation, string>> = {message: 'K', browse: 'L'};
