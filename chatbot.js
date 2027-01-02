/* chatbot.js
 *
 * The settings of the AI chat, and its requests to the AI provider
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup?version=3.0';

import { CHATBOT_SETTINGS_FILE } from './constants.js';
import { parseChats, removeChat, saveChat, serializeChats } from './chatHistory.js';
import {
    PROVIDERS,
    resolveApiKey,
    resolveModel,
    resolveEndpoint,
    isConfigured as isChatbotConfigured,
    buildRequest,
    parseResponse,
} from './chatbotEndpoint.js';

// Give up on a request after this many seconds, so an unreachable custom
// endpoint does not leave the typing indicator running forever.
// Replies come all at once, so a long one takes a while.
const REQUEST_TIMEOUT_SECONDS = 300;

// ChatbotSettings class for managing chatbot configuration
export class ChatbotSettings {
    constructor() {
        this._settings = {
            provider: 'anthropic',
            model: 'claude-sonnet-4-20250514',
            apiKeys: {}
        };
        this._load();
    }

    _load() {
        try {
            let file = Gio.File.new_for_path(CHATBOT_SETTINGS_FILE);
            if (file.query_exists(null)) {
                let [success, contents] = file.load_contents(null);
                if (success) {
                    let decoder = new TextDecoder('utf-8');
                    let json = decoder.decode(contents);
                    let parsed = JSON.parse(json);
                    this._settings = {...this._settings, ...parsed};
                }
            }
        } catch (e) {
            log(`Praya: Error loading chatbot settings: ${e.message}`);
        }
    }

    save() {
        try {
            let file = Gio.File.new_for_path(CHATBOT_SETTINGS_FILE);
            let parent = file.get_parent();
            if (!parent.query_exists(null)) {
                parent.make_directory_with_parents(null);
            }
            let json = JSON.stringify(this._settings);
            let encoder = new TextEncoder();
            let contents = encoder.encode(json);
            file.replace_contents(contents, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } catch (e) {
            log(`Praya: Error saving chatbot settings: ${e.message}`);
        }
    }

    get provider() { return this._settings.provider; }
    set provider(value) { this._settings.provider = value; }

    get model() { return this._settings.model; }
    set model(value) { this._settings.model = value; }

    // API keys are stored per provider (see resolveApiKey for the legacy
    // single-key fallback).
    get apiKey() {
        return resolveApiKey(this._settings, this._settings.provider);
    }

    set apiKey(value) {
        if (!this._settings.apiKeys || typeof this._settings.apiKeys !== 'object')
            this._settings.apiKeys = {};
        this._settings.apiKeys[this._settings.provider] = value;
    }

    get protocol() {
        return PROVIDERS[this._settings.provider]?.protocol || null;
    }

    // The request URL: fixed for built-in providers, built from the
    // user-supplied base URL for custom ones. null when it cannot be used.
    get endpoint() {
        return resolveEndpoint(this._settings, this._settings.provider);
    }

    // The model actually requested. Custom providers keep their own model.
    get effectiveModel() {
        return resolveModel(this._settings, this._settings.provider);
    }

    get providerName() {
        return PROVIDERS[this._settings.provider]?.name ?? '';
    }

    // What the AI may use: 'terminal', 'gnome' and 'mcp'. Nothing by default.
    get toolSources() {
        let tools = this._settings.tools;
        return ['terminal', 'gnome', 'mcp'].filter(source => tools?.[source] === true);
    }

    // Whether tools run without asking the user first
    get autonomous() {
        return this._settings.autonomous === true;
    }

    isConfigured() {
        return isChatbotConfigured(this._settings, this._settings.provider);
    }

    reload() {
        this._load();
    }
}

// ChatbotAPI class for making API calls
export class ChatbotAPI {
    constructor(settings) {
        this._settings = settings;
        this._session = new Soup.Session({timeout: REQUEST_TIMEOUT_SECONDS});
    }

    /**
     * @param {object} request - {messages, tools, system} for buildRequest()
     * @param {StopSignal} signal - to give up on it
     * @returns {Promise<object>} what parseResponse() returns
     */
    async ask({messages, tools, system}, signal) {
        let {protocol, endpoint, effectiveModel: model, apiKey} = this._settings;
        if (!protocol)
            return {content: null, error: 'Invalid provider'};
        if (!endpoint)
            return {content: null, error: 'Invalid endpoint URL'};

        let uri;
        try {
            uri = GLib.Uri.parse(endpoint, GLib.UriFlags.NONE);
        } catch (e) {
            return {content: null, error: `Invalid endpoint URL: ${e.message}`};
        }

        let message = new Soup.Message({method: 'POST', uri});
        let {headers, body} = buildRequest(protocol, model, apiKey, messages, {tools, system});
        for (let [name, value] of headers)
            message.request_headers.append(name, value);
        message.set_request_body_from_bytes('application/json',
            new GLib.Bytes(new TextEncoder().encode(body)));

        let cancellable = new Gio.Cancellable();
        let forget = signal.onStop(() => cancellable.cancel());
        try {
            let bytes = await new Promise((resolve, reject) => {
                this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable,
                    (session, result) => {
                        try {
                            resolve(session.send_and_read_finish(result));
                        } catch (e) {
                            reject(e);
                        }
                    });
            });
            let text = new TextDecoder('utf-8').decode(bytes.get_data() ?? new Uint8Array());
            return parseResponse(protocol, message.get_status(), text, model);
        } catch (e) {
            return {content: null, error: e.message};
        } finally {
            forget();
        }
    }
}

/**
 * The past conversations, in ~/.local/state/praya/chats.json. Only the user
 * can read that file: it has what the tools gave.
 */
export class ChatHistoryFile {
    constructor() {
        this._file = Gio.File.new_for_path(GLib.build_filenamev(
            [GLib.get_user_state_dir(), 'praya', 'chats.json']));
        this._chats = null;
    }

    /** The newest first. */
    get chats() {
        if (!this._chats) {
            try {
                let [, bytes] = this._file.load_contents(null);
                this._chats = parseChats(new TextDecoder().decode(bytes));
            } catch (e) {
                this._chats = [];
            }
        }
        return this._chats;
    }

    get(id) {
        return this.chats.find(chat => chat.id === id) ?? null;
    }

    save(chat) {
        this._chats = saveChat(this.chats, chat);
        this._write();
    }

    remove(id) {
        this._chats = removeChat(this.chats, id);
        this._write();
    }

    _write() {
        // One at a time, and the last one wins
        if (this._writing) {
            this._again = true;
            return;
        }
        try {
            GLib.mkdir_with_parents(this._file.get_parent().get_path(), 0o700);
            let bytes = new GLib.Bytes(new TextEncoder().encode(serializeChats(this._chats)));
            this._writing = true;
            this._file.replace_contents_bytes_async(bytes, null, false,
                Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null,
                (file, result) => {
                    this._writing = false;
                    try {
                        file.replace_contents_finish(result);
                    } catch (e) {
                        console.warn(`Praya: could not save the chats: ${e.message}`);
                    }
                    if (this._again) {
                        this._again = false;
                        this._write();
                    }
                });
        } catch (e) {
            this._writing = false;
            console.warn(`Praya: could not save the chats: ${e.message}`);
        }
    }
}
