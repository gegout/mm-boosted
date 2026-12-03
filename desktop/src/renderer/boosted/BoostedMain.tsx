// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';

import type {ActionItem, BoostedState, Presence, SourceRef, Topic, UserStatus} from 'common/boosted/types';

import {clock, timeAgo, unwrap, useBoostedState} from './api';
import BoostedLogo from './BoostedLogo';
import BoostedSettingsPanel from './BoostedSettingsPanel';

import './boosted.scss';

type Section = 'dashboard' | 'settings';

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

// Red for unhappy, grey around neutral, green for happy.
function moodColor(score: number): string {
    if (score <= -20) {
        return score <= -60 ? '#c0392b' : '#e67e22';
    }
    return score >= 20 ? '#2e9d6a' : '#8a8f99';
}

function Dashboard({state}: {state: BoostedState}) {
    const {analysis} = state;
    const open = state.actions.filter((a) => a.status === 'open');
    const done = state.actions.filter((a) => a.status === 'done');
    let status: React.ReactNode;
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
                className={`boosted-status boosted-status--${analysis.blocked ? 'error' : analysis.state}`}
                id='boosted-analysis-status'
                data-state={analysis.state}
                data-blocked={analysis.blocked ?? ''}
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
                <section>
                    <h2>{`Direct message sentiment (${state.sentiments.length})`}</h2>
                    {state.sentiments.length === 0 && <p className='boosted-empty'>{'No direct conversation has been read for sentiment yet. It needs a model assigned to sentiment that may receive direct messages.'}</p>}
                    <ul id='boosted-sentiments'>
                        {state.sentiments.map((entry) => (
                            <li
                                key={entry.channelId}
                                className='boosted-item boosted-sentiment'
                                data-channel-id={entry.channelId}
                                data-score={entry.score}
                            >
                                <div className='boosted-item__title'>
                                    <span
                                        className='boosted-mood'
                                        style={{background: moodColor(entry.score)}}
                                        title={`Score ${entry.score} (from -100 very unhappy to 100 very happy)`}
                                    >
                                        {entry.score > 0 ? `+${entry.score}` : entry.score}
                                    </span>
                                    {entry.name}
                                    {entry.label && <span className='boosted-mood__label'>{entry.label}</span>}
                                </div>
                                {entry.reason && <div className='boosted-item__text'>{entry.reason}</div>}
                                <div className='boosted-item__meta'>
                                    <SourceLinks sources={entry.sources}/>
                                </div>
                            </li>
                        ))}
                    </ul>
                </section>
            </div>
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
                <BoostedLogo size={28}/>
                <div className='boosted-header__who'>
                    <strong id='boosted-me'>{state.me ? `@${state.me.username}` : 'Loading…'}</strong>
                    {state.serverName && <span>{` on ${state.serverName}`}</span>}
                </div>
                <nav className='boosted-tabs'>
                    {tab('dashboard', 'Dashboard')}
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
