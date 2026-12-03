// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import fs from 'fs';
import path from 'path';

import {app, safeStorage} from 'electron';

import {loadSettings, validateSettings} from 'common/boosted/analysis';
import type {BoostedSettings, SettingsView} from 'common/boosted/types';
import {Logger} from 'common/log';

const log = new Logger('BoostedSettings');

const SETTINGS_FILE = 'boosted.json';
const SECRETS_FILE = 'boosted-credentials';
const IMPORTED_FILE = 'boosted-imported.json';
const KEY_FILE = '.model_api_keys';

// Providers recognised in the key file, each with a mid-priced general model as a start.
const KEY_FILE_PROVIDERS = [
    {id: 'openai', name: 'OpenAI', keyVar: 'OPENAI_API_KEY', urlVar: 'OPENAI_BASE_URL', url: 'https://api.openai.com/v1', model: 'gpt-5.4-mini'},
    {id: 'openrouter', name: 'OpenRouter', keyVar: 'OPENROUTER_API_KEY', urlVar: 'OPENROUTER_BASE_URL', url: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-5.5'},
    {id: 'gemini', name: 'Gemini', keyVar: 'GEMINI_API_KEY', urlVar: 'GEMINI_BASE_URL', url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash'},
];

/**
 * mm-boosted settings and model credentials. Settings are a plain JSON file in the data
 * folder. Credentials live in their own file, encrypted with the operating system keyring
 * when one is available, and never leave the main process.
 */
export class SettingsStore {
    private settings?: BoostedSettings;
    private secrets?: Record<string, string>;

    private file = (name: string) => path.join(app.getPath('userData'), name);

    get = (): BoostedSettings => {
        if (!this.settings) {
            let raw: unknown;
            try {
                raw = JSON.parse(fs.readFileSync(this.file(SETTINGS_FILE), 'utf8'));
            } catch {
                raw = {};
            }
            this.settings = loadSettings(raw);
        }
        return this.settings;
    };

    /** Validates and saves. Credentials of endpoints that no longer exist are deleted. */
    set = (raw: unknown): BoostedSettings => {
        const settings = validateSettings(raw);
        fs.writeFileSync(this.file(SETTINGS_FILE), JSON.stringify(settings, null, 2), {mode: 0o600});
        this.settings = settings;
        const secrets = this.loadSecrets();
        const ids = new Set(settings.endpoints.map((e) => e.id));
        const stale = Object.keys(secrets).filter((id) => !ids.has(id));
        if (stale.length) {
            stale.forEach((id) => delete secrets[id]);
            this.saveSecrets(secrets);
        }
        return settings;
    };

    view = (): SettingsView => {
        const settings = this.get();
        const secrets = this.loadSecrets();
        return {...settings, endpoints: settings.endpoints.map((e) => ({...e, hasKey: Boolean(secrets[e.id])}))};
    };

    getKey = (endpointId: string): string | undefined => this.loadSecrets()[endpointId];

    setKey = (endpointId: string, key: string) => {
        const secrets = this.loadSecrets();
        if (key) {
            secrets[endpointId] = key;
        } else {
            delete secrets[endpointId];
        }
        this.saveSecrets(secrets);
    };

    /**
     * Adds an endpoint for every provider that has a key in the user's key file
     * (`.model_api_keys` in the configuration folder: shell-style `NAME="value"` lines), so the
     * models are ready to be tried without typing anything. An endpoint is added once: one the
     * user removed stays removed. Keys are refreshed from the file at every start. Imported
     * endpoints may see nothing until the user allows it.
     */
    importKeyFile = () => {
        let text: string;
        try {
            text = fs.readFileSync(path.join(app.getPath('appData'), KEY_FILE), 'utf8');
        } catch {
            return;
        }
        const vars: Record<string, string> = {};
        for (const line of text.split('\n')) {
            const match = (/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*["']?([^"'\s#]+)["']?/).exec(line);
            if (match) {
                vars[match[1]] = match[2];
            }
        }
        let imported: string[] = [];
        try {
            imported = JSON.parse(fs.readFileSync(this.file(IMPORTED_FILE), 'utf8'));
        } catch {
            // first import
        }
        const settings = this.get();
        const endpoints = [...settings.endpoints];
        const found = KEY_FILE_PROVIDERS.filter((p) => vars[p.keyVar]);
        for (const provider of found) {
            if (!imported.includes(provider.id) && !endpoints.some((e) => e.id === provider.id)) {
                endpoints.push({id: provider.id, name: provider.name, url: (provider.urlVar && vars[provider.urlVar]) || provider.url, model: provider.model, allowDMs: false, allowChannels: false});
                imported.push(provider.id);
            }
        }
        if (endpoints.length !== settings.endpoints.length) {
            this.set({...settings, endpoints});
            fs.writeFileSync(this.file(IMPORTED_FILE), JSON.stringify(imported), {mode: 0o600});
            log.info('added model endpoints from the key file', {count: endpoints.length - settings.endpoints.length});
        }
        for (const provider of found) {
            // Only while the endpoint still points at that provider: one the user redirected
            // elsewhere must not be handed the provider's key.
            const expected = (provider.urlVar && vars[provider.urlVar]) || provider.url;
            const same = (a: string, b: string) => {
                try {
                    return new URL(a).host === new URL(b).host;
                } catch {
                    return false;
                }
            };
            if (this.get().endpoints.some((e) => e.id === provider.id && same(e.url, expected)) && this.getKey(provider.id) !== vars[provider.keyVar]) {
                this.setKey(provider.id, vars[provider.keyVar]);
            }
        }
    };

    private loadSecrets = (): Record<string, string> => {
        if (this.secrets) {
            return this.secrets;
        }
        this.secrets = {};
        try {
            const stored = JSON.parse(fs.readFileSync(this.file(SECRETS_FILE), 'utf8'));
            if (stored.encrypted && safeStorage.isEncryptionAvailable()) {
                this.secrets = JSON.parse(safeStorage.decryptString(Buffer.from(stored.data, 'base64')));
            } else if (!stored.encrypted) {
                this.secrets = JSON.parse(stored.data);
            }
        } catch (error: any) {
            if (error?.code !== 'ENOENT') {
                log.warn('Could not read stored credentials');
            }
        }
        return this.secrets!;
    };

    private saveSecrets = (secrets: Record<string, string>) => {
        this.secrets = secrets;
        const json = JSON.stringify(secrets);
        const encrypted = safeStorage.isEncryptionAvailable();
        if (!encrypted) {
            log.warn('No system keyring: model credentials are stored unencrypted, readable only by this user');
        }
        const data = encrypted ? safeStorage.encryptString(json).toString('base64') : json;
        fs.writeFileSync(this.file(SECRETS_FILE), JSON.stringify({encrypted, data}), {mode: 0o600});
    };
}

const settingsStore = new SettingsStore();
export default settingsStore;
