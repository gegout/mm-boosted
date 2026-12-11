// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import fs from 'fs';
import path from 'path';

import {app, session} from 'electron';
import {EventEmitter} from 'events';
import Joi from 'joi';

import {
    buildDashboard,
    buildBatchRequest,
    plainText,
    analysedPosts,
    conversationDigest,
    coveredPosts,
    onlyAged,
    displayName,
    isUrgentEvent,
    isDirect,
    listDirectMessages,
    listMentioned,
    listSentiments,
    listTone,
    parseBatchReply,
    MAX_BATCH_MESSAGES,
    MAX_MESSAGES_PER_REQUEST,
    type BatchItem,
    promptVersion,
    rankChannels,
    tasksByEndpoint,
    visiblePosts,
    type ConversationInput,
    type CoveredPost,
} from 'common/boosted/analysis';
import type {
    AnalysisTask,
    BoostedState,
    BoostedWindowKind,
    ListEntry,
    ConversationAnalysis,
    DraftMark,
    MMChannel,
    MMDraft,
    MMMember,
    MMPost,
    MMUser,
    ModelEndpoint,
    Presence,
    ProfileInfo,
    ProfilePatch,
    SourceRef,
    TokenUsage,
    UserStatus,
} from 'common/boosted/types';
import {COOKIE_NAME_AUTH_TOKEN} from 'common/constants';
import {Logger} from 'common/log';

import {isMattermostId, MMClient, MMError} from './mmClient';
import {complete, MODEL_TIMEOUT_MS, type ModelUsage, testEndpoint} from './modelClient';
import settingsStore from './settingsStore';

const log = new Logger('BoostedService');

const POLL_INTERVAL_MS = Number(process.env.MM_BOOSTED_POLL_MS) || 30 * 1000;

// While the live connection is up, changes arrive as events and polling is only a safety net.
const CONNECTED_POLL_INTERVAL_MS = Number(process.env.MM_BOOSTED_POLL_MS) || 5 * 60 * 1000;
const EDIT_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

// On a busy server events never stop. The first one after a quiet moment is followed at once;
// after that the server is asked at most this often, however many events arrive.
const EVENT_SYNC_GAP_MS = Number(process.env.MM_BOOSTED_EVENT_SYNC_GAP_MS) || 2000;
const DRAFTS_INTERVAL_MS = 5 * 60 * 1000;

// How long the models are left alone between two updates. MM_BOOSTED_UPDATES_PER_HOUR, for
// tests, replaces the setting (0: no limit).
const updateGapMs = (perHour: number) => {
    const forced = process.env.MM_BOOSTED_UPDATES_PER_HOUR;
    const value = forced === undefined || forced === '' ? perHour : Number(forced);
    return value > 0 ? Math.round(3600000 / value) : 0;
};
const MAX_ACTIVE_CONVERSATIONS = 150;
const MAX_ANALYSED_CONVERSATIONS = 60;
const MODEL_CONCURRENCY = 2;
const FAILURE_RETRY_MS = 5 * 60 * 1000;
const ENDPOINT_PAUSE_MS = 60 * 1000;
const ENDPOINT_PAUSE_MAX_MS = 5 * 60 * 1000;
const CACHE_FILE = 'boosted-cache.json';
const HOUR = 60 * 60 * 1000;

// Server events that change what a Mattermost page shows or make it raise a notification. A
// sleeping view is woken for these (and for every plugin event, which includes calls); the
// rest (presence changes, server jobs, ...) is housekeeping a page catches up on when it wakes.
const WAKING_EVENTS = new Set([
    'posted', 'post_edited', 'post_deleted', 'post_unread', 'ephemeral_message', 'typing', 'reaction_added', 'reaction_removed',
    'channel_viewed', 'multiple_channels_viewed', 'channel_created', 'channel_deleted', 'channel_updated', 'channel_converted',
    'channel_restored', 'channel_member_updated', 'direct_added', 'group_added', 'user_added', 'user_removed', 'user_updated',
    'thread_updated', 'thread_read_changed', 'thread_follow_changed', 'preferences_changed', 'preferences_deleted',
    'sidebar_category_created', 'sidebar_category_updated', 'sidebar_category_deleted', 'sidebar_category_order_updated',
    'leave_team', 'added_to_team', 'update_team', 'delete_team', 'role_updated', 'memberrole_updated', 'emoji_added',
    'open_dialog', 'post_acknowledgement_added', 'post_acknowledgement_removed', 'draft_created', 'draft_updated', 'draft_deleted',
    'scheduled_post_created', 'scheduled_post_updated', 'scheduled_post_deleted', 'new_user', 'user_role_updated',
]);

type TaskResult = {digest: string; by: string; at: number};
type CachedAnalysis = {
    value: ConversationAnalysis;
    tasks: Partial<Record<AnalysisTask, TaskResult>>;

    // The messages behind each digest a task was run on, to tell a conversation whose
    // messages only grew too old from one that changed (see onlyAged).
    covered?: Record<string, CoveredPost[]>;
};

type Job = {key: string; channelId: string; endpoint: ModelEndpoint; tasks: AnalysisTask[]; digest: string; covered: CoveredPost[]};
type Batch = {endpoint: ModelEndpoint; tasks: AnalysisTask[]; jobs: Job[]};

const statusSchema = Joi.object({
    status: Joi.string().valid('online', 'away', 'dnd', 'offline'),
    custom: Joi.object({emoji: Joi.string().pattern(/^[a-z0-9_+-]{0,64}$/).allow(''), text: Joi.string().max(100).allow('').required()}).allow(null),
});

const profileSchema = Joi.object({
    first_name: Joi.string().max(64).allow(''),
    last_name: Joi.string().max(64).allow(''),
    nickname: Joi.string().max(64).allow(''),
    position: Joi.string().max(128).allow(''),
    username: Joi.string().pattern(/^[a-z0-9._-]{3,64}$/),
});

/**
 * The one background service behind the three windows. It keeps a copy of the user's
 * conversations in step with the server, ranks them, and asks the configured models about the
 * conversations that changed. Windows only read its state, so opening a second or third window
 * never causes another request.
 */
// The dashboard shows five entries a section. It is given more than that to choose from, so that
// requests waiting on others and the counts by topic are not cut short by the user's own requests.
const DASHBOARD_POOL = {topics: 50, actions: 100};

export class BoostedService extends EventEmitter {
    private client: MMClient;
    private running = false;
    private syncing = false;
    private syncAgain = false;
    private pollTimer?: NodeJS.Timeout;
    private syncTimer?: NodeJS.Timeout;
    private emitTimer?: NodeJS.Timeout;
    private saveTimer?: NodeJS.Timeout;
    private socket?: WebSocket;
    private socketSeq = 1; // 1 is the authentication challenge
    private socketAlive = false;
    private lastEditSweep = 0;
    private lastSyncStart = 0;
    private lastEmitted = '';

    private serverName: string | null = null;
    private me: MMUser | null = null;
    private teams = new Map<string, string>(); // id -> name
    private channels = new Map<string, MMChannel>();
    private members = new Map<string, MMMember>();
    private users = new Map<string, MMUser>();
    private checkedNames = new Set<string>(); // usernames already looked up
    private posts = new Map<string, Map<string, MMPost>>(); // channel -> post id -> post
    private postChannel = new Map<string, string>();
    private syncedTo = new Map<string, number>(); // channel -> server time covered
    private seenLastPostAt = new Map<string, number>();
    private dirty = new Set<string>();
    private syncedAt: number | null = null;

    private analyses = new Map<string, CachedAnalysis>();
    private queue: Batch[] = [];
    private inFlight = new Set<string>();
    private failed = new Map<string, number>(); // job key -> time of failure
    private pausedUntil = new Map<string, number>(); // endpoint id -> do not call before
    private pauseLength = new Map<string, number>(); // endpoint id -> length of its last pause
    private resumeTimer?: NodeJS.Timeout;
    private lastSuccessAt: number | null = null;
    private errors = new Map<string, string>(); // endpoint id -> its last failure, until it answers again
    private get lastError(): string | null {
        return [...this.errors.values()].pop() ?? null;
    }
    private selected: {dms: string | null; channels: string | null} = {dms: null, channels: null};

    // Counters for tests and diagnostics: how many requests left for a model.
    modelRequests = 0;

    constructor(getServer: () => {url: URL; name: string} | undefined) {
        super();
        this.client = new MMClient(() => getServer()?.url);
        this.getServer = getServer;
    }

    private getServer: () => {url: URL; name: string} | undefined;

    // ---- lifecycle ----------------------------------------------------------

    start = () => {
        if (this.running) {
            return;
        }
        log.info('start');
        this.running = true;
        this.serverName = this.getServer()?.name ?? null;
        this.loadCache();
        session.defaultSession.cookies.on('changed', this.onCookieChanged);
        this.pollTimer = setInterval(() => {
            if (!this.socketAlive || Date.now() - this.lastSyncStart >= CONNECTED_POLL_INTERVAL_MS - 1000) {
                this.scheduleSync(0);
            }
        }, POLL_INTERVAL_MS);
        this.scheduleSync(0);
    };

    stop = () => {
        if (!this.running) {
            return;
        }
        log.info('stop');
        this.running = false;
        clearInterval(this.pollTimer);
        clearTimeout(this.syncTimer);
        this.syncTimer = undefined;
        clearTimeout(this.resumeTimer);
        this.drafts.clear();
        this.draftsAt = 0;
        this.draftsDirty = false;
        this.draftsUnsupported = false;
        session.defaultSession.cookies.off('changed', this.onCookieChanged);
        this.closeSocket();
        this.me = null;
        this.teams.clear();
        this.channels.clear();
        this.members.clear();
        this.users.clear();
        this.checkedNames.clear();
        this.posts.clear();
        this.postChannel.clear();
        this.syncedTo.clear();
        this.seenLastPostAt.clear();
        this.dirty.clear();
        this.queue = [];
        clearTimeout(this.analysisTimer);
        this.nextAnalysisAt = 0;
        this.analysisNow = true;
        this.waitingJobs = 0;
        this.analyses.clear();
        this.failed.clear();
        this.pausedUntil.clear();
        this.pauseLength.clear();
        this.errors.clear();
        this.syncedAt = null;
        this.selected = {dms: null, channels: null};
        this.emitState();
    };

    get isRunning() {
        return this.running;
    }

    private syncDueAt = 0;

    // The earliest request wins: a later one never pushes back a sync that is already coming.
    scheduleSync = (delay = 400) => {
        if (!this.running) {
            return;
        }
        const due = Date.now() + delay;
        if (this.syncTimer && this.syncDueAt <= due) {
            return;
        }
        clearTimeout(this.syncTimer);
        this.syncDueAt = due;
        this.syncTimer = setTimeout(() => {
            this.syncTimer = undefined;
            this.sync();
        }, delay);
    };

    private scheduleSyncForEvent = () => this.scheduleSync(Math.max(400, EVENT_SYNC_GAP_MS - (Date.now() - this.lastSyncStart)));

    // The user asked for fresh results: a model that was paused after a failure is asked now.
    refresh = () => {
        this.analysisNow = true;
        this.pausedUntil.clear();
        this.failed.clear();
        this.scheduleSync(0);
    };

    settingsChanged = () => {
        this.analysisNow = true;

        // The analysis window may have grown: fetch again from its start.
        this.syncedTo.clear();
        this.seenLastPostAt.clear();
        this.failed.clear();
        this.pausedUntil.clear();
        this.pauseLength.clear();
        this.errors.clear();
        this.emitState();
        this.scheduleSync(0);
    };

    getSelected = () => this.selected;

    setSelected = (kind: 'dms' | 'channels', channelId: string | null) => {
        this.selected[kind] = channelId;
        this.emitState();
    };

    /** The conversation a Mattermost route shows, when it is one this service knows. */
    channelIdForPath = (pathname: string): string | null => {
        for (const channel of this.channels.values()) {
            if (this.conversationPath(channel) === pathname) {
                return channel.id;
            }
        }
        return null;
    };

    // ---- synchronisation with the Mattermost server -------------------------

    private windowStart = () => Date.now() - (settingsStore.get().analysisWindowHours * HOUR);

    private sync = async () => {
        if (!this.running) {
            return;
        }
        if (this.syncing) {
            this.syncAgain = true;
            return;
        }
        this.syncing = true;
        this.lastSyncStart = Date.now();
        try {
            if (!await this.client.hasSession()) {
                if (this.me) {
                    this.sessionEnded();
                }
                return;
            }
            if (!this.me) {
                this.me = await this.client.api<MMUser>('/users/me');
                this.users.set(this.me.id, this.me);
                const teams = await this.client.api<Array<{id: string; name: string}>>('/users/me/teams');
                teams.forEach((t) => this.teams.set(t.id, t.name));
                this.dropForeignCache();
                this.openSocket();
            }
            const requestStart = Date.now();
            const [channels, members] = await Promise.all([
                this.client.api<MMChannel[]>('/users/me/channels'),
                this.fetchMembers(),
            ]);
            this.channels = new Map(channels.filter((c) => !c.delete_at).map((c) => [c.id, c]));
            this.members = new Map(members.map((m) => [m.channel_id, m]));

            const since = this.windowStart();
            const sweep = !this.socketAlive && requestStart - this.lastEditSweep > EDIT_SWEEP_INTERVAL_MS;
            if (sweep) {
                this.lastEditSweep = requestStart;
            }
            const active = [...this.channels.values()].
                filter((c) => c.last_post_at >= since).
                sort((a, b) => b.last_post_at - a.last_post_at).
                slice(0, MAX_ACTIVE_CONVERSATIONS);
            const toFetch = active.filter((c) => sweep || this.dirty.has(c.id) || this.seenLastPostAt.get(c.id) !== c.last_post_at);
            this.dirty.clear();
            await this.inBatches(toFetch, 4, async (channel) => {
                await this.fetchPosts(channel, since, requestStart);
                this.seenLastPostAt.set(channel.id, channel.last_post_at);
            });
            this.prune(since);
            await this.fetchThreadRoots();
            await this.fetchDrafts(requestStart);
            await this.fetchUsers();
            this.syncedAt = Date.now();
            this.planAnalysis();
        } catch (error) {
            if (error instanceof MMError && error.status === 401) {
                this.sessionEnded();
            } else {
                log.warn('sync failed', {message: (error as Error).message});
            }
        } finally {
            this.syncing = false;
            this.emitState();
            if (this.syncAgain) {
                this.syncAgain = false;
                this.scheduleSync(200);
            }
        }
    };

    // The web app drops its session cookie as soon as the server refuses it: check at once
    // instead of waiting for the next poll.
    private onCookieChanged = (_event: Electron.Event, cookie: Electron.Cookie, _cause: string, removed: boolean) => {
        if (removed && cookie.name === COOKIE_NAME_AUTH_TOKEN) {
            this.scheduleSync(500);
        }
    };

    // The server no longer accepts the session (expired, revoked, signed out elsewhere): nothing
    // private may stay on screen. The windows are told, and they bring back the login page.
    private sessionEnded = () => {
        if (!this.running) {
            return;
        }
        log.info('session is no longer valid');
        this.emit('session-ended');
    };

    private inBatches = async <T>(items: T[], size: number, fn: (item: T) => Promise<void>) => {
        const pending = [...items];
        const worker = async () => {
            for (let item = pending.shift(); item; item = pending.shift()) {
                try {
                    await fn(item); // eslint-disable-line no-await-in-loop
                } catch (error) {
                    log.debug('batch item failed', {message: (error as Error).message});
                }
            }
        };
        await Promise.all(Array.from({length: Math.min(size, items.length)}, worker));
    };

    private fetchMembers = async (): Promise<MMMember[]> => {
        const all: MMMember[] = [];
        for (let page = 0; page < 50; page++) {
            // eslint-disable-next-line no-await-in-loop
            const batch = await this.client.api<MMMember[]>(`/users/me/channel_members?page=${page}&per_page=200`);
            all.push(...batch);
            if (batch.length < 200) {
                break;
            }
        }
        return all;
    };

    private fetchPosts = async (channel: MMChannel, windowStart: number, requestStart: number) => {
        const since = Math.max(windowStart, this.syncedTo.get(channel.id) ?? 0);
        const result = await this.client.api<{posts: Record<string, MMPost>}>(`/channels/${channel.id}/posts?since=${Math.floor(since)}`);
        let store = this.posts.get(channel.id);
        if (!store) {
            store = new Map();
            this.posts.set(channel.id, store);
        }
        for (const post of Object.values(result.posts ?? {})) {
            if (post.delete_at) {
                store.delete(post.id);
                this.postChannel.delete(post.id);
            } else {
                store.set(post.id, post);
                this.postChannel.set(post.id, channel.id);
            }
        }

        // Overlap a little: the server clock and ours need not agree to the millisecond.
        this.syncedTo.set(channel.id, requestStart - 5000);
    };

    // A reply inside the window whose thread started before it: fetch the first message so
    // the model sees what the reply is about.
    private fetchThreadRoots = async () => {
        const missing = new Set<string>();
        for (const store of this.posts.values()) {
            for (const post of store.values()) {
                if (post.root_id && !this.postChannel.has(post.root_id)) {
                    missing.add(post.root_id);
                }
            }
        }
        await this.inBatches([...missing].slice(0, 40), 4, async (id) => {
            const root = await this.client.api<MMPost>(`/posts/${id}`);
            if (root?.id && !root.delete_at && this.channels.has(root.channel_id)) {
                let store = this.posts.get(root.channel_id);
                if (!store) {
                    store = new Map();
                    this.posts.set(root.channel_id, store);
                }
                store.set(root.id, root);
                this.postChannel.set(root.id, root.channel_id);
            }
        });
    };

    // ---- drafts ---------------------------------------------------------------

    private drafts = new Map<string, DraftMark[]>(); // channel -> its unsent messages, latest first
    private draftsAt = 0;
    private draftsDirty = false;
    private draftsUnsupported = false;

    // The messages the user started and did not send, as the server keeps them for the web app
    // (one per conversation and per thread). Asked for at the start, when the server says one
    // changed, and every few minutes. A server that does not keep drafts is asked once.
    private fetchDrafts = async (now: number) => {
        if (this.draftsUnsupported || (!this.draftsDirty && this.draftsAt && now - this.draftsAt < DRAFTS_INTERVAL_MS)) {
            return;
        }
        this.draftsDirty = false;
        const next = new Map<string, DraftMark[]>();
        try {
            for (const teamId of this.teams.keys()) {
                // eslint-disable-next-line no-await-in-loop
                const drafts = await this.client.api<MMDraft[]>(`/users/me/teams/${teamId}/drafts`);
                for (const draft of Array.isArray(drafts) ? drafts : []) {
                    const text = plainText(draft?.message, 80);
                    if (!draft || draft.delete_at || !isMattermostId(draft.channel_id) || !text) {
                        continue;
                    }
                    const marks = next.get(draft.channel_id) ?? [];
                    const rootId = isMattermostId(draft.root_id) ? draft.root_id : undefined;
                    if (!marks.some((m) => m.rootId === rootId)) { // direct conversations come with every team
                        marks.push({text, at: Number(draft.update_at) || 0, rootId});
                    }
                    next.set(draft.channel_id, marks);
                }
            }
        } catch (error) {
            if (error instanceof MMError && [403, 404, 501].includes(error.status)) {
                this.draftsUnsupported = true;
                log.info('the server does not keep drafts');
                this.drafts.clear();
            }
            return;
        }
        next.forEach((marks) => marks.sort((a, b) => b.at - a.at));
        this.drafts = next;
        this.draftsAt = now;
    };

    private prune = (since: number) => {
        for (const [channelId, store] of this.posts) {
            if (!this.channels.has(channelId)) {
                store.forEach((p) => this.postChannel.delete(p.id));
                this.posts.delete(channelId);
                continue;
            }
            const roots = new Set([...store.values()].filter((p) => p.create_at >= since).map((p) => p.root_id).filter(Boolean));
            for (const post of store.values()) {
                if (post.create_at < since && !roots.has(post.id)) {
                    store.delete(post.id);
                    this.postChannel.delete(post.id);
                }
            }
        }
    };

    private fetchUsers = async () => {
        const wanted = new Set<string>();
        for (const channel of this.channels.values()) {
            if (channel.type === 'D') {
                channel.name.split('__').forEach((id) => wanted.add(id));
            }
        }
        for (const store of this.posts.values()) {
            store.forEach((p) => wanted.add(p.user_id));
        }

        // People mentioned by name: they may be given as the owner of an action.
        const names = new Set<string>();
        for (const store of this.posts.values()) {
            for (const post of store.values()) {
                for (const match of post.message.matchAll(/(?:^|[^a-z0-9_.-])@([a-z0-9._-]{1,64})/gi)) {
                    names.add(match[1].toLowerCase().replace(/[.]+$/, ''));
                }
            }
        }
        for (const channel of this.channels.values()) {
            if (channel.type === 'G') {
                (channel.display_name || '').split(',').map((n) => n.trim().toLowerCase()).filter((n) => (/^[a-z0-9._-]{1,64}$/).test(n)).forEach((n) => names.add(n));
            }
        }
        const knownNames = new Set([...this.users.values()].map((u) => u.username));
        const unknownNames = [...names].filter((n) => !knownNames.has(n) && !this.checkedNames.has(n)).slice(0, 200);
        if (unknownNames.length) {
            unknownNames.forEach((n) => this.checkedNames.add(n));
            try {
                const found = await this.client.api<MMUser[]>('/users/usernames', {method: 'POST', body: unknownNames});
                found.forEach((u) => this.users.set(u.id, u));
            } catch {
                // not essential
            }
        }
        const missing = [...wanted].filter((id) => isMattermostId(id) && !this.users.has(id));
        for (let i = 0; i < missing.length; i += 100) {
            // eslint-disable-next-line no-await-in-loop
            const users = await this.client.api<MMUser[]>('/users/ids', {method: 'POST', body: missing.slice(i, i + 100)});
            users.forEach((u) => this.users.set(u.id, u));
        }
    };

    // ---- live updates -------------------------------------------------------

    private openSocket = async () => {
        if (this.socket || typeof WebSocket === 'undefined') {
            return;
        }
        try {
            const token = await this.client.token();
            if (!token) {
                return;
            }
            const socket = new WebSocket(this.client.websocketURL());
            this.socket = socket;
            socket.addEventListener('open', () => {
                socket.send(JSON.stringify({seq: 1, action: 'authentication_challenge', data: {token}}));
            });
            socket.addEventListener('message', (event) => this.onSocketMessage(String(event.data)));
            const closed = () => {
                if (this.socket !== socket) {
                    return;
                }
                this.socket = undefined;
                this.socketAlive = false;

                // The server closes the connection when it ends the session: check at once.
                this.scheduleSync(1000);
                if (this.running && this.me) {
                    setTimeout(() => this.running && this.me && this.openSocket(), 15 * 1000).unref?.();
                }
            };
            socket.addEventListener('close', closed);
            socket.addEventListener('error', () => socket.close());
        } catch {
            this.socket = undefined;
        }
    };

    /**
     * Tells the server whether the person is at the machine, as the web app does when the
     * desktop application reports it. The views cannot do it while they sleep, and without it
     * the server would show somebody working in another application as away.
     */
    reportUserActivity = (active: boolean, manual: boolean) => {
        const socket = this.socket;
        if (!socket || !this.socketAlive || socket.readyState !== WebSocket.OPEN) {
            return false;
        }
        try {
            this.socketSeq += 1;
            socket.send(JSON.stringify({seq: this.socketSeq, action: 'user_update_active_status', data: {user_is_active: active, manual}}));
            return true;
        } catch {
            return false;
        }
    };

    private closeSocket = () => {
        const socket = this.socket;
        this.socket = undefined;
        this.socketAlive = false;
        try {
            socket?.close();
        } catch {
            // already closed
        }
    };

    private onSocketMessage = (raw: string) => {
        let message: any;
        try {
            message = JSON.parse(raw);
        } catch {
            return;
        }
        if (message?.event === 'hello') {
            // Whatever happened while the connection was down is fetched now, and the view that
            // listens for the server may have slept through it.
            this.socketAlive = true;
            this.scheduleSync(0);
            this.emit('server-event', 'hello');
            return;
        }
        if (typeof message?.event !== 'string') {
            return;
        }
        let channelId: unknown = message.broadcast?.channel_id;
        if (typeof message.data?.post === 'string') {
            try {
                channelId = JSON.parse(message.data.post).channel_id ?? channelId;
            } catch {
                // not a post
            }
        }
        if (WAKING_EVENTS.has(message.event) || message.event.startsWith('custom_')) {
            // The views hear the same event on their own connection: they must be awake for it.
            this.countEvent(message.event);
            this.emit('server-event', message.event, isMattermostId(channelId) ? channelId : undefined, this.isUrgent(message, channelId));
        }
        const relevant = ['posted', 'post_edited', 'post_deleted', 'channel_viewed', 'multiple_channels_viewed', 'post_unread', 'user_added', 'user_removed', 'channel_created', 'channel_deleted', 'channel_updated', 'direct_added', 'group_added', 'thread_updated', 'thread_read_changed', 'channel_member_updated', 'channel_converted', 'channel_restored', 'leave_team', 'added_to_team', 'user_updated'];
        if (message.event === 'draft_created' || message.event === 'draft_updated' || message.event === 'draft_deleted') {
            this.draftsDirty = true;
            this.scheduleSyncForEvent();
            return;
        }
        if (!relevant.includes(message.event)) {
            return;
        }
        if (isMattermostId(channelId)) {
            this.dirty.add(channelId);
        }
        this.scheduleSyncForEvent();
    };

    /**
     * Whether the person would want to know of this event now even while they are not using the
     * application: a message in a direct conversation, a message that mentions them or answers
     * a thread they follow, something addressed to them alone, a new direct conversation.
     */
    private isUrgent = (message: any, channelId: unknown): boolean => isUrgentEvent(message, this.me?.id, isMattermostId(channelId) ? this.channels.get(channelId)?.type : undefined);

    // What the server sent, by kind, since the last line about it in the log.
    private eventCounts = new Map<string, number>();
    private countEvent = (event: string) => this.eventCounts.set(event, (this.eventCounts.get(event) ?? 0) + 1);

    /** The events heard since the last call, most frequent first, and forgets them. */
    takeEventCounts = (): Record<string, number> => {
        const counts = Object.fromEntries([...this.eventCounts].sort((a, b) => b[1] - a[1]).slice(0, 8));
        this.eventCounts.clear();
        return counts;
    };

    // ---- model analysis -----------------------------------------------------

    private conversationPosts = (channelId: string) => visiblePosts([...(this.posts.get(channelId)?.values() ?? [])], this.windowStart());

    private conversationName = (channel: MMChannel): string => {
        if (channel.type === 'D' && this.me) {
            const other = channel.name.split('__').find((id) => id !== this.me!.id) ?? this.me.id;
            return displayName(this.users.get(other));
        }
        if (channel.type === 'G') {
            // A group conversation is named by the server after its members' usernames: show
            // the people as they are shown everywhere else, without the user themselves.
            const names = (channel.display_name || '').split(',').map((n) => n.trim()).filter(Boolean);
            const others = names.filter((n) => n !== this.me?.username);
            if (others.length) {
                return others.map((n) => {
                    const user = this.userByName(n);
                    return user ? displayName(user) : n;
                }).join(', ');
            }
        }
        return channel.display_name || channel.name;
    };

    private usernames = new Map<string, MMUser>();
    private usernamesFor = 0;

    private userByName = (username: string): MMUser | undefined => {
        if (this.usernamesFor !== this.users.size) {
            this.usernames = new Map([...this.users.values()].map((u) => [u.username, u]));
            this.usernamesFor = this.users.size;
        }
        return this.usernames.get(username);
    };

    private conversationPath = (channel: MMChannel): string => {
        const team = this.teams.get(channel.team_id) ?? [...this.teams.values()][0] ?? '';
        if (channel.type === 'D' && this.me) {
            const other = channel.name.split('__').find((id) => id !== this.me!.id) ?? this.me.id;
            const username = this.users.get(other)?.username;
            return username ? `/${team}/messages/@${username}` : `/${team}/messages/${channel.name}`;
        }
        if (channel.type === 'G') {
            return `/${team}/messages/${channel.name}`;
        }
        return `/${team}/channels/${channel.name}`;
    };

    // Plans again when the next pause ends. Called on every failure and on every plan that had
    // to leave a paused model out, so that each paused model is asked again, not only the first.
    private resumeAfterPause = () => {
        clearTimeout(this.resumeTimer);
        const now = Date.now();
        const ends = [...this.pausedUntil.values()].filter((t) => t > now);
        if (!ends.length) {
            return;
        }
        this.resumeTimer = setTimeout(() => this.running && this.planAnalysis(true), Math.max(1000, (Math.min(...ends) - now) + 500));
    };

    // The models are asked by themselves only so many times an hour (a setting): between two
    // updates what changed waits. Refresh, a change of settings and the first reading after
    // the start do not wait.
    private nextAnalysisAt = 0;
    private analysisNow = true;
    private analysisTimer?: NodeJS.Timeout;
    private waitingJobs = 0;

    private planAnalysis = (atOnce = false) => {
        const settings = settingsStore.get();
        if (!settings.analysisEnabled || !this.me) {
            this.queue = [];
            this.waitingJobs = 0;
            return;
        }
        const candidates = [...this.channels.values()].
            map((channel) => ({channel, posts: this.conversationPosts(channel.id)})).
            filter((c) => c.posts.length > 0).
            sort((a, b) => b.channel.last_post_at - a.channel.last_post_at).
            slice(0, MAX_ANALYSED_CONVERSATIONS);
        const jobs: Array<Job & {size: number}> = [];
        const now = Date.now();
        let waiting = false; // a paused model still has work to do
        const since = this.windowStart();
        for (const {channel, posts: held} of candidates) {
            // What a model would be given, and nothing else, decides whether to ask it again:
            // older messages of a long conversation come and go with every fetch (the server
            // returns a thousand at most) without changing what would be sent.
            const posts = analysedPosts(held);
            const digest = conversationDigest(posts);
            const cached = this.analyses.get(channel.id);

            // Up to date: run on these very messages, or on these and some that have left the window since
            const current = (result?: TaskResult) => Boolean(result && (result.digest === digest || onlyAged(cached?.covered?.[result.digest], posts, since)));
            for (const [endpointId, tasks] of tasksByEndpoint(settings, channel.type)) {
                const endpoint = settings.endpoints.find((e) => e.id === endpointId)!;
                if ((this.pausedUntil.get(endpointId) ?? 0) > now) {
                    waiting = true;
                    continue;
                }
                const by = `${endpoint.id}:${endpoint.model}`;
                const needed = tasks.filter((t) => !current(cached?.tasks[t]) || cached?.tasks[t]?.by !== `${by}:${promptVersion(settings.prompts, t)}`);
                if (!needed.length) {
                    continue;
                }
                const key = `${channel.id}:${by}:${needed.map((t) => t + promptVersion(settings.prompts, t)).join('+')}:${digest}`;
                const failedAt = this.failed.get(key);
                if (this.inFlight.has(key) || (failedAt && now - failedAt < FAILURE_RETRY_MS)) {
                    continue;
                }
                jobs.push({key, channelId: channel.id, endpoint, tasks: needed, digest, covered: coveredPosts(posts), size: Math.min(posts.length, MAX_MESSAGES_PER_REQUEST)});
            }
        }

        clearTimeout(this.analysisTimer);
        if (jobs.length && !atOnce && !this.analysisNow && now < this.nextAnalysisAt) {
            // Not yet: what is already under way goes on, the rest waits for its time.
            this.waitingJobs = jobs.length;
            this.analysisTimer = setTimeout(() => this.running && this.planAnalysis(), (this.nextAnalysisAt - now) + 50);
            if (waiting) {
                this.resumeAfterPause();
            }
            return;
        }
        this.waitingJobs = 0;
        if (jobs.length) {
            this.analysisNow = false;
            this.nextAnalysisAt = now + updateGapMs(settings.updatesPerHour);
        }

        // Conversations that need the same tasks from the same model travel together, up to
        // the batch size the user chose and a bound on the number of messages per request.
        const batches: Batch[] = [];
        const open = new Map<string, Batch & {size: number}>();
        for (const job of jobs) {
            const group = `${job.endpoint.id}:${job.endpoint.model}:${job.tasks.join('+')}`;
            let batch = open.get(group);
            if (!batch || batch.jobs.length >= settings.batchSize || batch.size + job.size > MAX_BATCH_MESSAGES) {
                batch = {endpoint: job.endpoint, tasks: job.tasks, jobs: [], size: 0};
                open.set(group, batch);
                batches.push(batch);
            }
            batch.jobs.push(job);
            batch.size += job.size;
        }
        this.queue = batches;
        if (waiting) {
            this.resumeAfterPause();
        }
        this.pump();
    };

    private activeRequests = 0;

    private pump = () => {
        while (this.activeRequests < MODEL_CONCURRENCY && this.queue.length) {
            const batch = this.queue.shift()!;
            batch.jobs = batch.jobs.filter((job) => !this.inFlight.has(job.key));
            if (!batch.jobs.length) {
                continue;
            }
            batch.jobs.forEach((job) => this.inFlight.add(job.key));
            this.activeRequests++;
            this.runBatch(batch).finally(() => {
                batch.jobs.forEach((job) => this.inFlight.delete(job.key));
                this.activeRequests--;
                if (!this.activeRequests && !this.queue.length && this.running) {
                    this.planAnalysis(); // what changed meanwhile waits: say how much, and until when
                }
                this.emitState();
                this.pump();
            });
        }
    };

    private runBatch = async (batch: Batch) => {
        if (!this.me) {
            return;
        }
        const settings = settingsStore.get();
        const prompts = settings.prompts;
        const windowStart = this.windowStart();
        const items: BatchItem[] = [];
        const sent: Job[] = [];
        for (const job of batch.jobs) {
            const channel = this.channels.get(job.channelId);
            const posts = this.conversationPosts(job.channelId);

            // Changed while queued: the next sync plans it again. And checked at the last
            // moment: the user may have withdrawn the permission.
            const allowed = channel ? tasksByEndpoint(settings, channel.type).get(batch.endpoint.id) ?? [] : [];
            if (!channel || conversationDigest(analysedPosts(posts)) !== job.digest || !batch.tasks.every((t) => allowed.includes(t))) {
                continue;
            }
            const context = [...(this.posts.get(job.channelId)?.values() ?? [])].filter((p) => p.create_at < windowStart && !p.delete_at);
            items.push({channelId: job.channelId, conversationName: this.conversationName(channel), conversationType: channel.type, posts, context});
            sent.push(job);
        }
        if (!items.length) {
            return;
        }
        const request = buildBatchRequest({me: this.me, items, users: this.users, tasks: batch.tasks, prompts, now: Date.now()});
        try {
            this.modelRequests++;
            const timeout = Math.min(MODEL_TIMEOUT_MS + ((items.length - 1) * 20 * 1000), 3 * MODEL_TIMEOUT_MS);
            const reply = await complete(batch.endpoint, settingsStore.getKey(batch.endpoint.id), request.messages, timeout, false, this.countUsage);
            const results = parseBatchReply(reply, request, batch.tasks);
            for (const job of sent) {
                const parsed = results.get(job.channelId);
                if (!parsed) {
                    this.failed.set(job.key, Date.now()); // left out of the reply: asked again later
                    continue;
                }
                const cached = this.analyses.get(job.channelId) ?? {value: {topics: [], actions: [], importance: null}, tasks: {}};
                for (const task of batch.tasks) {
                    cached.tasks[task] = {digest: job.digest, by: `${batch.endpoint.id}:${batch.endpoint.model}:${promptVersion(prompts, task)}`, at: Date.now()};
                    if (task === 'sentiment') {
                        cached.value.sentiment = parsed.sentiment ?? null;
                    } else if (task === 'requests') {
                        // The newest message the model was given: later ones are not covered.
                        cached.value.requests = parsed.requests ?? null;
                        cached.value.requestsAt = items.find((item) => item.channelId === job.channelId)?.posts.reduce((latest, post) => Math.max(latest, post.create_at), 0) ?? 0;
                    } else if (task === 'topics') {
                        cached.value.topics = parsed.topics;
                    } else if (task === 'actions') {
                        cached.value.actions = parsed.actions;
                    } else {
                        cached.value.importance = parsed.importance;
                    }
                }

                // Keep the messages of the digests still in use, and only those
                const inUse = new Set(Object.values(cached.tasks).map((t) => t.digest));
                cached.covered = {...Object.fromEntries(Object.entries(cached.covered ?? {}).filter(([d]) => inUse.has(d))), [job.digest]: job.covered};
                this.analyses.set(job.channelId, cached);
                this.failed.delete(job.key);
            }
            if (results.size) {
                this.lastSuccessAt = Date.now();
                this.errors.delete(batch.endpoint.id); // another model's failure stays reported
                this.pauseLength.delete(batch.endpoint.id);
                this.saveCacheSoon();
            }
        } catch (error) {
            // One failure pauses the endpoint: an unreachable model is asked once a minute, not
            // once per conversation, and less often while it stays down (up to five minutes).
            // The conversations are asked again as soon as the pause ends.
            const pause = Math.min(ENDPOINT_PAUSE_MAX_MS, (this.pauseLength.get(batch.endpoint.id) ?? (ENDPOINT_PAUSE_MS / 2)) * 2);
            this.pauseLength.set(batch.endpoint.id, pause);
            this.pausedUntil.set(batch.endpoint.id, Date.now() + pause);
            this.queue = this.queue.filter((queued) => queued.endpoint.id !== batch.endpoint.id);
            this.errors.set(batch.endpoint.id, (error as Error).message);
            log.warn('analysis request failed', {endpoint: batch.endpoint.id, reason: this.lastError});
            this.resumeAfterPause();
        }
    };

    // ---- tokens ---------------------------------------------------------------

    private usage: TokenUsage = {day: '', hours: new Array(24).fill(0), total: 0, requests: 0, estimated: false};

    private static dayOf = (time: number) => {
        const d = new Date(time);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };

    // The count starts again with each day of this machine's clock.
    private usageToday = (now = Date.now()): TokenUsage => {
        const day = BoostedService.dayOf(now);
        if (this.usage.day !== day) {
            this.usage = {day, hours: new Array(24).fill(0), total: 0, requests: 0, estimated: false};
        }
        return this.usage;
    };

    private countUsage = (used: ModelUsage) => {
        const now = Date.now();
        const usage = this.usageToday(now);
        usage.hours[new Date(now).getHours()] += used.tokens;
        usage.total += used.tokens;
        usage.requests += 1;
        usage.estimated = usage.estimated || used.estimated;
        this.saveCacheSoon();
        this.emitState();
    };

    // Only statements whose source messages still exist are shown.
    private liveAnalysis = (channelId: string): ConversationAnalysis | undefined => {
        const cached = this.analyses.get(channelId);
        if (!cached) {
            return undefined;
        }

        // A task that no model may run on this conversation any more (model unassigned, or
        // permission withdrawn) shows nothing: what an earlier model said is not kept on screen.
        const channel = this.channels.get(channelId);
        const assigned = new Set(channel ? [...tasksByEndpoint(settingsStore.get(), channel.type).values()].flat() : []);
        const alive = (sources: SourceRef[]) => sources.filter((s) => this.postChannel.get(s.postId) === channelId);
        const topics = assigned.has('topics') ? cached.value.topics.map((t) => ({...t, sources: alive(t.sources)})).filter((t) => t.sources.length) : [];
        const actions = assigned.has('actions') ? cached.value.actions.map((a) => ({...a, sources: alive(a.sources)})).filter((a) => a.sources.length) : [];
        const sources = cached.value.importance && assigned.has('importance') ? alive(cached.value.importance.sources) : [];
        const moodSources = cached.value.sentiment && assigned.has('sentiment') ? alive(cached.value.sentiment.sources) : [];
        const requests = assigned.has('requests') && Array.isArray(cached.value.requests) ? cached.value.requests.map((r) => ({...r, sources: alive(r.sources)})).filter((r) => r.sources.length) : null;
        return {
            topics,
            actions,
            importance: sources.length ? {...cached.value.importance!, sources} : null,
            sentiment: moodSources.length ? {...cached.value.sentiment!, sources: moodSources} : null,
            requests,
            requestsAt: requests ? cached.value.requestsAt : undefined,
        };
    };

    // ---- cache on disk ------------------------------------------------------

    private cachePath = () => path.join(app.getPath('userData'), CACHE_FILE);
    private cacheOwner: string | null = null;

    private loadCache = () => {
        try {
            const data = JSON.parse(fs.readFileSync(this.cachePath(), 'utf8'));
            if (data?.version === 1 && typeof data.userId === 'string') {
                this.cacheOwner = data.userId;
                this.analyses = new Map(Object.entries(data.analyses as Record<string, CachedAnalysis>));
                this.lastSuccessAt = data.lastSuccessAt ?? null;
                const usage = data.usage;
                if (usage && typeof usage.day === 'string' && Array.isArray(usage.hours) && usage.hours.length === 24 && usage.hours.every((n: unknown) => Number.isFinite(n))) {
                    this.usage = {day: usage.day, hours: usage.hours, total: Number(usage.total) || 0, requests: Number(usage.requests) || 0, estimated: Boolean(usage.estimated)};
                }
            }
        } catch {
            // no cache yet
        }
    };

    // Results computed for another account must not be shown to this one.
    private dropForeignCache = () => {
        if (this.cacheOwner && this.me && this.cacheOwner !== this.me.id) {
            this.analyses.clear();
            this.lastSuccessAt = null;
        }
        this.cacheOwner = this.me?.id ?? null;
    };

    private saveCacheSoon = () => {
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => {
            if (!this.me) {
                return;
            }
            const data = {version: 1, userId: this.me.id, lastSuccessAt: this.lastSuccessAt, analyses: Object.fromEntries(this.analyses), usage: this.usage};
            fs.promises.writeFile(this.cachePath(), JSON.stringify(data), {mode: 0o600}).catch(() => log.warn('could not save the analysis cache'));
        }, 2000);
    };

    // ---- state for the windows ----------------------------------------------

    getState = (): BoostedState => {
        const settings = settingsStore.get();
        const view = settingsStore.view();
        const base: BoostedState = {
            loggedIn: this.running,
            serverName: this.serverName,
            me: this.me,
            dms: [],
            channels: [],
            favorites: {dms: [], channels: []},
            drafts: {dms: [], channels: []},
            usage: {...this.usageToday(), hours: [...this.usage.hours]},
            topics: [],
            actions: [],
            mentioned: [],
            sentiments: [],
            tone: {dms: [], channels: []},
            analysis: {
                enabled: settings.analysisEnabled,
                state: 'off',
                lastSuccessAt: this.lastSuccessAt,
                lastError: this.lastError,
                pending: this.queue.reduce((n, batch) => n + batch.jobs.length, 0) + this.inFlight.size,
                waiting: this.waitingJobs,
                nextAt: this.waitingJobs ? this.nextAnalysisAt : null,
                blocked: null,
            },
            selected: {...this.selected},
            syncedAt: this.syncedAt,
            settings: view,
        };
        if (settings.analysisEnabled && !tasksByEndpoint(settings, 'O').size && !tasksByEndpoint(settings, 'D').size) {
            base.analysis.blocked = Object.values(settings.tasks).some(Boolean) ? 'no-permission' : 'no-model';
        }
        if (settings.analysisEnabled) {
            if (base.analysis.pending) {
                base.analysis.state = 'running';
            } else {
                base.analysis.state = this.lastError ? 'error' : 'idle';
            }
        }
        if (!this.me) {
            return base;
        }
        const now = Date.now();
        const inputs: ConversationInput[] = [...this.channels.values()].map((channel) => ({
            channel,
            member: this.members.get(channel.id),
            posts: this.conversationPosts(channel.id),
            analysis: this.liveAnalysis(channel.id),
            path: this.conversationPath(channel),
            name: this.conversationName(channel),
        }));

        // Favourites sit in a section of their own above each list; the list then holds the
        // N (or M) other conversations, so pinning one never pushes another out.
        const favDms = new Set(settings.favorites.dms);
        const favChannels = new Set(settings.favorites.channels);
        const withDraft = (entry: ListEntry): ListEntry => {
            const draft = this.drafts.get(entry.channelId)?.[0];
            return draft ? {...entry, draft} : entry;
        };
        const allDms = listDirectMessages(inputs, Infinity, true, this.me?.id).map(withDraft);
        const allChannels = rankChannels(inputs, this.me, Infinity, now).map(withDraft);
        const drafted = (entries: ListEntry[]) => entries.filter((e) => e.draft).sort((a, b) => b.draft!.at - a.draft!.at).slice(0, 20);
        base.drafts = {dms: drafted(allDms), channels: drafted(allChannels)};
        base.favorites = {
            dms: allDms.filter((e) => favDms.has(e.channelId)).map((e) => ({...e, favorite: true})),
            channels: allChannels.filter((e) => favChannels.has(e.channelId)).map((e) => ({...e, favorite: true})),
        };
        base.dms = allDms.filter((e) => !favDms.has(e.channelId) && e.lastPostAt > 0).slice(0, settings.dmCount);
        base.channels = allChannels.filter((e) => !favChannels.has(e.channelId)).slice(0, settings.channelCount);
        const dashboard = buildDashboard(inputs, (postId) => this.posts.get(this.postChannel.get(postId) ?? '')?.get(postId)?.create_at ?? 0, this.me, DASHBOARD_POOL);
        base.mentioned = listMentioned(inputs, this.me).map((entry) => (entry.authorId ? {...entry, author: displayName(this.users.get(entry.authorId))} : entry));
        base.sentiments = listSentiments(inputs);
        base.tone = listTone(inputs);
        const byUsername = new Map([...this.users.values()].map((u) => [u.username, u]));
        const isDirectChannel = (channelId: string) => {
            const channel = this.channels.get(channelId);
            return Boolean(channel && isDirect(channel));
        };
        base.topics = dashboard.topics.map((topic) => ({...topic, direct: isDirectChannel(topic.channelId)}));
        base.actions = dashboard.actions.map((action) => {
            // The latest source message the service holds stands for the action on the dashboard.
            const post = action.sources.
                map((source) => this.posts.get(source.channelId)?.get(source.postId)).
                filter((p): p is MMPost => Boolean(p)).
                sort((a, b) => b.create_at - a.create_at)[0];
            const channelId = post?.channel_id ?? action.sources[0]?.channelId;
            return {
                ...action,
                channelId,
                direct: channelId ? isDirectChannel(channelId) : false,
                thread: Boolean(post?.root_id),
                ownerName: action.owner ? displayName(byUsername.get(action.owner) ?? ({username: action.owner} as MMUser)) : undefined,
                author: post ? displayName(this.users.get(post.user_id)) : undefined,
                quote: post ? plainText(post.message, 140) : undefined,
            };
        });
        return base;
    };

    private emitState = () => {
        clearTimeout(this.emitTimer);
        this.emitTimer = setTimeout(() => {
            // Windows are only woken when something they show has changed.
            const state = this.getState();
            const {syncedAt, ...shown} = state;
            const serialized = JSON.stringify({...shown, synced: Boolean(syncedAt)});
            if (serialized === this.lastEmitted) {
                return;
            }
            this.lastEmitted = serialized;
            this.emit('state', state);
        }, 100);
    };

    // ---- search and favourites --------------------------------------------------

    /**
     * Finds conversations by name among everything the user has joined, whatever the size of
     * the lists. For direct messages it also finds people on the server the user has not
     * written to yet; opening such a result starts the conversation.
     */
    search = async (kind: unknown, rawQuery: unknown): Promise<ListEntry[]> => {
        if ((kind !== 'dms' && kind !== 'channels') || typeof rawQuery !== 'string' || !this.me) {
            return [];
        }
        const query = rawQuery.trim().toLowerCase().replace(/^@/, '').slice(0, 64);
        if (!query) {
            return [];
        }
        const settings = settingsStore.get();
        const favorites = new Set(settings.favorites[kind]);
        const inputs: ConversationInput[] = [...this.channels.values()].map((channel) => ({
            channel,
            member: this.members.get(channel.id),
            posts: this.conversationPosts(channel.id),
            analysis: this.liveAnalysis(channel.id),
            path: this.conversationPath(channel),
            name: this.conversationName(channel),
        }));
        const all = (kind === 'dms' ? listDirectMessages(inputs, Infinity, true, this.me?.id) : rankChannels(inputs, this.me, Infinity, Date.now())).map((entry) => {
            const draft = this.drafts.get(entry.channelId)?.[0];
            return draft ? {...entry, draft} : entry;
        });
        const matches = (entry: ListEntry) => entry.name.toLowerCase().includes(query) || entry.path.toLowerCase().includes(query);
        const found = all.filter(matches).slice(0, 30).map((e) => ({...e, favorite: favorites.has(e.channelId)}));
        if (kind === 'dms') {
            const known = new Set<string>();
            for (const channel of this.channels.values()) {
                if (channel.type === 'D') {
                    channel.name.split('__').forEach((id) => known.add(id));
                }
            }
            try {
                const people = await this.client.api<MMUser[]>('/users/search', {method: 'POST', body: {term: query, limit: 15, allow_inactive: false}});
                for (const user of people) {
                    if (user.id !== this.me.id && !known.has(user.id) && !user.delete_at) {
                        this.users.set(user.id, user);
                        found.push({channelId: '', userId: user.id, type: 'D', name: displayName(user), path: '', lastPostAt: 0, unread: 0, mentions: 0, reasons: [`@${user.username} · no conversation yet`], fromModel: false, favorite: false});
                    }
                }
            } catch {
                // the people search is a convenience; existing conversations are still listed
            }
        }
        return found;
    };

    /** The web app's search term that limits a search to one conversation; '' when unknown. */
    conversationSearchTerm = (channelId: string | null): string => {
        const channel = channelId ? this.channels.get(channelId) : undefined;
        if (!channel) {
            return '';
        }
        if (channel.type === 'D') {
            const other = channel.name.split('__').find((id) => id !== this.me?.id) ?? this.me?.id;
            const username = other ? this.users.get(other)?.username : undefined;
            return username ? `in:@${username}` : '';
        }
        return `in:${channel.name}`;
    };

    toggleFavorite = (kind: unknown, channelId: unknown): boolean => {
        if ((kind !== 'dms' && kind !== 'channels') || !isMattermostId(channelId)) {
            throw new Error('Not a conversation');
        }
        const channel = this.channels.get(channelId);
        if (!channel || isDirect(channel) !== (kind === 'dms')) {
            throw new Error('Not a conversation of this window');
        }
        const settings = settingsStore.get();
        const current = settings.favorites[kind];
        const next = current.includes(channelId) ? current.filter((id) => id !== channelId) : [...current, channelId];
        settingsStore.set({...settings, favorites: {...settings.favorites, [kind]: next}});
        this.emitState();
        return next.includes(channelId);
    };

    // ---- links --------------------------------------------------------------

    /**
     * Turns a message or conversation id into the window and the route that show it. The ids
     * come from our own state or are checked by the server: the user can only be sent to
     * something their account may read.
     */
    resolveTarget = async (request: {postId?: string; channelId?: string; userId?: string}): Promise<{kind: Exclude<BoostedWindowKind, 'main'>; channelId: string; path: string}> => {
        let channelId = request.channelId;
        if (request.userId && !request.postId && !channelId) {
            // A person from the search: the server creates the conversation, or returns the existing one.
            if (!isMattermostId(request.userId) || !this.me) {
                throw new Error('Not a user id');
            }
            const created = await this.client.api<MMChannel>('/channels/direct', {method: 'POST', body: [this.me.id, request.userId]});
            this.channels.set(created.id, created);
            channelId = created.id;
            this.scheduleSync(0);
        }
        if (request.postId) {
            if (!isMattermostId(request.postId)) {
                throw new Error('Not a message id');
            }
            channelId = this.postChannel.get(request.postId) ?? (await this.client.api<MMPost>(`/posts/${request.postId}`)).channel_id;
        }
        if (!isMattermostId(channelId)) {
            throw new Error('Not a conversation id');
        }
        let channel = this.channels.get(channelId);
        if (!channel) {
            channel = await this.client.api<MMChannel>(`/channels/${channelId}`);
        }
        const kind = isDirect(channel) ? 'dms' : 'channels';
        if (request.postId) {
            const team = this.teams.get(channel.team_id) ?? [...this.teams.values()][0] ?? '';
            return {kind, channelId, path: `/${team}/pl/${request.postId}`};
        }
        return {kind, channelId, path: this.conversationPath(channel)};
    };

    // ---- profile ------------------------------------------------------------

    getProfile = async (): Promise<ProfileInfo> => {
        const user = await this.client.api<MMUser>('/users/me');
        let config: Record<string, string> = {};
        try {
            config = await this.client.api<Record<string, string>>('/config/client?format=old');
        } catch {
            // without the configuration, let the server refuse what it does not allow
        }
        const service = user.auth_service ?? '';
        const synced = (field: string) => {
            if (!service) {
                return false;
            }
            if (service === 'ldap' || service === 'saml') {
                const prefix = service === 'ldap' ? 'Ldap' : 'Saml';
                return config[`${prefix}${field}AttributeSet`] === 'true';
            }
            return field === 'FirstName' || field === 'LastName';
        };
        return {
            user,
            editable: {
                first_name: !synced('FirstName'),
                last_name: !synced('LastName'),
                nickname: !synced('Nickname'),
                position: !synced('Position'),
                username: !service,
            },
        };
    };

    saveProfile = async (raw: unknown): Promise<MMUser> => {
        const {value, error} = profileSchema.validate(raw, {stripUnknown: true});
        if (error) {
            throw new Error(error.message);
        }
        const {editable} = await this.getProfile();
        const patch: ProfilePatch = {};
        for (const key of Object.keys(value) as Array<keyof ProfilePatch>) {
            if (editable[key]) {
                patch[key] = value[key];
            }
        }
        const user = await this.client.api<MMUser>('/users/me/patch', {method: 'PUT', body: patch});
        this.me = user;
        this.users.set(user.id, user);
        this.emitState();
        return user;
    };

    // ---- status ----------------------------------------------------------------

    getStatus = async (): Promise<UserStatus> => {
        const [presence, user] = await Promise.all([
            this.client.api<{status: string}>('/users/me/status'),
            this.client.api<MMUser & {props?: Record<string, string>}>('/users/me'),
        ]);
        let custom: UserStatus['custom'] = null;
        try {
            const parsed = JSON.parse(user.props?.customStatus || 'null');
            if (parsed && typeof parsed.text === 'string' && (parsed.text || parsed.emoji)) {
                custom = {emoji: String(parsed.emoji ?? ''), text: parsed.text};
            }
        } catch {
            // no custom status
        }
        const status = (['online', 'away', 'dnd', 'offline'].includes(presence.status) ? presence.status : 'offline') as Presence;
        return {status, custom};
    };

    setStatus = async (raw: unknown): Promise<UserStatus> => {
        const {value, error} = statusSchema.validate(raw, {stripUnknown: true});
        if (error || !this.me) {
            throw new Error(error?.message ?? 'Sign in first');
        }
        if (value.status) {
            await this.client.api('/users/me/status', {method: 'PUT', body: {user_id: this.me.id, status: value.status}});
        }
        if (value.custom === null) {
            await this.client.api('/users/me/status/custom', {method: 'DELETE'});
        } else if (value.custom) {
            await this.client.api('/users/me/status/custom', {method: 'PUT', body: {emoji: value.custom.emoji || 'speech_balloon', text: value.custom.text}});
        }
        return this.getStatus();
    };

    logout = async (): Promise<boolean> => {
        await this.client.api('/users/logout', {method: 'POST', body: {}});
        return true;
    };

    // ---- endpoints ----------------------------------------------------------

    testEndpoint = async (endpointId: string): Promise<void> => {
        const endpoint = settingsStore.get().endpoints.find((e) => e.id === endpointId);
        if (!endpoint) {
            throw new Error('Save the endpoint before testing it');
        }
        if (!endpoint.model) {
            throw new Error('Enter a model name first');
        }
        await testEndpoint(endpoint, settingsStore.getKey(endpointId), this.countUsage);
    };
}
