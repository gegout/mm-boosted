// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Shared types of the mm-boosted redesign: three windows (main, direct messages, channels)
// fed by one background service in the main process.

export type BoostedWindowKind = 'main' | 'dms' | 'channels';
export type AnalysisTask = 'topics' | 'actions' | 'importance' | 'sentiment' | 'requests';
export const ANALYSIS_TASKS: AnalysisTask[] = ['topics', 'actions', 'importance', 'sentiment', 'requests'];

export type ModelEndpoint = {
    id: string;
    name: string;
    url: string; // OpenAI-compatible base URL, e.g. https://host/v1
    model: string;
    allowDMs: boolean; // direct and group messages may be sent to this endpoint
    allowChannels: boolean; // public and private channels may be sent to this endpoint
};

export type BoostedSettings = {
    dmCount: number; // N
    channelCount: number; // M
    topicCount: number; // no longer used: the dashboard shows five entries a section
    actionCount: number; // no longer used
    analysisEnabled: boolean;
    analysisWindowHours: number;
    batchSize: number; // conversations sent to a model in one request
    updatesPerHour: number; // how often, at most, the models are asked by themselves
    endpoints: ModelEndpoint[];
    tasks: Record<AnalysisTask, string | null>; // task -> endpoint id

    // Conversations the user pinned to the top of each list.
    favorites: {dms: string[]; channels: string[]};

    // What the models are told, in the user's words. An empty entry means the default.
    prompts: Prompts;
};

export type Prompts = {general: string} & Record<AnalysisTask, string>;

export const DEFAULT_PROMPTS: Prompts = {
    general: 'You analyse one chat conversation on behalf of one user.',
    topics: 'The main subjects discussed, at most 5.',
    actions: 'Things someone has to do. Report the same action once, even when several messages mention it, and list all the refs. Mark an action "done" only when a message says it was completed.',
    sentiment: 'The tone of the recent messages: -100 very negative, 0 neutral, 100 very positive. In a direct conversation, the mood of the other person towards the user; in a channel, the tone of the discussion. Give a label of one to three words and the reason.',
    importance: 'How much this conversation needs the user\'s attention now. Direct mentions of the user, explicit requests to the user, deadlines and threads the user takes part in weigh most.',
    requests: 'What is asked of the user, in whatever language the messages are written. A "request" is a message from someone else that asks the user to do, decide or answer something: addressed to the user by name or mention, written in a thread the user takes part in, or plainly meant for them. A "deadline" is a message that sets a date or time by which the user has to do something; give the date as "due" when it can be worked out from "today". Leave out what is addressed to other people, what the user has already answered or done, greetings and rhetorical questions.',
};

// What a renderer may know about an endpoint: never the credential itself.
export type EndpointView = ModelEndpoint & {hasKey: boolean};
export type SettingsView = Omit<BoostedSettings, 'endpoints'> & {endpoints: EndpointView[]};

export type MMUser = {
    id: string;
    username: string;
    first_name?: string;
    last_name?: string;
    nickname?: string;
    position?: string;
    email?: string;
    auth_service?: string;
    delete_at?: number;
};

export type MMChannel = {
    id: string;
    team_id: string;
    type: string; // O, P, D, G
    name: string;
    display_name: string;
    last_post_at: number;
    total_msg_count: number;
    delete_at?: number;
};

export type MMMember = {
    channel_id: string;
    msg_count: number;
    mention_count: number;
    last_viewed_at: number;
    notify_props?: {mark_unread?: string}; // 'mention' when the user muted the channel
};

export type MMPost = {
    id: string;
    channel_id: string;
    user_id: string;
    root_id: string;
    create_at: number;
    update_at: number;
    edit_at?: number;
    delete_at: number;
    message: string;
    type: string;
};

export type SourceRef = {
    postId: string;
    channelId: string;
};

export type Topic = {
    id: string;
    title: string;
    summary: string;
    channelId: string;
    conversation: string;
    sources: SourceRef[];
    at: number; // time of the latest source message
    direct?: boolean; // raised in a direct or group conversation
};

export type ActionItem = {
    id: string;
    task: string;
    owner: string | null; // username, only when the messages establish it
    due: string | null; // YYYY-MM-DD, only when the messages establish it
    status: 'open' | 'done';
    conversation: string;
    sources: SourceRef[];
    at: number;

    // What the dashboard shows of the message behind the action: where it is, who wrote it and
    // its first words. Filled by the service from the latest source message it holds.
    channelId?: string;
    direct?: boolean;
    thread?: boolean; // the message is a reply in a thread
    ownerName?: string; // the owner as people are named elsewhere
    author?: string;
    quote?: string;
};

/**
 * A conversation in which the server counts unread mentions of the user (the red "@N" badge of
 * the sidebar). In a direct or group conversation every unread message counts as one.
 */
export type MentionEntry = {
    channelId: string;
    name: string;
    direct: boolean;
    mentions: number;
    at: number;
    postId?: string; // the latest unread message that mentions the user, when the service holds it
    thread?: boolean;
    authorId?: string;
    author?: string;
    quote?: string;
};

export type Importance = {
    score: number; // 0..100
    reason: string;
    sources: SourceRef[];
};

export type Sentiment = {
    score: number; // -100 (very unhappy) .. 100 (very happy)
    label: string;
    reason: string;
    sources: SourceRef[];
};

// One direct conversation with the mood the model read in it.
export type SentimentEntry = Sentiment & {channelId: string; name: string};

// One row of the dashboard's "Conversation tone": a recently active conversation and its
// score from -1 (negative) to 1 (positive), or null when no model has read it.
export type ToneEntry = {channelId: string; name: string; score: number | null; label: string; reason: string};

// Something a message asks of the user, or a date it sets for them, as a model read it.
export type RequestItem = {
    kind: 'request' | 'deadline';
    summary: string;
    due: string | null; // YYYY-MM-DD, only when the messages establish it
    sources: SourceRef[];
};

export type ConversationAnalysis = {
    topics: Array<Omit<Topic, 'id' | 'conversation' | 'channelId' | 'at'>>;
    actions: Array<Omit<ActionItem, 'id' | 'conversation' | 'at'>>;
    importance: Importance | null;
    sentiment?: Sentiment | null;

    // Requests and deadlines found by a model. An empty list means the model found none; null
    // or absent means no model has read the conversation for this, and the patterns decide.
    requests?: RequestItem[] | null;

    // When the model read the conversation for requests: later messages are not covered by it.
    requestsAt?: number;
};

export type ListEntry = {
    channelId: string;
    type: string;
    name: string; // what to show
    path: string; // route inside the Mattermost web app
    lastPostAt: number;
    unread: number;
    mentions: number;
    score?: number; // channels only
    reasons: string[]; // why it ranks here / why it is flagged
    important?: boolean; // DMs only: flagged by the model
    // The discussion behind the ranking or the flag. Without a message to point at (a channel
    // with nothing recent) it is the conversation itself.
    driver?: {postId?: string; channelId: string};
    fromModel: boolean;
    favorite?: boolean;
    userId?: string; // search result: a person the user has no conversation with yet

    // A message the user started writing here and has not sent: its first words, when it was
    // last changed, and the thread it answers when it was written in one.
    draft?: DraftMark;
};

export type DraftMark = {text: string; at: number; rootId?: string};

export type MMDraft = {
    channel_id: string;
    root_id: string;
    message: string;
    update_at: number;
    delete_at?: number;
};

// Tokens the models were given and returned today (the day of this machine's clock), by hour.
export type TokenUsage = {
    day: string; // YYYY-MM-DD
    hours: number[]; // 24 entries
    total: number;
    requests: number;
    estimated: boolean; // some of it was worked out from the length of the texts
};

export type AnalysisStatus = {
    enabled: boolean;
    state: 'off' | 'idle' | 'running' | 'error';
    lastSuccessAt: number | null;
    lastError: string | null;
    pending: number;

    // Conversations that changed and wait for the next update, and when that will be.
    waiting: number;
    nextAt: number | null;

    // Why nothing can be analysed although analysis is on: no model assigned to any task, or
    // no assigned model allowed to receive channels or direct messages.
    blocked: 'no-model' | 'no-permission' | null;
};

export type BoostedState = {
    loggedIn: boolean;
    serverName: string | null;
    me: MMUser | null;
    dms: ListEntry[];
    channels: ListEntry[];
    favorites: {dms: ListEntry[]; channels: ListEntry[]};
    drafts: {dms: ListEntry[]; channels: ListEntry[]}; // conversations with an unsent message, latest first
    usage: TokenUsage;
    topics: Topic[];
    actions: ActionItem[];
    mentioned: MentionEntry[]; // conversations with unread mentions of the user, latest first
    sentiments: SentimentEntry[]; // most unhappy first
    tone: {dms: ToneEntry[]; channels: ToneEntry[]}; // the most recently active of each kind, most negative first
    analysis: AnalysisStatus;
    selected: {dms: string | null; channels: string | null};
    syncedAt: number | null;
    settings: SettingsView;
};

export type ProfilePatch = {
    first_name?: string;
    last_name?: string;
    nickname?: string;
    position?: string;
    username?: string;
};

export type ProfileInfo = {
    user: MMUser;
    editable: Record<keyof ProfilePatch, boolean>;
};

export type Presence = 'online' | 'away' | 'dnd' | 'offline';
export type UserStatus = {
    status: Presence;
    custom: {emoji: string; text: string} | null;
};
export type StatusChange = {status?: Presence; custom?: {emoji?: string; text: string} | null};

export type OpenLinkRequest = {postId?: string; channelId?: string; userId?: string};
export type Result<T = undefined> = {ok: true; value?: T} | {ok: false; error: string};

export const DEFAULT_SETTINGS: BoostedSettings = {
    dmCount: 10,
    channelCount: 10,
    topicCount: 10,
    actionCount: 10,
    analysisEnabled: false,
    analysisWindowHours: 72,
    batchSize: 5,
    updatesPerHour: 2,
    endpoints: [],
    tasks: {topics: null, actions: null, importance: null, sentiment: null, requests: null},
    favorites: {dms: [], channels: []},
    prompts: {general: '', topics: '', actions: '', importance: '', sentiment: '', requests: ''},
};
