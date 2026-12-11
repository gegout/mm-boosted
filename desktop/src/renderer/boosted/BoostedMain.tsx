// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';

import type {BoostedState, Presence, SourceRef, TokenUsage, ToneEntry, UserStatus} from 'common/boosted/types';

import {clock, timeAgo, unwrap, useBoostedState} from './api';
import BoostedSettingsPanel from './BoostedSettingsPanel';

import './boosted.scss';

type Section = 'dashboard' | 'settings';

const MAX_ITEMS = 10; // every rubric of the dashboard shows ten entries at most
const REVIEW_KEY = 'boosted-last-review';
const SENTIMENT_KEY = 'boosted-dashboard-sentiment';
const REVIEW_AFTER_MS = 10 * 1000; // a look shorter than this is not a review

const openPost = (postId: string) => window.desktop.boosted.openLink({postId});
const openConversation = (channelId: string) => window.desktop.boosted.openLink({channelId});
const where = (name: string, direct?: boolean) => (direct ? name : `#${name}`);
const lowerFirst = (text: string) => ((/^[A-Z][a-z]/).test(text) ? text[0].toLowerCase() + text.slice(1) : text);
const Out = () => <span aria-hidden='true'>{' ↗'}</span>;

/** The link to the message behind an entry. */
function SourceLink({source, children, className = ''}: {source: SourceRef | undefined; children: React.ReactNode; className?: string}) {
    if (!source) {
        return null;
    }
    return (
        <button
            className={`boosted-go boosted-source ${className}`}
            data-post-id={source.postId}
            onClick={() => openPost(source.postId)}
        >
            {children}
        </button>
    );
}

function ConversationLink({channelId, children, className}: {channelId: string | undefined; children: React.ReactNode; className?: string}) {
    if (!channelId) {
        return <span>{children}</span>;
    }
    return (
        <button
            className={`boosted-go boosted-conversation${className ? ` ${className}` : ''}`}
            data-channel-id={channelId}
            onClick={() => openConversation(channelId)}
        >
            {children}
            <Out/>
        </button>
    );
}

type IconKind = 'calendar' | 'code' | 'people' | 'support' | 'check' | 'message';
const ICON_WORDS: Array<[IconKind, RegExp]> = [
    ['check', /\b(test|tests|testing|qa|sign.?off|verify|checklist|results?)\b/i],
    ['support', /\b(support|customer|help|on.?call|incident|coverage|rota|roster)\b/i],
    ['code', /\b(code|migration|migrate|deploy|rollback|merge|pull request|pr|bug|build|api|patch)\b/i],
    ['calendar', /\b(release|schedule|date|deadline|window|meeting|friday|monday|tuesday|wednesday|thursday|plan|planning)\b/i],
];

/** A small drawing for an entry, chosen from its words: it helps the eye, it carries no fact. */
function iconFor(text: string, fallback: IconKind): IconKind {
    return ICON_WORDS.find(([, words]) => words.test(text))?.[0] ?? fallback;
}

function Icon({kind, size = 20}: {kind: IconKind; size?: number}) {
    const shapes: Record<IconKind, React.ReactNode> = {
        calendar: <path d='M6 6h20a2 2 0 0 1 2 2v17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM4 12h24M10 3v6M22 3v6'/>,
        code: <path d='M6 7h20v14H6zM2 25h28M14 11l-3 3 3 3M18 11l3 3-3 3'/>,
        people: <path d='M11 15.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM22 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 27c0-5 3.5-8 8-8s8 3 8 8M21 19.5c4 0 7 2.5 7 7.5'/>,
        support: <path d='M7 17v-3a9 9 0 0 1 18 0v3M7 15H5.5A1.5 1.5 0 0 0 4 16.5v4A1.5 1.5 0 0 0 5.5 22H7zM25 15h1.5a1.5 1.5 0 0 1 1.5 1.5v4a1.5 1.5 0 0 1-1.5 1.5H25zM25 22c0 3-3 5-7 5M18 27h-3'/>,
        check: <path d='M8 6h16a2 2 0 0 1 2 2v18a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM12 6V4h8v2M11 18l3.5 3.5L21 14'/>,
        message: <path d='M5 6h22v16H14l-6 5v-5H5z'/>,
    };
    return (
        <svg
            className='boosted-icon'
            viewBox='0 0 32 32'
            width={size}
            height={size}
            fill='none'
            stroke='currentColor'
            strokeWidth='1.6'
            strokeLinecap='round'
            strokeLinejoin='round'
            aria-hidden='true'
        >
            {shapes[kind]}
        </svg>
    );
}

function stored(key: string): string | null {
    try {
        return window.localStorage.getItem(key);
    } catch {
        return null;
    }
}

function store(key: string, value: string) {
    try {
        window.localStorage.setItem(key, value);
    } catch {
        // without storage the choice lasts as long as the page
    }
}

/**
 * When the dashboard was last reviewed: the last time it was left after having been on screen
 * for a moment. The value is fixed while the dashboard is shown, so that what changed since
 * stays in place while it is being read.
 */
function useLastReview(): number | null {
    const [review] = useState(() => Number(stored(REVIEW_KEY)) || null);
    useEffect(() => {
        let shownAt = document.visibilityState === 'visible' ? Date.now() : 0;
        const leave = () => {
            if (shownAt && Date.now() - shownAt >= REVIEW_AFTER_MS) {
                store(REVIEW_KEY, String(Date.now()));
            }
            shownAt = 0;
        };
        const changed = () => {
            if (document.visibilityState === 'visible') {
                shownAt = Date.now();
            } else {
                leave();
            }
        };
        document.addEventListener('visibilitychange', changed);
        window.addEventListener('pagehide', leave);
        return () => {
            document.removeEventListener('visibilitychange', changed);
            window.removeEventListener('pagehide', leave);
            leave();
        };
    }, []);
    return review;
}

function reviewTime(time: number): string {
    const date = new Date(time);
    const clockTime = date.toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit'});
    const today = new Date();
    const yesterday = new Date(today.getTime() - (24 * 60 * 60 * 1000));
    if (date.toDateString() === today.toDateString()) {
        return `Today, ${clockTime}`;
    }
    if (date.toDateString() === yesterday.toDateString()) {
        return `Yesterday, ${clockTime}`;
    }
    return `${date.toLocaleDateString(undefined, {day: 'numeric', month: 'short'})}, ${clockTime}`;
}

function toneScore(score: number | null): string {
    if (score === null) {
        return '–';
    }
    if (score === 0) {
        return '0.0';
    }
    return `${score > 0 ? '+' : '−'}${Math.abs(score).toFixed(1)}`;
}

function ToneList({id, title, entries, direct}: {id: string; title: string; entries: ToneEntry[]; direct: boolean}) {
    return (
        <div className='boosted-tone__list'>
            <h3>{title}</h3>
            {entries.length === 0 && <p className='boosted-empty'>{'No recent conversation.'}</p>}
            <ul id={id}>
                {entries.map((entry) => (
                    <li
                        key={entry.channelId}
                        className='boosted-tone__row'
                        data-channel-id={entry.channelId}
                        data-score={entry.score ?? ''}
                        title={entry.score === null ? 'Not read by a model yet' : [toneScore(entry.score), entry.label, entry.reason].filter(Boolean).join(' — ')}
                    >
                        <ConversationLink channelId={entry.channelId}>{where(entry.name, direct)}</ConversationLink>
                        <span
                            className={`boosted-tone__bar${entry.score === null ? ' boosted-tone__bar--unread' : ''}`}
                            aria-hidden='true'
                        >
                            {entry.score !== null && entry.score !== 0 && (
                                <span
                                    className='boosted-tone__fill'
                                    style={entry.score > 0 ? {left: '50%', width: `${Math.min(1, entry.score) * 50}%`} : {right: '50%', width: `${Math.min(1, -entry.score) * 50}%`}}
                                />
                            )}
                        </span>
                        <span className='boosted-tone__score'>{toneScore(entry.score)}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

function compact(n: number): string {
    if (n >= 1e6) {
        return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
    }
    if (n >= 1000) {
        return `${(n / 1000).toFixed(n >= 1e4 ? 0 : 1)}k`;
    }
    return String(Math.round(n));
}

/**
 * What the models cost today: tokens per hour, on average since midnight, with one bar for
 * each hour of the day so far. The day is the one of this machine's clock.
 */
function TokenGauge({usage}: {usage: TokenUsage}) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 60 * 1000);
        return () => clearInterval(timer);
    }, []);
    const date = new Date(now);
    const today = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const current = usage.day === today; // a count left from yesterday is not today's
    const hours = current ? usage.hours : [];
    const total = current ? usage.total : 0;
    const elapsed = Math.max(1, date.getHours() + (date.getMinutes() / 60)); // an hour at least: the first minutes of a day say little
    const perHour = total / elapsed;
    const most = Math.max(1, ...hours);
    const about = usage.estimated && current ? ' (partly estimated: the model did not report its use)' : '';
    const title = `Today: ${total.toLocaleString()} tokens in ${current ? usage.requests : 0} request${current && usage.requests === 1 ? '' : 's'} to the models. Average since midnight: ${Math.round(perHour).toLocaleString()} tokens per hour${about}. One bar per hour.`;
    return (
        <div
            className='boosted-gauge'
            id='boosted-token-gauge'
            role='img'
            aria-label={title}
            title={title}
            data-total={total}
            data-per-hour={Math.round(perHour)}
        >
            <span
                className='boosted-gauge__bars'
                aria-hidden='true'
            >
                {Array.from({length: 24}, (_, hour) => (
                    <span
                        key={hour}
                        className={`boosted-gauge__bar${hour === date.getHours() ? ' boosted-gauge__bar--now' : ''}${hour > date.getHours() ? ' boosted-gauge__bar--later' : ''}`}
                        style={{height: `${hours[hour] ? Math.max(12, Math.round((hours[hour] / most) * 100)) : 0}%`}}
                    />
                ))}
            </span>
            <span
                className='boosted-gauge__value'
                id='boosted-token-total'
            >
                <strong>{compact(total)}</strong>
                {' tokens today'}
            </span>
            <span className='boosted-gauge__value boosted-gauge__value--rate'>
                <strong>{compact(perHour)}</strong>
                {'/h'}
            </span>
        </div>
    );
}

function Dashboard({state}: {state: BoostedState}) {
    const {analysis} = state;
    const me = state.me?.username;
    const review = useLastReview();
    const [sentiment, setSentiment] = useState(() => stored(SENTIMENT_KEY) === '1');
    const toggleSentiment = () => {
        store(SENTIMENT_KEY, sentiment ? '0' : '1');
        setSentiment(!sentiment);
    };
    const openActions = state.actions.filter((a) => a.status === 'open');
    const waiting = openActions.filter((a) => a.owner && a.owner !== me);
    const mine = openActions.filter((a) => !a.owner || a.owner === me);

    // Conversations with unread mentions come first: they are what the server notified the
    // user of. One whose message a listed request already points at is shown once, as the request.
    const requested = new Set(mine.flatMap((a) => a.sources.map((s) => s.postId)));
    // They take half of the rubric at most while requests are there to fill the other half.
    const mentioned = state.mentioned.filter((m) => !m.postId || !requested.has(m.postId)).slice(0, Math.max(MAX_ITEMS / 2, MAX_ITEMS - mine.length));
    const mineShown = mine.slice(0, MAX_ITEMS - mentioned.length);
    const changed = state.topics.filter((t) => !review || t.at > review);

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
        status = `The last analysis failed (${analysis.lastError}). Showing the last results.`;
    } else if (analysis.waiting > 0 && analysis.nextAt) {
        status = `${analysis.waiting} conversation${analysis.waiting === 1 ? ' has' : 's have'} changed. Next update at ${new Date(analysis.nextAt).toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit'})}; Refresh updates now.`;
    }
    const updated = `Last updated: ${analysis.lastSuccessAt ? `${clock(analysis.lastSuccessAt)} (${timeAgo(analysis.lastSuccessAt)})` : 'never'}`;

    // Refresh reads the server again and asks the models only about what changed: often
    // nothing on the page moves. So the button says that it is at work, and the header when
    // the server was last read.
    const [refreshing, setRefreshing] = useState<number | null>(null);
    useEffect(() => {
        if (refreshing === null) {
            return undefined;
        }
        if ((state.syncedAt ?? 0) > refreshing && analysis.state !== 'running') {
            setRefreshing(null);
            return undefined;
        }
        const timer = setTimeout(() => setRefreshing(null), 60 * 1000);
        return () => clearTimeout(timer);
    }, [refreshing, state.syncedAt, analysis.state]);
    const refresh = () => {
        setRefreshing(Date.now());
        window.desktop.boosted.refresh();
    };
    const checked = state.syncedAt ? ` · Server read: ${clock(state.syncedAt)} (${timeAgo(state.syncedAt)})` : '';
    return (
        <div
            className='boosted-section boosted-dashboard'
            id='boosted-dashboard'
        >
            <div className='boosted-dashboard__head'>
                <div className='boosted-dashboard__title'>
                    <h1>{'Attention dashboard'}</h1>
                    <p className='boosted-dashboard__since'>
                        <span
                            id='boosted-last-review'
                            data-time={review ?? ''}
                        >
                            {review ? `Since your last review · ${reviewTime(review)}` : 'Your first review'}
                        </span>
                        <span
                            className='boosted-dashboard__updated'
                            id='boosted-last-update'
                        >
                            {updated}
                            <span id='boosted-last-check'>{checked}</span>
                        </span>
                    </p>
                </div>
                <div className='boosted-dashboard__controls'>
                    <TokenGauge usage={state.usage}/>
                    <button
                        id='boosted-sentiment-toggle'
                        className={`boosted-switch${sentiment ? ' boosted-switch--on' : ''}`}
                        role='switch'
                        aria-checked={sentiment}
                        onClick={toggleSentiment}
                    >
                        <span className='boosted-switch__track'>
                            <span className='boosted-switch__knob'/>
                        </span>
                        {'Sentiment'}
                    </button>
                    <button
                        id='boosted-refresh'
                        className='boosted-button boosted-button--large'
                        onClick={refresh}
                        disabled={refreshing !== null}
                        aria-busy={refreshing !== null}
                    >
                        <span aria-hidden='true'>{'↻ '}</span>
                        {refreshing === null ? 'Refresh' : 'Refreshing…'}
                    </button>
                </div>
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
                <div className='boosted-dashboard__main'>
                    <section className='boosted-dashboard__reply'>
                        <h2>
                            {'Needs my reply'}
                            <span className='boosted-count'>{mentioned.length + mineShown.length}</span>
                        </h2>
                        {mentioned.length + mineShown.length === 0 && <p className='boosted-empty'>{'Nothing is waiting for your reply.'}</p>}
                        <ul
                            id='boosted-mentions'
                            hidden={mentioned.length === 0}
                        >
                            {mentioned.map((entry, index) => (
                                <li
                                    key={entry.channelId}
                                    className={`boosted-item boosted-action boosted-request boosted-mention${index === 0 ? ' boosted-request--first' : ''}`}
                                    data-channel-id={entry.channelId}
                                >
                                    <Icon kind={entry.direct ? 'message' : 'people'}/>
                                    <div className='boosted-request__text'>
                                        <div
                                            className='boosted-item__title'
                                            title={entry.name}
                                        >
                                            {entry.name}
                                            <span
                                                className='boosted-mention__badge'
                                                title={entry.direct ? `${entry.mentions} unread` : `${entry.mentions} unread mention${entry.mentions === 1 ? '' : 's'}`}
                                            >
                                                {`@${entry.mentions}`}
                                            </span>
                                        </div>
                                        <div className='boosted-item__meta'>
                                            {entry.quote && (
                                                <span
                                                    className='boosted-request__quote'
                                                    title={entry.quote}
                                                >
                                                    {`“${entry.quote}”`}
                                                </span>
                                            )}
                                            {entry.author && <span>{`${entry.author} · `}</span>}
                                            <ConversationLink channelId={entry.channelId}>{entry.direct ? 'DM' : where(entry.name)}</ConversationLink>
                                            {entry.at > 0 && <span>{` · ${timeAgo(entry.at)}`}</span>}
                                        </div>
                                    </div>
                                    {entry.postId ? (
                                        <SourceLink
                                            source={{postId: entry.postId, channelId: entry.channelId}}
                                            className='boosted-go--open'
                                        >
                                            {entry.thread ? 'Open thread' : 'Open message'}
                                            <span aria-hidden='true'>{' →'}</span>
                                        </SourceLink>
                                    ) : (
                                        <ConversationLink
                                            channelId={entry.channelId}
                                            className='boosted-go--open'
                                        >
                                            {'Open conversation'}
                                            <span aria-hidden='true'>{' →'}</span>
                                        </ConversationLink>
                                    )}
                                </li>
                            ))}
                        </ul>
                        <ul id='boosted-actions'>
                            {mineShown.map((action, index) => (
                                <li
                                    key={action.id}
                                    className={`boosted-item boosted-action boosted-request${index === 0 && mentioned.length === 0 ? ' boosted-request--first' : ''}`}
                                    data-action-id={action.id}
                                >
                                    <Icon kind={action.due ? 'calendar' : iconFor(`${action.task} ${action.conversation}`, action.direct ? 'message' : 'people')}/>
                                    <div className='boosted-request__text'>
                                        <div
                                            className='boosted-item__title'
                                            title={action.task}
                                        >
                                            {action.task}
                                        </div>
                                        <div className='boosted-item__meta'>
                                            {action.quote && (
                                                <span
                                                    className='boosted-request__quote'
                                                    title={action.quote}
                                                >
                                                    {`“${action.quote}”`}
                                                </span>
                                            )}
                                            {action.author && <span>{`${action.author} · `}</span>}
                                            <ConversationLink channelId={action.channelId}>{action.direct ? 'DM' : where(action.conversation)}</ConversationLink>
                                            {action.at > 0 && <span>{` · ${timeAgo(action.at)}`}</span>}
                                            {action.due && <span className='boosted-due'>{` · Due: ${action.due}`}</span>}
                                        </div>
                                    </div>
                                    <SourceLink
                                        source={action.sources[0]}
                                        className='boosted-go--open'
                                    >
                                        {action.thread ? 'Open thread' : 'Open message'}
                                        <span aria-hidden='true'>{' →'}</span>
                                    </SourceLink>
                                </li>
                            ))}
                        </ul>
                    </section>
                    <section className='boosted-dashboard__changed'>
                        <h2>{'What changed'}</h2>
                        {changed.length === 0 && <p className='boosted-empty'>{state.topics.length ? 'Nothing has changed since your last review.' : 'No topics yet.'}</p>}
                        <ul
                            id='boosted-topics'
                            className='boosted-changes'
                        >
                            {changed.slice(0, MAX_ITEMS).map((topic) => (
                                <li
                                    key={topic.id}
                                    className='boosted-item boosted-topic'
                                    data-topic-id={topic.id}
                                >
                                    <Icon
                                        kind={iconFor(`${topic.title} ${topic.conversation}`, topic.direct ? 'message' : 'people')}
                                        size={18}
                                    />
                                    <span
                                        className='boosted-item__title'
                                        title={topic.title}
                                    >
                                        {topic.title}
                                    </span>
                                    <span
                                        className='boosted-item__text'
                                        title={topic.summary}
                                    >
                                        {topic.summary}
                                    </span>
                                    <SourceLink source={topic.sources[0]}>
                                        {where(topic.conversation, topic.direct)}
                                        <Out/>
                                    </SourceLink>
                                </li>
                            ))}
                        </ul>
                    </section>
                </div>
                {sentiment ? (
                    <aside
                        className='boosted-dashboard__side boosted-tone'
                        id='boosted-tone'
                    >
                        <h2>{'Conversation tone'}</h2>
                        <p className='boosted-tone__note'>{'10 most recent conversations per list'}</p>
                        <div className='boosted-tone__lists'>
                            <ToneList
                                id='boosted-tone-dms'
                                title='Direct messages'
                                entries={state.tone.dms}
                                direct={true}
                            />
                            <ToneList
                                id='boosted-tone-channels'
                                title='Channels'
                                entries={state.tone.channels}
                                direct={false}
                            />
                        </div>
                        <p
                            className='boosted-tone__legend'
                            id='boosted-tone-legend'
                        >
                            <span>
                                <strong>{'Conversation tone'}</strong>
                                {' (score)'}
                            </span>
                            <span>
                                <i className='boosted-tone__key boosted-tone__key--negative'/>
                                {'Negative (−1.0 … −0.01)'}
                            </span>
                            <span>
                                <i className='boosted-tone__key boosted-tone__key--neutral'/>
                                {'Neutral (0.0)'}
                            </span>
                            <span>
                                <i className='boosted-tone__key boosted-tone__key--positive'/>
                                {'Positive (+0.01 … +1.0)'}
                            </span>
                        </p>
                        {[...state.tone.dms, ...state.tone.channels].every((e) => e.score === null) && (
                            <p
                                className='boosted-empty'
                                id='boosted-tone-hint'
                            >
                                {'No conversation has been read for tone yet. In Settings → mm-boosted, turn model analysis on and assign a model to "Conversation tone".'}
                            </p>
                        )}
                    </aside>
                ) : (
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
                                        <span className='boosted-bar__name'>
                                            <span title={topic.title}>{topic.title}</span>
                                            <ConversationLink channelId={topic.channelId}>{where(topic.conversation, topic.direct)}</ConversationLink>
                                        </span>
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
                                            <span
                                                className='boosted-owner'
                                                title={`@${action.owner}`}
                                            >
                                                {action.ownerName || `@${action.owner}`}
                                            </span>
                                            {` to ${lowerFirst(action.task)}`}
                                            {action.due && <span className='boosted-due'>{` · Due: ${action.due}`}</span>}
                                        </div>
                                        <SourceLink source={action.sources[0]}>
                                            {where(action.conversation, action.direct)}
                                            <Out/>
                                        </SourceLink>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    </aside>
                )}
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

    // A list window's Dashboard and Settings links bring this window to that section
    useEffect(() => window.desktop.boosted.onShowSection((next) => setSection(next)), []);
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
