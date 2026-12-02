// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {ModelEndpoint} from 'common/boosted/types';

export const MODEL_TIMEOUT_MS = 60 * 1000;

type ChatMessage = {role: 'system' | 'user'; content: string};

export function chatCompletionsURL(base: string): string {
    const trimmed = base.replace(/\/+$/, '');
    return trimmed.endsWith('/chat/completions') ? trimmed : `${trimmed}/chat/completions`;
}

async function post(endpoint: ModelEndpoint, key: string | undefined, body: Record<string, unknown>, timeoutMs: number) {
    const headers: Record<string, string> = {'Content-Type': 'application/json'};
    if (key) {
        headers.Authorization = `Bearer ${key}`;
    }

    // Plain Node fetch on purpose: no browser session, so no Mattermost cookie can travel
    // to a model endpoint.
    return fetch(chatCompletionsURL(endpoint.url), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
    });
}

/**
 * One chat completion on an OpenAI-compatible endpoint. Returns the reply text. Error messages
 * carry the status and the host only: never the credential, never the conversation.
 */
export async function complete(endpoint: ModelEndpoint, key: string | undefined, messages: ChatMessage[], timeoutMs = MODEL_TIMEOUT_MS): Promise<string> {
    const host = (() => {
        try {
            return new URL(endpoint.url).host;
        } catch {
            return 'the endpoint';
        }
    })();
    const body = {model: endpoint.model, messages, temperature: 0, response_format: {type: 'json_object'}};
    let response: Response;
    try {
        response = await post(endpoint, key, body, timeoutMs);
        if (response.status === 400) {
            // Some compatible servers do not know response_format, and some models accept
            // only their default temperature: ask again with the bare minimum.
            response = await post(endpoint, key, {model: body.model, messages: body.messages}, timeoutMs);
        }
    } catch (error: any) {
        const reason = error?.name === 'TimeoutError' ? `no answer within ${Math.round(timeoutMs / 1000)} s` : 'could not connect';
        throw new Error(`${host}: ${reason}`);
    }
    if (!response.ok) {
        throw new Error(`${host}: HTTP ${response.status}`);
    }
    let data: any;
    try {
        data = await response.json();
    } catch {
        throw new Error(`${host}: the reply is not JSON`);
    }
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content) {
        throw new Error(`${host}: the reply has no message content`);
    }
    return content;
}

/** Checks URL, credential and model name with one tiny request. */
export async function testEndpoint(endpoint: ModelEndpoint, key: string | undefined): Promise<void> {
    await complete(endpoint, key, [
        {role: 'system', content: 'Reply with JSON only.'},
        {role: 'user', content: 'Reply with {"ok": true}'},
    ], 20 * 1000);
}
