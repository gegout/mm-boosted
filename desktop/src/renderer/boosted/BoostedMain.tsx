// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';

import type {ActionItem, BoostedState, ProfileInfo, ProfilePatch, SourceRef, Topic} from 'common/boosted/types';

import {clock, timeAgo, unwrap, useBoostedState} from './api';
import BoostedLogo from './BoostedLogo';
import BoostedSettingsPanel from './BoostedSettingsPanel';

import './boosted.scss';

type Section = 'dashboard' | 'profile' | 'settings';

function SourceLinks({sources}: {sources: SourceRef[]}) {
    return (
        <span className='boosted-sources'>
            {sources.map((source, index) => (
                <button
                    key={source.postId}
                    className='boosted-link boosted-source'
                    data-post-id={source.postId}
                    onClick={() => window.desktop.boosted.openLink({postId: source.postId})}
                >
                    {index === 0 ? 'Open message' : `+${index}`}
                </button>
            ))}
        </span>
    );
}

function Dashboard({state}: {state: BoostedState}) {
    const {analysis} = state;
    const open = state.actions.filter((a) => a.status === 'open');
    const done = state.actions.filter((a) => a.status === 'done');
    let status: React.ReactNode;
    if (!analysis.enabled) {
        status = 'Model analysis is off. Turn it on in Settings to fill this dashboard.';
    } else if (analysis.state === 'running') {
        status = `Analysing ${analysis.pending} conversation${analysis.pending === 1 ? '' : 's'}…`;
    } else if (analysis.state === 'error') {
        status = `The model could not be reached (${analysis.lastError}). Showing the last results.`;
    } else {
        status = 'Up to date.';
    }
    const renderAction = (action: ActionItem) => (
        <li
            key={action.id}
            className={`boosted-item boosted-action boosted-action--${action.status}`}
            data-action-id={action.id}
        >
            <div className='boosted-item__title'>{action.task}</div>
            <div className='boosted-item__meta'>
                <span>{action.conversation}</span>
                {action.owner && <span className='boosted-owner'>{`Owner: @${action.owner}`}</span>}
                {action.due && <span className='boosted-due'>{`Due: ${action.due}`}</span>}
                {action.status === 'done' && <span className='boosted-done'>{'Completed'}</span>}
                <SourceLinks sources={action.sources}/>
            </div>
        </li>
    );
    const renderTopic = (topic: Topic) => (
        <li
            key={topic.id}
            className='boosted-item boosted-topic'
            data-topic-id={topic.id}
        >
            <div className='boosted-item__title'>{topic.title}</div>
            {topic.summary && <div className='boosted-item__text'>{topic.summary}</div>}
            <div className='boosted-item__meta'>
                <span>{topic.conversation}</span>
                <SourceLinks sources={topic.sources}/>
            </div>
        </li>
    );
    return (
        <div
            className='boosted-section'
            id='boosted-dashboard'
        >
            <div
                className={`boosted-status boosted-status--${analysis.state}`}
                id='boosted-analysis-status'
                data-state={analysis.state}
            >
                <span>{status}</span>
                <span
                    className='boosted-status__time'
                    id='boosted-last-update'
                    title={clock(analysis.lastSuccessAt)}
                >
                    {`Last updated: ${analysis.lastSuccessAt ? `${clock(analysis.lastSuccessAt)} (${timeAgo(analysis.lastSuccessAt)})` : 'never'}`}
                </span>
            </div>
            <div className='boosted-columns'>
                <section>
                    <h2>{`Open actions (${open.length})`}</h2>
                    {open.length === 0 && <p className='boosted-empty'>{'No open actions found in the recent messages.'}</p>}
                    <ul id='boosted-actions'>{open.map(renderAction)}</ul>
                    {done.length > 0 && (
                        <>
                            <h3>{`Completed (${done.length})`}</h3>
                            <ul id='boosted-actions-done'>{done.map(renderAction)}</ul>
                        </>
                    )}
                </section>
                <section>
                    <h2>{`Key topics (${state.topics.length})`}</h2>
                    {state.topics.length === 0 && <p className='boosted-empty'>{'No topics yet.'}</p>}
                    <ul id='boosted-topics'>{state.topics.map(renderTopic)}</ul>
                </section>
            </div>
        </div>
    );
}

const PROFILE_FIELDS: Array<{key: keyof ProfilePatch; label: string}> = [
    {key: 'first_name', label: 'First name'},
    {key: 'last_name', label: 'Last name'},
    {key: 'nickname', label: 'Nickname'},
    {key: 'position', label: 'Position'},
    {key: 'username', label: 'Username'},
];

function Profile() {
    const [info, setInfo] = useState<ProfileInfo | undefined>(undefined);
    const [draft, setDraft] = useState<ProfilePatch>({});
    const [message, setMessage] = useState<{kind: 'ok' | 'error'; text: string} | undefined>(undefined);
    const [saving, setSaving] = useState(false);

    const load = useCallback(async () => {
        try {
            const profile = await unwrap(window.desktop.boosted.getProfile());
            setInfo(profile);
            setDraft(Object.fromEntries(PROFILE_FIELDS.map((f) => [f.key, profile.user[f.key] ?? ''])));
        } catch (error) {
            setMessage({kind: 'error', text: (error as Error).message});
        }
    }, []);
    useEffect(() => {
        load();
    }, [load]);

    const save = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!info) {
            return;
        }
        const patch: ProfilePatch = {};
        for (const {key} of PROFILE_FIELDS) {
            if (info.editable[key] && (draft[key] ?? '') !== (info.user[key] ?? '')) {
                patch[key] = draft[key] ?? '';
            }
        }
        if (!Object.keys(patch).length) {
            setMessage({kind: 'ok', text: 'Nothing to save.'});
            return;
        }
        setSaving(true);
        try {
            await unwrap(window.desktop.boosted.saveProfile(patch));
            await load();
            setMessage({kind: 'ok', text: 'Profile saved.'});
        } catch (error) {
            setMessage({kind: 'error', text: (error as Error).message});
        } finally {
            setSaving(false);
        }
    };

    if (!info) {
        return (
            <div
                className='boosted-section'
                id='boosted-profile'
            >
                {message ? <p className='boosted-message boosted-message--error'>{message.text}</p> : <p className='boosted-empty'>{'Loading your profile…'}</p>}
            </div>
        );
    }
    return (
        <form
            className='boosted-section boosted-form'
            id='boosted-profile'
            onSubmit={save}
        >
            <h2>{'Your Mattermost profile'}</h2>
            {PROFILE_FIELDS.map(({key, label}) => (
                <label key={key}>
                    <span>{label}</span>
                    <input
                        id={`boosted-profile-${key}`}
                        value={draft[key] ?? ''}
                        disabled={!info.editable[key] || saving}
                        title={info.editable[key] ? undefined : 'Managed by your organisation'}
                        onChange={(e) => setDraft({...draft, [key]: e.target.value})}
                    />
                </label>
            ))}
            <label>
                <span>{'Email'}</span>
                <input
                    id='boosted-profile-email'
                    value={info.user.email ?? ''}
                    disabled={true}
                    title='Changing the email address needs your password; do it in Mattermost'
                />
            </label>
            <div className='boosted-form__actions'>
                <button
                    type='submit'
                    className='boosted-button boosted-button--primary'
                    id='boosted-profile-save'
                    disabled={saving}
                >
                    {'Save profile'}
                </button>
                {message && (
                    <span
                        className={`boosted-message boosted-message--${message.kind}`}
                        id='boosted-profile-message'
                    >
                        {message.text}
                    </span>
                )}
            </div>
        </form>
    );
}

type PanelKind = 'account' | 'settings';
const PANEL_TITLES: Record<PanelKind, string> = {account: 'Status and account', settings: 'Mattermost settings'};

/**
 * Hosts a panel of the Mattermost web app (its account menu or its settings dialog). The page
 * only reserves the space; the main process places the server view there.
 */
function WebAppPanel({kind, onClose}: {kind: PanelKind; onClose: () => void}) {
    const area = useRef<HTMLDivElement>(null);
    const [error, setError] = useState<string | undefined>(undefined);
    useLayoutEffect(() => {
        const place = () => {
            const box = area.current?.getBoundingClientRect();
            if (box && box.width > 0 && box.height > 0) {
                window.desktop.boosted.showPanel(kind, {x: box.x, y: box.y, width: box.width, height: box.height}).then((r) => {
                    if (!r.ok) {
                        setError(r.error);
                    }
                });
            }
        };
        place();
        window.addEventListener('resize', place);
        const off = window.desktop.boosted.onPanelClosed(onClose);
        return () => {
            window.removeEventListener('resize', place);
            off();
            window.desktop.boosted.showPanel(null);
        };
    }, [kind, onClose]);
    return (
        <div
            className='boosted-webpanel'
            id='boosted-webpanel'
            data-kind={kind}
        >
            <div className='boosted-webpanel__bar'>
                <button
                    id='boosted-webpanel-back'
                    className='boosted-button'
                    onClick={onClose}
                >
                    {'Back to settings'}
                </button>
                <strong>{PANEL_TITLES[kind]}</strong>
                {error && <span className='boosted-message boosted-message--error'>{error}</span>}
            </div>
            <div
                className='boosted-webpanel__area'
                ref={area}
            />
        </div>
    );
}

/** The main window once signed in: dashboard, profile and settings, and the way to the other two windows. */
export default function BoostedMain() {
    const state = useBoostedState();
    const [section, setSection] = useState<Section>('dashboard');
    const [panel, setPanel] = useState<PanelKind | null>(null);
    const closePanel = useCallback(() => setPanel(null), []);
    const covered = Boolean(state?.loggedIn);
    useEffect(() => {
        document.body.classList.toggle('boosted-covered', covered);
    }, [covered]);
    if (!state?.loggedIn) {
        return null;
    }
    const tab = (id: Section, label: string) => (
        <button
            id={`boosted-tab-${id}`}
            className={`boosted-tab${section === id ? ' boosted-tab--active' : ''}`}
            onClick={() => {
                setPanel(null);
                setSection(id);
            }}
        >
            {label}
        </button>
    );
    return (
        <div
            className='boosted boosted-main'
            id='boosted-main'
        >
            <header className='boosted-header'>
                <BoostedLogo size={28}/>
                <div className='boosted-header__who'>
                    <strong id='boosted-me'>{state.me ? `@${state.me.username}` : 'Loading…'}</strong>
                    {state.serverName && <span>{` on ${state.serverName}`}</span>}
                </div>
                <nav className='boosted-tabs'>
                    {tab('dashboard', 'Dashboard')}
                    {tab('profile', 'Profile')}
                    {tab('settings', 'Settings')}
                </nav>
                <div className='boosted-header__windows'>
                    <button
                        id='boosted-open-dms'
                        className='boosted-button'
                        onClick={() => window.desktop.boosted.openWindow('dms')}
                    >
                        {'Direct messages'}
                    </button>
                    <button
                        id='boosted-open-channels'
                        className='boosted-button'
                        onClick={() => window.desktop.boosted.openWindow('channels')}
                    >
                        {'Channels'}
                    </button>
                </div>
            </header>
            <main className='boosted-content'>
                {section === 'dashboard' && <Dashboard state={state}/>}
                {section === 'profile' && <Profile/>}
                {section === 'settings' && panel && (
                    <WebAppPanel
                        kind={panel}
                        onClose={closePanel}
                    />
                )}
                {section === 'settings' && !panel && (
                    <>
                        <div className='boosted-section boosted-form'>
                            <h2>{'Mattermost account'}</h2>
                            <small>{'Your status, custom status and log out, and Mattermost\'s own notification, display, sidebar and advanced settings.'}</small>
                            <div className='boosted-form__actions'>
                                <button
                                    id='boosted-panel-account'
                                    className='boosted-button'
                                    onClick={() => setPanel('account')}
                                >
                                    {PANEL_TITLES.account}
                                </button>
                                <button
                                    id='boosted-panel-settings'
                                    className='boosted-button'
                                    onClick={() => setPanel('settings')}
                                >
                                    {PANEL_TITLES.settings}
                                </button>
                            </div>
                        </div>
                        <BoostedSettingsPanel settings={state.settings}/>
                    </>
                )}
            </main>
        </div>
    );
}
