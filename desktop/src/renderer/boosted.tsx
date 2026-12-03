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
    const other: Kind = kind === 'dms' ? 'channels' : 'dms';
    return (
        <div className={`boosted boosted-list-window${config?.useNativeTitleBar ? ' boosted-list-window--native' : ''}`}>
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
                    <div className='boosted-list__nav'>
                        <button
                            id='boosted-open-main'
                            className='boosted-button'
                            onClick={() => window.desktop.boosted.openWindow('main')}
                        >
                            {'Main'}
                        </button>
                        <button
                            id={`boosted-open-${other}`}
                            className='boosted-button'
                            onClick={() => window.desktop.boosted.openWindow(other)}
                        >
                            {TITLES[other]}
                        </button>
                    </div>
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
                                <h2 className='boosted-list__section'>{kind === 'dms' ? 'Most recent' : 'Most relevant'}</h2>
                            </>
                        )}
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
            <div className='boosted-list-window__drag'/>
        </div>
    );
}

ReactDOM.render(
    <ListWindow/>,
    document.getElementById('app'),
);
