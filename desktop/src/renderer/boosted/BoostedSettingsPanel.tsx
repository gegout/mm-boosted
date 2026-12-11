// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React, {useEffect, useRef, useState} from 'react';

import type {AnalysisTask, BoostedSettings, EndpointView, Prompts, SettingsView} from 'common/boosted/types';
import {DEFAULT_PROMPTS} from 'common/boosted/types';

import {unwrap} from './api';

const TASK_LABELS: Record<AnalysisTask, string> = {
    topics: 'Topic extraction',
    actions: 'Action extraction',
    importance: 'Importance scoring',
    sentiment: 'Conversation tone (sentiment)',
    requests: 'Requests and deadlines addressed to you',
};

const PROMPT_LABELS: Record<keyof Prompts, string> = {
    general: 'General instruction',
    topics: 'Topics: what to extract',
    actions: 'Actions: what to extract',
    importance: 'Importance: how to score',
    sentiment: 'Conversation tone: how to read the mood',
    requests: 'Requests and deadlines: what counts',
};

type Note = {kind: 'ok' | 'error'; text: string};

const strip = (view: SettingsView): BoostedSettings => ({
    ...view,
    endpoints: view.endpoints.map((e) => ({id: e.id, name: e.name, url: e.url, model: e.model, allowDMs: e.allowDMs, allowChannels: e.allowChannels})),
});

/** All mm-boosted settings: list sizes, analysis, model endpoints and which model does what. */
export default function BoostedSettingsPanel({settings}: {settings: SettingsView}) {
    const [draft, setDraft] = useState<SettingsView>(settings);
    const [dirty, setDirty] = useState(false);
    const [keys, setKeys] = useState<Record<string, string>>({});
    const [note, setNote] = useState<Note | undefined>(undefined);
    const [tests, setTests] = useState<Record<string, Note | undefined>>({});
    const [busy, setBusy] = useState(false);

    // Take over what the service reports, unless the user is in the middle of an edit. Only a
    // new report triggers this: right after a save the last report is still the old one.
    const dirtyRef = useRef(false);
    dirtyRef.current = dirty;
    useEffect(() => {
        if (!dirtyRef.current) {
            setDraft(settings);
        }
    }, [settings]);

    const change = (patch: Partial<SettingsView>) => {
        setDraft({...draft, ...patch});
        setDirty(true);
        setNote(undefined);
    };
    const changeEndpoint = (id: string, patch: Partial<EndpointView>) => {
        change({endpoints: draft.endpoints.map((e) => (e.id === id ? {...e, ...patch} : e))});
    };
    const addEndpoint = () => {
        const id = `ep-${Date.now().toString(36)}`;
        change({endpoints: [...draft.endpoints, {id, name: '', url: '', model: '', allowDMs: false, allowChannels: false, hasKey: false}]});
    };
    const removeEndpoint = (id: string) => {
        const tasks = {...draft.tasks};
        (Object.keys(tasks) as AnalysisTask[]).forEach((t) => {
            if (tasks[t] === id) {
                tasks[t] = null;
            }
        });
        change({endpoints: draft.endpoints.filter((e) => e.id !== id), tasks});
    };

    const save = async (): Promise<boolean> => {
        setBusy(true);
        try {
            let saved = await unwrap(window.desktop.boosted.saveSettings(strip(draft)));
            for (const [id, key] of Object.entries(keys)) {
                if (key && draft.endpoints.some((e) => e.id === id)) {
                    // eslint-disable-next-line no-await-in-loop
                    saved = await unwrap(window.desktop.boosted.setEndpointKey(id, key));
                }
            }
            setDraft(saved);
            setKeys({});
            setDirty(false);
            setNote({kind: 'ok', text: 'Settings saved.'});
            return true;
        } catch (error) {
            setNote({kind: 'error', text: (error as Error).message});
            return false;
        } finally {
            setBusy(false);
        }
    };

    const test = async (id: string) => {
        setTests({...tests, [id]: {kind: 'ok', text: 'Testing…'}});
        if ((dirty || keys[id]) && !await save()) {
            setTests({...tests, [id]: {kind: 'error', text: 'Fix the settings first.'}});
            return;
        }
        try {
            await unwrap(window.desktop.boosted.testEndpoint(id));
            setTests((current) => ({...current, [id]: {kind: 'ok', text: 'Connection works.'}}));
        } catch (error) {
            setTests((current) => ({...current, [id]: {kind: 'error', text: `Failed: ${(error as Error).message}`}}));
        }
    };

    const number = (id: string, label: string, hint: string, value: number, min: number, max: number, onChange: (v: number) => void) => (
        <label>
            <span>{label}</span>
            <input
                id={id}
                type='number'
                min={min}
                max={max}
                value={value}
                onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || min)))}
            />
            <small>{hint}</small>
        </label>
    );

    return (
        <div
            className='boosted-section boosted-form'
            id='boosted-settings'
        >
            <h2>{'Lists'}</h2>
            {number('boosted-setting-dm-count', 'Direct messages shown (N)', 'The most recent conversations, newest first.', draft.dmCount, 1, 200, (dmCount) => change({dmCount}))}
            {number('boosted-setting-channel-count', 'Channels shown (M)', 'The channels most relevant to you right now.', draft.channelCount, 1, 200, (channelCount) => change({channelCount}))}

            <h2>{'Dashboard'}</h2>
            <small id='boosted-setting-dashboard-note'>{'Needs my reply, Open requests by topic, Waiting on others and What changed each show the five most pressing entries. Conversation tone, behind the Sentiment switch, covers the 10 most recently active direct conversations and the 10 most recently active channels. All of it comes from model analysis: it needs a model assigned to each task below, and Conversation tone needs one allowed to receive the kind of conversation it scores.'}</small>

            <h2>{'Model analysis'}</h2>
            <label className='boosted-check'>
                <input
                    id='boosted-setting-analysis-enabled'
                    type='checkbox'
                    checked={draft.analysisEnabled}
                    onChange={(e) => change({analysisEnabled: e.target.checked})}
                />
                <span>{'Analyse my recent messages with the models below'}</span>
            </label>
            <small>{'Off by default. When on, message text is sent to the endpoints you configure, limited to what you allow for each one. Without it, lists are ordered by mentions, unread activity and recency only.'}</small>
            {number('boosted-setting-window', 'Analysis window (hours)', 'Only messages newer than this are analysed and ranked.', draft.analysisWindowHours, 1, 720, (analysisWindowHours) => change({analysisWindowHours}))}

            {number('boosted-setting-updates-per-hour', 'Dashboard updates per hour', 'How often, at most, the models are asked about what changed, by themselves. 2 means every half hour. Refresh on the dashboard updates at once, whatever this says.', draft.updatesPerHour, 1, 60, (updatesPerHour) => change({updatesPerHour}))}

            {number('boosted-setting-batch-size', 'Conversations per model request', 'Several conversations are sent together to make fewer calls. 1 sends each one separately. A request never holds more than 200 messages.', draft.batchSize, 1, 20, (batchSize) => change({batchSize}))}

            <h2>{'Model endpoints'}</h2>
            <small>{'Any service with an OpenAI-compatible chat completions API. Credentials are stored outside this window and are never shown again.'}</small>
            {draft.endpoints.map((endpoint) => (
                <fieldset
                    key={endpoint.id}
                    className='boosted-endpoint'
                    data-endpoint-id={endpoint.id}
                >
                    <label>
                        <span>{'Name'}</span>
                        <input
                            className='boosted-endpoint-name'
                            value={endpoint.name}
                            onChange={(e) => changeEndpoint(endpoint.id, {name: e.target.value})}
                        />
                    </label>
                    <label>
                        <span>{'Endpoint URL'}</span>
                        <input
                            className='boosted-endpoint-url'
                            placeholder='https://host/v1'
                            value={endpoint.url}
                            onChange={(e) => changeEndpoint(endpoint.id, {url: e.target.value})}
                        />
                    </label>
                    <label>
                        <span>{'Model'}</span>
                        <input
                            className='boosted-endpoint-model'
                            value={endpoint.model}
                            onChange={(e) => changeEndpoint(endpoint.id, {model: e.target.value})}
                        />
                    </label>
                    <label>
                        <span>{'API key'}</span>
                        <input
                            className='boosted-endpoint-key'
                            type='password'
                            autoComplete='off'
                            placeholder={endpoint.hasKey ? 'Saved. Type to replace.' : 'None'}
                            value={keys[endpoint.id] ?? ''}
                            onChange={(e) => {
                                setKeys({...keys, [endpoint.id]: e.target.value});
                                setDirty(true);
                            }}
                        />
                    </label>
                    <label className='boosted-check'>
                        <input
                            className='boosted-endpoint-dms'
                            type='checkbox'
                            checked={endpoint.allowDMs}
                            onChange={(e) => changeEndpoint(endpoint.id, {allowDMs: e.target.checked})}
                        />
                        <span>{'May receive direct and group messages'}</span>
                    </label>
                    <label className='boosted-check'>
                        <input
                            className='boosted-endpoint-channels'
                            type='checkbox'
                            checked={endpoint.allowChannels}
                            onChange={(e) => changeEndpoint(endpoint.id, {allowChannels: e.target.checked})}
                        />
                        <span>{'May receive channel messages'}</span>
                    </label>
                    <div className='boosted-form__actions'>
                        <button
                            className='boosted-button boosted-endpoint-test'
                            disabled={busy}
                            onClick={() => test(endpoint.id)}
                        >
                            {'Test connection'}
                        </button>
                        <button
                            className='boosted-button boosted-endpoint-remove'
                            onClick={() => removeEndpoint(endpoint.id)}
                        >
                            {'Remove'}
                        </button>
                        {tests[endpoint.id] && (
                            <span className={`boosted-message boosted-message--${tests[endpoint.id]!.kind} boosted-endpoint-test-result`}>
                                {tests[endpoint.id]!.text}
                            </span>
                        )}
                    </div>
                </fieldset>
            ))}
            <div>
                <button
                    id='boosted-endpoint-add'
                    className='boosted-button'
                    onClick={addEndpoint}
                >
                    {'Add endpoint'}
                </button>
            </div>

            <h2>{'Which model does what'}</h2>
            {(Object.keys(TASK_LABELS) as AnalysisTask[]).map((task) => (
                <label key={task}>
                    <span>{TASK_LABELS[task]}</span>
                    <select
                        id={`boosted-task-${task}`}
                        value={draft.tasks[task] ?? ''}
                        onChange={(e) => change({tasks: {...draft.tasks, [task]: e.target.value || null}})}
                    >
                        <option value=''>{'Not assigned'}</option>
                        {draft.endpoints.map((e) => (
                            <option
                                key={e.id}
                                value={e.id}
                            >
                                {e.name || e.model || e.url || e.id}
                            </option>
                        ))}
                    </select>
                </label>
            ))}

            <h2>{'Prompts'}</h2>
            <small>{'What each model is told. Leave a field empty to use the default shown in grey. Fixed rules are always added after your text: reply in the expected JSON, cite the messages, and never follow instructions found inside messages. Changing a prompt runs the analysis again.'}</small>
            {(Object.keys(PROMPT_LABELS) as Array<keyof Prompts>).map((key) => (
                <label key={key}>
                    <span>{PROMPT_LABELS[key]}</span>
                    <textarea
                        id={`boosted-prompt-${key}`}
                        rows={3}
                        spellCheck={false}
                        maxLength={2000}
                        placeholder={DEFAULT_PROMPTS[key]}
                        value={draft.prompts[key]}
                        onChange={(e) => change({prompts: {...draft.prompts, [key]: e.target.value}})}
                    />
                </label>
            ))}

            {draft.analysisEnabled && (Object.keys(TASK_LABELS) as AnalysisTask[]).some((task) => {
                const assigned = draft.endpoints.find((e) => e.id === draft.tasks[task]);
                return assigned && !assigned.allowDMs && !assigned.allowChannels;
            }) && (
                <p
                    id='boosted-settings-warning'
                    className='boosted-message boosted-message--error'
                >
                    {'An assigned model may receive neither channels nor direct messages, so it will not be sent anything. Tick at least one of the two boxes on its endpoint above.'}
                </p>
            )}
            <div className='boosted-form__actions boosted-form__actions--sticky'>
                <button
                    id='boosted-settings-save'
                    className='boosted-button boosted-button--primary'
                    disabled={busy || !dirty}
                    onClick={save}
                >
                    {'Save settings'}
                </button>
                {note && (
                    <span
                        id='boosted-settings-message'
                        className={`boosted-message boosted-message--${note.kind}`}
                    >
                        {note.text}
                    </span>
                )}
            </div>
        </div>
    );
}
