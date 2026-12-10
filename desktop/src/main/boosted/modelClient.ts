// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {ModelEndpoint} from 'common/boosted/types';

// Long enough for a small model running on a processor: a long conversation takes it minutes.
export const MODEL_TIMEOUT_MS = 180 * 1000;

type ChatMessage = {role: 'system' | 'user'; content: string};

/** What one request cost, in tokens. `estimated` when the service did not say and it was worked out from the length of the texts. */
export type ModelUsage = {tokens: number; estimated: boolean};

export function usageOf(data: any, messages: ChatMessage[], reply: string): ModelUsage {
    const usage = data?.usage;
    const total = Number(usage?.total_tokens) || (Number(usage?.prompt_tokens) || 0) + (Number(usage?.completion_tokens) || 0);
    if (Number.isFinite(total) && total > 0) {
        return {tokens: Math.round(total), estimated: false};
    }

    // About four characters a token: the usual rule of thumb, good enough for a gauge.
    const chars = messages.reduce((n, m) => n + m.content.length, 0) + reply.length;
    return {tokens: Math.ceil(chars / 4), estimated: true};
}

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

function statusHint(status: number): string {
    if (status === 401 || status === 403) {
        return ' (the key was refused)';
    }
    if (status === 404) {
        return ' (check the URL and the model name)';
    }
    if (status === 429) {
        return ' (rate limit or quota reached)';
    }
    return status >= 500 ? ' (the service is temporarily unavailable; try again)' : '';
}

/**
 * One chat completion on an OpenAI-compatible endpoint. Returns the reply text. Error messages
 * carry the status and the host only: never the credential, never the conversation.
 */
export async function complete(endpoint: ModelEndpoint, key: string | undefined, messages: ChatMessage[], timeoutMs = MODEL_TIMEOUT_MS, retryWhenBusy = false, onUsage?: (usage: ModelUsage) => void): Promise<string> {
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
    if (retryWhenBusy && (response.status === 429 || response.status >= 500)) {
        // Busy or briefly unavailable: one more try after a pause. Only for a test the user is
        // waiting on; background analysis pauses the endpoint and comes back later by itself.
        await new Promise((resolve) => setTimeout(resolve, 2000));
        try {
            response = await post(endpoint, key, body, timeoutMs);
        } catch {
            throw new Error(`${host}: could not connect`);
        }
    }
    if (!response.ok) {
        const hint = statusHint(response.status);
        throw new Error(`${host}: HTTP ${response.status}${hint}`);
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
    onUsage?.(usageOf(data, messages, content));
    return content;
}

/** Checks URL, credential and model name with one tiny request. */
export async function testEndpoint(endpoint: ModelEndpoint, key: string | undefined, onUsage?: (usage: ModelUsage) => void): Promise<void> {
    await complete(endpoint, key, [
        {role: 'system', content: 'Reply with JSON only.'},
        {role: 'user', content: 'Reply with {"ok": true}'},
    ], 20 * 1000, true, onUsage);
}
