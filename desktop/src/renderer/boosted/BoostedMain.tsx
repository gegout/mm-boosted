// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';

import type {ActionItem, BoostedState, Presence, SourceRef, UserStatus} from 'common/boosted/types';

import {clock, timeAgo, unwrap, useBoostedState} from './api';
import BoostedSettingsPanel from './BoostedSettingsPanel';

import './boosted.scss';

type Section = 'dashboard' | 'settings';

const MAX_ITEMS = 5; // every rubric of the dashboard shows five entries at most

function openSource(source: SourceRef | undefined) {
    if (source) {
        window.desktop.boosted.openLink({postId: source.postId});
    }
}

/** A link to the message behind an entry, and smaller ones to the other messages. */
function SourceLinks({sources, label}: {sources: SourceRef[]; label: string}) {
    return (
        <span className='boosted-sources'>
            {sources.slice(1, 4).map((source, index) => (
                <button
                    key={source.postId}
                    className='boosted-go boosted-go--more boosted-source'
                    data-post-id={source.postId}
                    title='Another message about this'
                    onClick={() => openSource(source)}
                >
                    {`+${index + 1}`}
                </button>
            ))}
            {sources[0] && (
                <button
                    className='boosted-go boosted-source'
                    data-post-id={sources[0].postId}
                    onClick={() => openSource(sources[0])}
                >
                    {label}
                    <span aria-hidden='true'>{' →'}</span>
                </button>
            )}
        </span>
    );
}

const where = (name: string, direct?: boolean) => (direct ? name : `#${name}`);

function ActionIcon({action}: {action: ActionItem}) {
    let shape: React.ReactNode;
    if (action.due) {
        shape = (
            <>
                <rect
                    x='4'
                    y='6'
                    width='24'
                    height='21'
                    rx='2'
                />
                <path d='M4 12h24M10 3v6M22 3v6'/>
            </>
        );
    } else if (action.direct) {
        shape = <path d='M5 6h22v16H14l-6 5v-5H5z'/>;
    } else {
        shape = (
            <>
                <circle
                    cx='11'
                    cy='11'
                    r='4.5'
                />
                <circle
                    cx='22'
                    cy='12'
                    r='3.5'
                />
                <path d='M3 27c0-5 3.5-8 8-8s8 3 8 8M21 19.5c4 0 7 2.5 7 7.5'/>
            </>
        );
    }
    return (
        <svg
            className='boosted-request__icon'
            viewBox='0 0 32 32'
            width='44'
            height='44'
            fill='none'
            stroke='currentColor'
            strokeWidth='1.6'
            strokeLinecap='round'
            strokeLinejoin='round'
            aria-hidden='true'
        >
            {shape}
        </svg>
    );
}

function Dashboard({state}: {state: BoostedState}) {
    const {analysis} = state;
    const me = state.me?.username;
    const openActions = state.actions.filter((a) => a.status === 'open');
    const waiting = openActions.filter((a) => a.owner && a.owner !== me);
    const mine = openActions.filter((a) => !a.owner || a.owner === me);

    // Open requests by topic: the open requests in the conversations a topic was raised in.
    const byTopic = state.topics.map((topic) => {
        const places = new Set(topic.sources.map((s) => s.channelId));
        return {topic, count: openActions.filter((a) => a.sources.some((s) => places.has(s.channelId))).length};
    }).filter((x) => x.count > 0).sort((a, b) => b.count - a.count).slice(0, MAX_ITEMS);
    const most = Math.max(1, ...byTopic.map((x) => x.count));

    let status: string | null = null;
    if (analysis.enabled && analysis.blocked === 'no-permission') {
        status = 'Analysis is on, but the assigned model is not allowed to receive anything. In Settings → mm-boosted, tick "May receive channel messages" and/or "May receive direct and group messages" for it.';
    } else if (analysis.enabled && analysis.blocked === 'no-model') {
        status = 'Analysis is on, but no model is assigned. In Settings → mm-boosted, choose a model under "Which model does what".';
    } else if (!analysis.enabled) {
        status = 'Model analysis is off. Turn it on in Settings to fill this dashboard.';
    } else if (analysis.state === 'running') {
        status = `Analysing ${analysis.pending} conversation${analysis.pending === 1 ? '' : 's'}…`;
    } else if (analysis.state === 'error') {
        status = `The model could not be reached (${analysis.lastError}). Showing the last results.`;
    }
    return (
        <div
            className='boosted-section boosted-dashboard'
            id='boosted-dashboard'
        >
            <div className='boosted-dashboard__head'>
                <div>
                    <h1>{'Attention dashboard'}</h1>
                    <p
                        className='boosted-dashboard__since'
                        id='boosted-last-update'
                        title={`Last updated: ${clock(analysis.lastSuccessAt)}`}
                    >
                        {`Last updated · ${analysis.lastSuccessAt ? `${clock(analysis.lastSuccessAt)} (${timeAgo(analysis.lastSuccessAt)})` : 'never'}`}
                    </p>
                </div>
                <button
                    id='boosted-refresh'
                    className='boosted-button boosted-button--large'
                    onClick={() => window.desktop.boosted.refresh()}
                >
                    <span aria-hidden='true'>{'↻ '}</span>
                    {'Refresh'}
                </button>
            </div>
            <div
                className={`boosted-status boosted-status--${analysis.blocked ? 'error' : analysis.state}`}
                id='boosted-analysis-status'
                data-state={analysis.state}
                data-blocked={analysis.blocked ?? ''}
                hidden={!status}
            >
                {status ?? 'Up to date.'}
            </div>
            <div className='boosted-dashboard__body'>
                <section className='boosted-dashboard__main'>
                    <h2>
                        {'Needs my reply'}
                        <span className='boosted-count'>{mine.length}</span>
                    </h2>
                    {mine.length === 0 && <p className='boosted-empty'>{'Nothing is waiting for your reply.'}</p>}
                    <ul id='boosted-actions'>
                        {mine.slice(0, MAX_ITEMS).map((action, index) => (
                            <li
                                key={action.id}
                                className={`boosted-item boosted-action boosted-request${index === 0 ? ' boosted-request--first' : ''}`}
                                data-action-id={action.id}
                            >
                                <ActionIcon action={action}/>
                                <div className='boosted-request__text'>
                                    <div className='boosted-item__title'>{action.task}</div>
                                    {action.quote && <div className='boosted-request__quote'>{`“${action.quote}”`}</div>}
                                    <div className='boosted-item__meta'>
                                        {[
                                            action.author,
                                            action.direct ? 'Direct message' : where(action.conversation),
                                            action.at ? timeAgo(action.at) : null,
                                        ].filter(Boolean).join(' · ')}
                                        {action.due && <span className='boosted-due'>{` · Due: ${action.due}`}</span>}
                                    </div>
                                </div>
                                <SourceLinks
                                    sources={action.sources}
                                    label={action.thread ? 'Open thread' : 'Open message'}
                                />
                            </li>
                        ))}
                    </ul>
                </section>
                <aside className='boosted-dashboard__side'>
                    <section>
                        <h2>{'Open requests by topic'}</h2>
                        {byTopic.length === 0 && <p className='boosted-empty'>{'No open request.'}</p>}
                        <ul
                            id='boosted-by-topic'
                            className='boosted-bars'
                        >
                            {byTopic.map(({topic, count}, index) => (
                                <li
                                    key={topic.id}
                                    className='boosted-bar'
                                    data-topic-id={topic.id}
                                >
                                    <span className='boosted-bar__name'>{topic.title}</span>
                                    <span className='boosted-bar__track'>
                                        <span
                                            className={`boosted-bar__fill${index === 0 ? ' boosted-bar__fill--top' : ''}`}
                                            style={{width: `${Math.round((count / most) * 100)}%`}}
                                        />
                                    </span>
                                    <span className='boosted-bar__count'>{count}</span>
                                </li>
                            ))}
                        </ul>
                        {byTopic.length > 0 && <small>{'Includes requests waiting on others.'}</small>}
                    </section>
                    <section className='boosted-dashboard__waiting'>
                        <h2>{'Waiting on others'}</h2>
                        {waiting.length === 0 && <p className='boosted-empty'>{'Nothing is waiting on somebody else.'}</p>}
                        <ul id='boosted-waiting'>
                            {waiting.slice(0, MAX_ITEMS).map((action) => (
                                <li
                                    key={action.id}
                                    className='boosted-item boosted-action boosted-waiting'
                                    data-action-id={action.id}
                                >
                                    <div className='boosted-waiting__task'>
                                        <span className='boosted-owner'>{`@${action.owner}`}</span>
                                        {`: ${action.task}`}
                                        {action.due && <span className='boosted-due'>{` · Due: ${action.due}`}</span>}
                                    </div>
                                    <SourceLinks
                                        sources={action.sources}
                                        label={where(action.conversation, action.direct)}
                                    />
                                </li>
                            ))}
                        </ul>
                    </section>
                </aside>
            </div>
            <section className='boosted-dashboard__changed'>
                <h2>{'What changed'}</h2>
                {state.topics.length === 0 && <p className='boosted-empty'>{'No topics yet.'}</p>}
                <ul
                    id='boosted-topics'
                    className='boosted-changes'
                >
                    {state.topics.slice(0, MAX_ITEMS).map((topic) => (
                        <li
                            key={topic.id}
                            className='boosted-item boosted-topic'
                            data-topic-id={topic.id}
                        >
                            <div className='boosted-item__title'>{topic.title}</div>
                            {topic.summary && <div className='boosted-item__text'>{topic.summary}</div>}
                            <SourceLinks
                                sources={topic.sources}
                                label={where(topic.conversation, topic.direct)}
                            />
                        </li>
                    ))}
                </ul>
            </section>
        </div>
    );
}

const PRESENCE: Array<{id: Presence; label: string}> = [
    {id: 'online', label: 'Online'},
    {id: 'away', label: 'Away'},
    {id: 'dnd', label: 'Do not disturb'},
    {id: 'offline', label: 'Offline'},
];

/** Availability and custom status, set on the server like the web app's account menu does. */
function StatusPanel() {
    const [status, setStatus] = useState<UserStatus | undefined>(undefined);
    const [text, setText] = useState('');
    const [message, setMessage] = useState<{kind: 'ok' | 'error'; text: string} | undefined>(undefined);
    const apply = useCallback(async (promise: ReturnType<typeof window.desktop.boosted.getStatus>, done?: string) => {
        try {
            const next = await unwrap(promise);
            setStatus(next);
            setText(next.custom?.text ?? '');
            setMessage(done ? {kind: 'ok', text: done} : undefined);
        } catch (error) {
            setMessage({kind: 'error', text: (error as Error).message});
        }
    }, []);
    useEffect(() => {
        apply(window.desktop.boosted.getStatus());
    }, [apply]);
    return (
        <div
            className='boosted-section boosted-form'
            id='boosted-status'
        >
            <h2>{'Status'}</h2>
            <div
                className='boosted-presence'
                role='radiogroup'
            >
                {PRESENCE.map((p) => (
                    <button
                        key={p.id}
                        id={`boosted-status-${p.id}`}
                        role='radio'
                        aria-checked={status?.status === p.id}
                        className={`boosted-button boosted-presence__item boosted-presence__item--${p.id}${status?.status === p.id ? ' boosted-presence__item--active' : ''}`}
                        onClick={() => apply(window.desktop.boosted.setStatus({status: p.id}), `You are now ${p.label.toLowerCase()}.`)}
                    >
                        <span className='boosted-presence__dot'/>
                        {p.label}
                    </button>
                ))}
            </div>
            <small>{'Do not disturb switches off all notifications.'}</small>
            <label>
                <span>{'Custom status'}</span>
                <input
                    id='boosted-status-custom'
                    maxLength={100}
                    placeholder='What is your status?'
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                />
            </label>
            <div className='boosted-form__actions'>
                <button
                    id='boosted-status-custom-set'
                    className='boosted-button boosted-button--primary'
                    disabled={!text.trim()}
                    onClick={() => apply(window.desktop.boosted.setStatus({custom: {text: text.trim()}}), 'Custom status set.')}
                >
                    {'Set custom status'}
                </button>
                <button
                    id='boosted-status-custom-clear'
                    className='boosted-button'
                    disabled={!status?.custom}
                    onClick={() => apply(window.desktop.boosted.setStatus({custom: null}), 'Custom status cleared.')}
                >
                    {'Clear'}
                </button>
                {message && (
                    <span
                        id='boosted-status-message'
                        className={`boosted-message boosted-message--${message.kind}`}
                    >
                        {message.text}
                    </span>
                )}
            </div>
            <h2>{'Session'}</h2>
            <div className='boosted-form__actions'>
                <button
                    id='boosted-logout'
                    className='boosted-button'
                    onClick={() => window.desktop.boosted.logout()}
                >
                    {'Log out'}
                </button>
            </div>
        </div>
    );
}

type PanelKind = 'profile' | 'settings';
const PANEL_TITLES: Record<PanelKind, string> = {profile: 'Profile', settings: 'Mattermost settings'};
type SettingsPanel = 'status' | 'profile' | 'mattermost' | 'boosted';
const SETTINGS_PANELS: Array<{id: SettingsPanel; label: string}> = [
    {id: 'status', label: 'Status'},
    {id: 'profile', label: 'Profile'},
    {id: 'mattermost', label: 'Mattermost settings'},
    {id: 'boosted', label: 'mm-boosted'},
];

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
                    {'Close'}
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
    const [panel, setPanel] = useState<SettingsPanel>('status');
    const closePanel = useCallback(() => setPanel('status'), []);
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
            onClick={() => setSection(id)}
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
                <div className='boosted-brand'>
                    <strong>{'Canonical'}</strong>
                    <span>{'mm-boosted'}</span>
                </div>
                <nav className='boosted-tabs'>
                    {tab('dashboard', 'Dashboard')}
                    {tab('settings', 'Settings')}
                    <button
                        id='boosted-open-dms'
                        className='boosted-tab'
                        onClick={() => window.desktop.boosted.openWindow('dms')}
                    >
                        {'Direct messages'}
                        <span aria-hidden='true'>{' ↗'}</span>
                    </button>
                    <button
                        id='boosted-open-channels'
                        className='boosted-tab'
                        onClick={() => window.desktop.boosted.openWindow('channels')}
                    >
                        {'Channels'}
                        <span aria-hidden='true'>{' ↗'}</span>
                    </button>
                </nav>
                <div className='boosted-header__who'>
                    <svg
                        viewBox='0 0 24 24'
                        width='22'
                        height='22'
                        fill='none'
                        stroke='currentColor'
                        strokeWidth='1.6'
                        strokeLinecap='round'
                        aria-hidden='true'
                    >
                        <circle
                            cx='12'
                            cy='8'
                            r='4'
                        />
                        <path d='M4 21c0-4.5 3.5-7 8-7s8 2.5 8 7'/>
                    </svg>
                    <span id='boosted-me'>{state.me ? `@${state.me.username}` : 'Loading…'}</span>
                    {state.serverName && <span>{` · ${state.serverName}`}</span>}
                </div>
            </header>
            <main className='boosted-content'>
                {section === 'dashboard' && <Dashboard state={state}/>}
                {section === 'settings' && (
                    <div className='boosted-settings-page'>
                        <nav
                            className='boosted-subtabs'
                            id='boosted-settings-panels'
                        >
                            {SETTINGS_PANELS.map((p) => (
                                <button
                                    key={p.id}
                                    id={`boosted-panel-${p.id}`}
                                    className={`boosted-tab${panel === p.id ? ' boosted-tab--active' : ''}`}
                                    onClick={() => setPanel(p.id)}
                                >
                                    {p.label}
                                </button>
                            ))}
                        </nav>
                        {panel === 'status' && <StatusPanel/>}
                        {panel === 'boosted' && <BoostedSettingsPanel settings={state.settings}/>}
                        {(panel === 'profile' || panel === 'mattermost') && (
                            <WebAppPanel
                                kind={panel === 'profile' ? 'profile' : 'settings'}
                                onClose={closePanel}
                            />
                        )}
                    </div>
                )}
            </main>
        </div>
    );
}
