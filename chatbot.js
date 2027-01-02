/* chatbot.js
 *
 * The settings of the AI chat, and its requests to the AI provider
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';

import {
    MAX_IMAGE_BYTES, imageExtension, imageType, usedImages,
} from './chatImages.js';
import { chatKey } from './chatVoice.js';
import Soup from 'gi://Soup?version=3.0';

import { CHATBOT_SETTINGS_FILE, VERSION } from './constants.js';
import { _ } from './translations.js';
import { parseChats, removeChat, saveChat, serializeChats } from './chatHistory.js';
import {
    PROVIDERS,
    dropThinking,
    isChangedPromptError,
    resolveApiKey,
    resolveModel,
    resolveEndpoint,
    isConfigured as isChatbotConfigured,
    buildRequest,
    buildCliRequest,
    cliMcpConfig,
    cliImages, cliTools,
    parseCliCalls,
    parseCliResponse,
    PROTOCOL_CLAUDE_CODE,
    buildSearchRequest,
    parseResponse,
    parseSearchResponse,
    heardWrongScript,
    localeLanguage,
    parseTranscription,
    voiceLanguage,
    TRANSCRIBE_ENDPOINT,
    TRANSCRIBE_MODEL,
    TRANSCRIBE_PROVIDER,
    providerSearches,
    modelChoices,
    isCustomProvider,
    canTranscribe,
} from './chatbotEndpoint.js';

// Give up on a request after this many seconds, so an unreachable custom
// endpoint does not leave the typing indicator running forever.
// Replies come all at once, so a long one takes a while.
const REQUEST_TIMEOUT_SECONDS = 300;

// The MCP server that gives Claude Code the tools of the chat
const CHAT_TOOLS_SERVER = GLib.build_filenamev([
    GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]),
    'agents', 'praya-chat', 'praya-chat-tools.py']);

// A file that only the user can read
function writePrivate(path, text) {
    GLib.file_set_contents_full(path, new TextEncoder().encode(text),
        GLib.FileSetContentsFlags.NONE, 0o600);
}

// A folder made for one request, and the files in it
function removeFolder(folder) {
    try {
        let dir = GLib.Dir.open(folder, 0);
        let name;
        while ((name = dir.read_name()) !== null)
            GLib.unlink(GLib.build_filenamev([folder, name]));
        dir.close();
        GLib.rmdir(folder);
    } catch (_e) {
        // Left in the temporary folder
    }
}

/** @returns {string|null} the `claude` command: the shell may not have its folder in PATH */
export function findClaudeCode() {
    let found = GLib.find_program_in_path('claude');
    if (found)
        return found;
    for (let path of ['.local/bin/claude', '.claude/local/claude']) {
        path = GLib.build_filenamev([GLib.get_home_dir(), path]);
        if (GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE))
            return path;
    }
    return null;
}

// ChatbotSettings class for managing chatbot configuration
export class ChatbotSettings {
    constructor() {
        this._settings = {
            provider: 'anthropic',
            model: 'claude-sonnet-5-6',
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
            // Only the user may read it: it has the API keys
            file.replace_contents(contents, null, false,
                Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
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

    // What the AI may use. Nothing by default.
    get toolSources() {
        let tools = this._settings.tools;
        return ['web', 'terminal', 'gnome', 'calendar', 'contacts', 'mail', 'updates', 'mcp']
            .filter(source => tools?.[source] === true);
    }

    // What the AI could use, but is turned off: it tells the user so
    get toolSourcesOff() {
        let on = this.toolSources;
        return ['web', 'terminal', 'gnome', 'calendar', 'contacts', 'mail', 'updates']
            .filter(source => !on.includes(source));
    }

    // The models to choose from. None for a custom provider: its model is typed.
    get models() {
        return PROVIDERS[this._settings.provider]?.models ?? [];
    }

    // What the chat can switch to: {provider, providerName, models} of each
    // provider that is set up
    get choices() {
        return modelChoices(this._settings);
    }

    /** Choose another model, of this provider or of another one that is set up, and keep that. */
    chooseModel(model, provider = this._settings.provider) {
        // What the preferences changed meanwhile stays
        this._load();
        const choice = this.choices.find(other => other.provider === provider);
        if (!choice?.models.includes(model))
            return;
        this._settings.provider = provider;
        // That of a custom provider is kept with its address
        if (!isCustomProvider(provider))
            this._settings.model = model;
        this.save();
    }

    // The key that opens the chat: Super_R, Alt_R or Control_R
    get chatKey() {
        return chatKey(this._settings);
    }

    // The language spoken to the voice input, '' to have it guessed
    get voiceLanguage() {
        return voiceLanguage(this._settings);
    }

    // Whether the chat can be spoken to. Off by default: it needs a key of
    // OpenAI, which not everyone has.
    get voiceInput() {
        return this._settings.voiceInput === true && canTranscribe(this._settings);
    }

    // The key for the voice input, which is of OpenAI whatever the chat uses
    get voiceKey() {
        return resolveApiKey(this._settings, TRANSCRIBE_PROVIDER) || '';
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
        if (protocol === PROTOCOL_CLAUDE_CODE)
            return this._askClaudeCode(model, messages, {tools, system}, signal);
        if (!endpoint)
            return {content: null, error: 'Invalid endpoint URL'};

        let uri;
        try {
            uri = GLib.Uri.parse(endpoint, GLib.UriFlags.NONE);
        } catch (e) {
            return {content: null, error: `Invalid endpoint URL: ${e.message}`};
        }

        let send = async () => {
            // The images of the messages are files: read for the request
            let {headers, body} = buildRequest(
                protocol, model, apiKey, new ChatImages().resolve(messages), {tools, system});
            let {status, text} = await this._post(uri, headers, body, signal);
            return parseResponse(protocol, status, text, model);
        };
        try {
            let answer = await send();
            // The thoughts in the history were thought with other instructions
            // or tools than there are now: without them it goes on
            if (isChangedPromptError(answer.error) && !signal?.stopped && dropThinking(messages))
                answer = await send();
            return answer;
        } catch (e) {
            return {content: null, error: e.message};
        }
    }

    // The `claude` command of the user answers, with the sign-in it has.
    // Praya never sees that sign-in.
    async _askClaudeCode(model, messages, options, signal) {
        let program = findClaudeCode();
        if (!program)
            return {content: null, error: 'Claude Code was not found'};

        let proc;
        let timeout = 0;
        let forget = () => {};
        let clean = () => {};
        try {
            // Claude Code only uses tools it has as functions: a server that
            // lists those of the chat, and writes down which it calls
            let work = null;
            let callsFile = null;
            let mcpConfig = '';
            // It also shows the images of the chat: the command line takes none
            let images = cliImages(messages);
            if (options.tools?.length || images.length) {
                work = GLib.dir_make_tmp('praya-chat-XXXXXX');
                clean = () => removeFolder(work);
                let toolsFile = GLib.build_filenamev([work, 'tools.json']);
                let imagesFile = GLib.build_filenamev([work, 'images.json']);
                callsFile = GLib.build_filenamev([work, 'calls.jsonl']);
                mcpConfig = GLib.build_filenamev([work, 'mcp.json']);
                writePrivate(toolsFile, JSON.stringify(cliTools(options.tools ?? [])));
                writePrivate(imagesFile, JSON.stringify(images));
                writePrivate(mcpConfig, JSON.stringify(cliMcpConfig(
                    CHAT_TOOLS_SERVER, toolsFile, callsFile, images.length ? imagesFile : '')));
            }
            let {args, input} = buildCliRequest(model, messages, {...options, mcpConfig});
            let launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE |
                    Gio.SubprocessFlags.STDERR_PIPE,
            });
            // So that the hook of Praya does not show it among the agents
            launcher.setenv('PRAYA_CHAT', '1', true);
            // A folder of its own: no project, so none of its instructions
            let folder = GLib.build_filenamev([GLib.get_user_cache_dir(), 'praya', 'claude-code']);
            GLib.mkdir_with_parents(folder, 0o700);
            launcher.set_cwd(folder);
            proc = launcher.spawnv([program, ...args]);

            forget = signal?.onStop(() => proc.force_exit()) ?? (() => {});
            timeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, REQUEST_TIMEOUT_SECONDS, () => {
                timeout = 0;
                proc.force_exit();
                return GLib.SOURCE_REMOVE;
            });
            let [stdout, stderr] = await new Promise((resolve, reject) => {
                proc.communicate_utf8_async(input, null, (p, result) => {
                    try {
                        let [, out, err] = p.communicate_utf8_finish(result);
                        resolve([out, err]);
                    } catch (e) {
                        reject(e);
                    }
                });
            });
            let calls = [];
            if (callsFile && GLib.file_test(callsFile, GLib.FileTest.EXISTS)) {
                let [, bytes] = GLib.file_get_contents(callsFile);
                calls = parseCliCalls(new TextDecoder().decode(bytes));
            }
            return parseCliResponse(proc.get_successful(), stdout ?? '', stderr ?? '', model, calls);
        } catch (e) {
            return {content: null, error: e.message};
        } finally {
            forget();
            clean();
            if (timeout)
                GLib.source_remove(timeout);
        }
    }

    /** Whether search() can be used with the provider that is set. */
    get searches() {
        return providerSearches(this._settings.provider) && !!this._settings.endpoint;
    }

    /**
     * Search the internet with the provider's own search.
     *
     * @param {string} query
     * @param {StopSignal} signal
     * @returns {Promise<object>} {content, error}
     */
    async search(query, signal) {
        let {protocol, endpoint, effectiveModel: model, apiKey} = this._settings;
        try {
            let uri = GLib.Uri.parse(endpoint, GLib.UriFlags.NONE);
            let {headers, body} = buildSearchRequest(protocol, model, apiKey, query);
            let {status, text} = await this._post(uri, headers, body, signal);
            return parseSearchResponse(protocol, status, text);
        } catch (e) {
            return {content: null, error: e.message};
        }
    }

    /**
     * What was said in a recording, as text.
     *
     * @param {string} path - of a WAV file
     * @param {string} [prompt] - words that tell what to expect
     * @param {StopSignal} [signal]
     * @returns {Promise<object>} {text, error}
     */
    async transcribe(path, prompt = '', signal = null) {
        let key = this._settings.voiceKey;
        if (!key)
            return {text: null, error: 'The voice input needs the API key of OpenAI'};
        try {
            let [, bytes] = Gio.File.new_for_path(path).load_contents(null);
            let ask = async language => {
                let multipart = Soup.Multipart.new(Soup.FORM_MIME_TYPE_MULTIPART);
                multipart.append_form_string('model', TRANSCRIBE_MODEL);
                if (language)
                    multipart.append_form_string('language', language);
                if (prompt)
                    multipart.append_form_string('prompt', prompt);
                multipart.append_form_file('file', 'voice.wav', 'audio/wav', new GLib.Bytes(bytes));
                let message = Soup.Message.new_from_multipart(TRANSCRIBE_ENDPOINT, multipart);
                message.request_headers.append('Authorization', `Bearer ${key}`);
                let {status, text} = await this._send(message, signal);
                return parseTranscription(status, text);
            };
            let language = this._settings.voiceLanguage;
            let heard = await ask(language);
            // Guessed a language of other letters: once more, in that of the
            // desktop
            let desktop = localeLanguage(GLib.get_language_names());
            if (!language && heard.text && heardWrongScript(heard.text, desktop))
                heard = await ask(desktop);
            return heard;
        } catch (e) {
            return {text: null, error: e.message};
        }
    }

    // Returns {status, text}. Throws when there is no answer.
    _post(uri, headers, body, signal) {
        let message = new Soup.Message({method: 'POST', uri});
        for (let [name, value] of headers)
            message.request_headers.append(name, value);
        message.set_request_body_from_bytes('application/json',
            new GLib.Bytes(new TextEncoder().encode(body)));
        return this._send(message, signal);
    }

    async _send(message, signal) {

        let cancellable = new Gio.Cancellable();
        let forget = signal?.onStop(() => cancellable.cancel()) ?? (() => {});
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
            // Not get_status(): that fails for a status libsoup has no name
            // for, as 429 (too many requests)
            return {status: message.status_code, text};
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
        // Its images are of no use any more
        new ChatImages().prune(this._chats);
    }

    /** Remove all of them. */
    clear() {
        this._chats = [];
        this._write();
        new ChatImages().prune(this._chats);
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

// The longest side of an image that was too big, when made smaller
const SHRUNK_SIDE = 2000;
// Of an image from the internet
const MAX_DOWNLOAD_BYTES = 12 * 1024 * 1024;
// Not yet in a kept chat: it may still be on its way into one
const PRUNE_AFTER_SECONDS = 24 * 60 * 60;

/**
 * The images of the chats: those the user gave, as files that only the user
 * can read, and those shown from the internet.
 */
export class ChatImages {
    constructor() {
        this._dir = GLib.build_filenamev([GLib.get_user_state_dir(), 'praya', 'chat-images']);
        this._cache = GLib.build_filenamev([GLib.get_user_cache_dir(), 'praya', 'chat-images']);
    }

    _write(dir, data, type) {
        GLib.mkdir_with_parents(dir, 0o700);
        let name = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, new GLib.Bytes(data));
        let path = GLib.build_filenamev([dir, `${name}.${imageExtension(type)}`]);
        Gio.File.new_for_path(path).replace_contents(data, null, false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        return path;
    }

    // As a kind the providers take, and not too big for them
    _fit(data, type) {
        if (imageExtension(type) && data.length <= MAX_IMAGE_BYTES)
            return {data, type};
        let loader = new GdkPixbuf.PixbufLoader();
        loader.write(data);
        loader.close();
        let pixbuf = loader.get_pixbuf();
        if (!pixbuf)
            throw new Error('Not an image');
        let scale = Math.min(1, SHRUNK_SIDE / Math.max(pixbuf.get_width(), pixbuf.get_height()));
        if (data.length > MAX_IMAGE_BYTES && scale < 1) {
            pixbuf = pixbuf.scale_simple(Math.round(pixbuf.get_width() * scale),
                Math.round(pixbuf.get_height() * scale), GdkPixbuf.InterpType.BILINEAR);
        }
        // A photo is small as JPEG, which has nothing to see through
        let jpeg = data.length > MAX_IMAGE_BYTES && !pixbuf.get_has_alpha();
        let [, buffer] = jpeg
            ? pixbuf.save_to_bufferv('jpeg', ['quality'], ['85'])
            : pixbuf.save_to_bufferv('png', [], []);
        if (buffer.length > MAX_IMAGE_BYTES)
            throw new Error('The image is too big');
        return {data: buffer, type: jpeg ? 'image/jpeg' : 'image/png'};
    }

    /**
     * Keep an image that the user gave.
     *
     * @param {Uint8Array} data
     * @param {string} type - as image/png
     * @returns {string} the path of its file
     */
    save(data, type) {
        let fit = this._fit(data, type);
        return this._write(this._dir, fit.data, fit.type);
    }

    /** Keep a copy of an image that is a file. */
    copy(path) {
        let [, data] = Gio.File.new_for_path(path).load_contents(null);
        return this.save(data, imageType(path));
    }

    /** @returns {?object} {type, data}, data in base64, or null when it is gone */
    read(path) {
        try {
            let type = imageType(path);
            let [, data] = Gio.File.new_for_path(path).load_contents(null);
            return type && data.length <= MAX_IMAGE_BYTES ? {type, data: GLib.base64_encode(data)} : null;
        } catch (e) {
            return null;
        }
    }

    /** The messages with their images read, for a request. */
    resolve(messages) {
        return (messages ?? []).map(message => (Array.isArray(message.images)
            ? {...message, images: message.images.map(path => this.read(path)).filter(Boolean)}
            : message));
    }

    /** @returns {?object} {width, height} of an image file, or null */
    size(path) {
        try {
            let [format, width, height] = GdkPixbuf.Pixbuf.get_file_info(path);
            return format && width > 0 && height > 0 ? {width, height} : null;
        } catch (e) {
            return null;
        }
    }

    /** Remove the images that no kept chat uses. */
    prune(chats) {
        let used = usedImages(chats);
        let now = GLib.get_real_time() / 1000000;
        for (let dir of [this._dir, this._cache]) {
            try {
                let files = Gio.File.new_for_path(dir).enumerate_children(
                    'standard::name,time::modified', Gio.FileQueryInfoFlags.NONE, null);
                let info;
                while ((info = files.next_file(null))) {
                    let path = GLib.build_filenamev([dir, info.get_name()]);
                    let age = now - info.get_attribute_uint64('time::modified');
                    if (!used.has(path) && age > PRUNE_AFTER_SECONDS)
                        Gio.File.new_for_path(path).delete(null);
                }
            } catch (e) {
                // No images yet
            }
        }
    }

    /**
     * Fetch an image from the internet, to show it.
     *
     * @param {string} url - http or https
     * @returns {Promise<string>} the path of its file
     */
    async download(url) {
        if (!/^https?:\/\//.test(url))
            throw new Error('Not an address on the internet');
        // Named: some servers (Wikimedia) refuse a client without a name
        let session = new Soup.Session({
            timeout: REQUEST_TIMEOUT_SECONDS,
            user_agent: `Praya/${VERSION}`,
        });
        let message = Soup.Message.new('GET', url);
        if (!message)
            throw new Error('Not an address');
        let bytes = await new Promise((resolve, reject) => {
            session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, null, (source, result) => {
                try {
                    resolve(source.send_and_read_finish(result));
                } catch (e) {
                    reject(e);
                }
            });
        });
        if (message.status_code === 404 || message.status_code === 410)
            throw new Error(_('Image not found'));
        if (message.status_code !== 200)
            throw new Error(`HTTP ${message.status_code}`);
        let data = bytes.get_data() ?? new Uint8Array();
        if (data.length === 0 || data.length > MAX_DOWNLOAD_BYTES)
            throw new Error('The image is too big');
        // Whatever it says it is: only what reads as an image is kept
        let loader = new GdkPixbuf.PixbufLoader();
        loader.write(data);
        loader.close();
        let pixbuf = loader.get_pixbuf();
        if (!pixbuf)
            throw new Error('Not an image');
        let [, buffer] = pixbuf.save_to_bufferv('png', [], []);
        return this._write(this._cache, buffer, 'image/png');
    }
}
