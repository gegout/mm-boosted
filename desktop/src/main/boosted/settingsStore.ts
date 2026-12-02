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
