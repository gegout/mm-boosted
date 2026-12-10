// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Entry of the direct-message and channel windows: the list on the left of the Mattermost view.

import 'renderer/css/index.scss';
import './boosted/boosted.scss';

import React, {useEffect, useState} from 'react';
import ReactDOM from 'react-dom';

import type {BoostedState, ListEntry} from 'common/boosted/types';

import {timeAgo, useBoostedState} from './boosted/api';
import BoostedLogo from './boosted/BoostedLogo';
import {useConfig} from './hooks/useConfig';
import setupDarkMode from './modals/darkMode';

setupDarkMode();

type Kind = 'dms' | 'channels';
const kind: Kind = new URLSearchParams(window.location.search).get('view') === 'dms' ? 'dms' : 'channels';
const TITLES: Record<Kind, string> = {dms: 'Direct messages', channels: 'Channels'};

function Entry({entry, selected, onChanged}: {entry: ListEntry; selected: boolean; onChanged?: () => void}) {
    return (
        <li
            className={`boosted-entry${selected ? ' boosted-entry--selected' : ''}${entry.unread ? ' boosted-entry--unread' : ''}`}
            data-channel-id={entry.channelId}
            data-user-id={entry.userId ?? ''}
            data-favorite={entry.favorite ? 'true' : 'false'}
            data-unread={entry.unread}
            data-score={entry.score ?? ''}
            data-important={entry.important ? 'true' : 'false'}
        >
            {entry.channelId && (
                <button
                    className={`boosted-entry__star${entry.favorite ? ' boosted-entry__star--on' : ''}`}
                    title={entry.favorite ? 'Remove from favourites' : 'Add to favourites'}
                    aria-label={entry.favorite ? 'Remove from favourites' : 'Add to favourites'}
                    aria-pressed={Boolean(entry.favorite)}
                    onClick={() => window.desktop.boosted.toggleFavorite(kind, entry.channelId).then(() => onChanged?.())}
                >
                    {entry.favorite ? '★' : '☆'}
                </button>
            )}
            <button
                className='boosted-entry__open'
                onClick={() => window.desktop.boosted.openLink(entry.channelId ? {channelId: entry.channelId} : {userId: entry.userId})}
            >
                <span className='boosted-entry__name'>{entry.name}</span>
                <span className='boosted-entry__badges'>
                    {entry.important && <span className='boosted-badge boosted-badge--important'>{'Important'}</span>}
                    {entry.mentions > 0 && <span className='boosted-badge boosted-badge--mention'>{`@${entry.mentions}`}</span>}
                    {entry.unread > 0 && <span className='boosted-badge boosted-badge--unread'>{entry.unread}</span>}
                </span>
                {entry.lastPostAt > 0 && <span className='boosted-entry__time'>{timeAgo(entry.lastPostAt)}</span>}
            </button>
            {entry.draft && (
                <button
                    className='boosted-entry__draft'
                    title={entry.draft.rootId ? 'Open the thread this unsent reply was written in' : 'Open the conversation with this unsent message'}
                    data-root-id={entry.draft.rootId ?? ''}
                    onClick={() => window.desktop.boosted.openLink(entry.draft!.rootId ? {postId: entry.draft!.rootId} : {channelId: entry.channelId})}
                >
                    <span className='boosted-badge boosted-badge--draft'>{entry.draft.rootId ? 'Draft reply' : 'Draft'}</span>
                    <span className='boosted-entry__draft-text'>{entry.draft.text}</span>
                </button>
            )}
            {entry.reasons.length > 0 && (
                <div className='boosted-entry__why'>
                    <span className='boosted-entry__reason'>{entry.reasons.join(' · ')}</span>
                    {entry.driver && (
                        <button
                            className='boosted-link boosted-entry__driver'
                            data-post-id={entry.driver.postId ?? ''}
                            onClick={() => window.desktop.boosted.openLink(entry.driver!.postId ? {postId: entry.driver!.postId} : {channelId: entry.driver!.channelId})}
                        >
                            {'Open the discussion'}
                        </button>
                    )}
                </div>
            )}
        </li>
    );
}

function note(state: BoostedState): string {
    if (kind === 'dms') {
        return `The ${state.settings.dmCount} most recent conversations, newest first.`;
    }
    if (state.analysis.enabled && state.analysis.state !== 'error' && state.channels.some((c) => c.fromModel)) {
        return `The ${state.settings.channelCount} channels most relevant to you, ranked with the model.`;
    }
    if (state.analysis.enabled && state.analysis.state === 'error') {
        return `Model unavailable: the ${state.settings.channelCount} channels are ranked by mentions, unread activity and recency.`;
    }
    return `The ${state.settings.channelCount} channels ranked by mentions, unread activity and recency.`;
}

function ListWindow() {
    const state = useBoostedState();
    const {config} = useConfig();
    useEffect(() => {
        document.title = TITLES[kind];
        document.addEventListener('dragover', (event) => event.preventDefault());
        document.addEventListener('drop', (event) => event.preventDefault());
    }, []);
    const entries = state ? state[kind] : [];
    const favorites = state ? state.favorites[kind] : [];
    const drafts = state ? state.drafts[kind] : [];
    const [startNote, setStartNote] = useState('');
    const start = async (what: 'message' | 'channel' | 'browse') => {
        const r = await window.desktop.boosted.newConversation(kind, what);
        setStartNote(r.ok ? '' : r.error ?? 'This could not be opened.');
    };
    const [query, setQuery] = useState('');
    const [results, setResults] = useState<ListEntry[] | null>(null);
    const [tick, setTick] = useState(0);
    const runSearch = () => setTick((n) => n + 1);

    // Search as the user types, a moment after the last key.
    useEffect(() => {
        if (!query.trim()) {
            setResults(null);
            return undefined;
        }
        let alive = true;
        const timer = setTimeout(async () => {
            const r = await window.desktop.boosted.search(kind, query);
            if (alive) {
                setResults(r.ok ? r.value ?? [] : []);
            }
        }, 200);
        return () => {
            alive = false;
            clearTimeout(timer);
        };
    }, [query, tick]);
    const [terms, setTerms] = useState('');
    const [scope, setScope] = useState<'all' | 'conversation'>('all');
    const [searchNote, setSearchNote] = useState('');
    const searchMessages = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!terms.trim()) {
            return;
        }
        let r = await window.desktop.boosted.searchMessages(kind, terms, scope);
        if (r.ok && !r.value) {
            // The conversation view was busy (loading, or changing place): once more, a moment later
            await new Promise((resolve) => setTimeout(resolve, 1500));
            r = await window.desktop.boosted.searchMessages(kind, terms, scope);
        }
        if (r.ok) {
            setSearchNote(r.value ? '' : 'The conversation view is not ready.');
        } else {
            setSearchNote(r.error ?? 'The search failed.');
        }
    };
    const listTab = (which: Kind) => (
        <button
            id={`boosted-open-${which}`}
            className={`boosted-tab${which === kind ? ' boosted-tab--active' : ''}`}
            aria-current={which === kind ? 'page' : undefined}
            onClick={() => window.desktop.boosted.openWindow(which)}
        >
            {TITLES[which]}
            {which !== kind && <span aria-hidden='true'>{' ↗'}</span>}
        </button>
    );
    return (
        <div className={`boosted boosted-list-window${config?.useNativeTitleBar ? ' boosted-list-window--native' : ''}`}>
            <div className='boosted-list-window__bar'/>
            <header
                className='boosted-header boosted-list-window__header'
                id='boosted-list-header'
            >
                <div className='boosted-brand'>
                    <strong>{'Canonical'}</strong>
                    <span>{'mm-boosted'}</span>
                </div>
                <form
                    className='boosted-msgsearch'
                    role='search'
                    onSubmit={searchMessages}
                >
                    <input
                        id='boosted-message-search'
                        type='search'
                        placeholder={scope === 'all' ? 'Search all conversations' : 'Search this conversation'}
                        aria-label='Search messages'
                        title={searchNote || undefined}
                        value={terms}
                        onChange={(e) => setTerms(e.target.value)}
                    />
                    <select
                        id='boosted-message-search-scope'
                        aria-label='Where to search'
                        value={scope}
                        onChange={(e) => setScope(e.target.value === 'conversation' ? 'conversation' : 'all')}
                    >
                        <option value='all'>{'All conversations'}</option>
                        <option value='conversation'>{'This conversation'}</option>
                    </select>
                </form>
                <nav className='boosted-tabs'>
                    <button
                        id='boosted-open-main'
                        className='boosted-tab'
                        onClick={() => window.desktop.boosted.openSection('dashboard')}
                    >
                        {'Dashboard'}
                    </button>
                    <button
                        id='boosted-open-settings'
                        className='boosted-tab'
                        onClick={() => window.desktop.boosted.openSection('settings')}
                    >
                        {'Settings'}
                    </button>
                    {listTab('dms')}
                    {listTab('channels')}
                </nav>
                <div className='boosted-header__who'>
                    <span id='boosted-me'>{state?.me ? `@${state.me.username}` : 'Loading…'}</span>
                    {state?.serverName && <span>{` · ${state.serverName}`}</span>}
                </div>
            </header>
            <aside
                className='boosted-list'
                id='boosted-list'
                data-kind={kind}
            >
                <header className='boosted-list__header'>
                    <h1>
                        <BoostedLogo size={22}/>
                        {TITLES[kind]}
                    </h1>
                    <div
                        className='boosted-list__new'
                        id='boosted-new'
                    >
                        {kind === 'dms' ? (
                            <button
                                id='boosted-new-message'
                                className='boosted-button'
                                title='Write to one or several people'
                                onClick={() => start('message')}
                            >
                                <span aria-hidden='true'>{'+ '}</span>
                                {'New message'}
                            </button>
                        ) : (
                            <>
                                <button
                                    id='boosted-new-channel'
                                    className='boosted-button'
                                    title='Create a channel'
                                    onClick={() => start('channel')}
                                >
                                    <span aria-hidden='true'>{'+ '}</span>
                                    {'New channel'}
                                </button>
                                <button
                                    id='boosted-browse-channels'
                                    className='boosted-button'
                                    title='Find a channel and join it'
                                    onClick={() => start('browse')}
                                >
                                    {'Browse'}
                                </button>
                            </>
                        )}
                    </div>
                    {startNote && (
                        <p
                            className='boosted-message boosted-message--error boosted-list__new-note'
                            role='alert'
                        >
                            {startNote}
                        </p>
                    )}
                </header>
                {state && (
                    <p
                        className='boosted-list__note'
                        id='boosted-list-note'
                    >
                        {note(state)}
                    </p>
                )}
                <div className='boosted-search'>
                    <input
                        id='boosted-search'
                        type='search'
                        placeholder={kind === 'dms' ? 'Search people and conversations' : 'Search your channels'}
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                    />
                </div>
                {results ? (
                    <ul
                        className='boosted-entries'
                        id='boosted-search-results'
                    >
                        {results.map((entry) => (
                            <Entry
                                key={entry.channelId || entry.userId}
                                entry={entry}
                                selected={Boolean(entry.channelId) && state?.selected[kind] === entry.channelId}
                                onChanged={runSearch}
                            />
                        ))}
                        {results.length === 0 && <p className='boosted-empty'>{'Nothing found.'}</p>}
                    </ul>
                ) : (
                    <div className='boosted-entries'>
                        {drafts.length > 0 && (
                            <>
                                <h2 className='boosted-list__section'>{'Drafts'}</h2>
                                <ul id='boosted-drafts'>
                                    {drafts.map((entry) => (
                                        <Entry
                                            key={entry.channelId}
                                            entry={{...entry, reasons: [], driver: undefined}}
                                            selected={state?.selected[kind] === entry.channelId}
                                        />
                                    ))}
                                </ul>
                            </>
                        )}
                        {favorites.length > 0 && (
                            <>
                                <h2 className='boosted-list__section'>{'Favourites'}</h2>
                                <ul id='boosted-favorites'>
                                    {favorites.map((entry) => (
                                        <Entry
                                            key={entry.channelId}
                                            entry={entry}
                                            selected={state?.selected[kind] === entry.channelId}
                                        />
                                    ))}
                                </ul>
                            </>
                        )}
                        {(favorites.length > 0 || drafts.length > 0) && <h2 className='boosted-list__section'>{kind === 'dms' ? 'Most recent' : 'Most relevant'}</h2>}
                        <ul id='boosted-entries'>
                            {entries.map((entry) => (
                                <Entry
                                    key={entry.channelId}
                                    entry={entry}
                                    selected={state?.selected[kind] === entry.channelId}
                                />
                            ))}
                        </ul>
                        {state && entries.length === 0 && <p className='boosted-empty'>{state.syncedAt ? 'Nothing to show yet.' : 'Loading…'}</p>}
                    </div>
                )}
            </aside>
        </div>
    );
}

ReactDOM.render(
    <ListWindow/>,
    document.getElementById('app'),
);
