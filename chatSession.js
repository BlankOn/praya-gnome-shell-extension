/* chatSession.js
 *
 * A conversation with an AI model that can use tools: asks the model, calls the
 * tools it wants once the user agrees, and gives it the results until it has an
 * answer. It goes on while the chat is not on screen.
 *
 * What it talks to is passed in, and it deliberately has no `gi://…` imports,
 * so it can be unit tested with plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

// For one message of the user, in case the model keeps going
export const MAX_STEPS = 30;
// The limit of OpenAI
export const MAX_TOOLS = 128;

const STOPPED = 'Stopped by the user.';
const INSTEAD = 'The user did not allow this, and chose %s instead. Do not try it again. Its result:';
const TOOL_IMAGES = 'This is what the tool made, for you to look at. It is not a message of the user.';
const DENIED = 'The user did not allow this. Do not try it in another way; ask what they want instead.';

/** Something that can be stopped, as GJS has no AbortController. */
export class StopSignal {
    constructor() {
        this.stopped = false;
        this._callbacks = new Set();
    }

    /** @returns {Function} call this when it no longer matters */
    onStop(callback) {
        this._callbacks.add(callback);
        return () => this._callbacks.delete(callback);
    }

    stop() {
        if (this.stopped)
            return;
        this.stopped = true;
        for (let callback of this._callbacks)
            callback();
        this._callbacks.clear();
    }
}

export class ChatSession {
    /**
     * @param {object} o
     * @param {Function} o.ask - async ({messages, tools, system}, signal) to
     *   what parseResponse() returns
     * @param {Function} o.listTools - async () to {tools, errors}
     * @param {Function} o.callTool - async (id, name, arguments, signal) to
     *   {content, isError}
     * @param {Function} o.getSystem - () to the instructions, when it has tools
     * @param {Function} [o.getStamp] - () to the time now, for the model
     * @param {Function} [o.onWaiting] - called when the user has to agree
     * @param {Function} [o.onIdle] - called when it has answered a message
     * @param {object} [o.saved] - {items, history} of one to go on with
     * @param {Function} [o.isAutonomous] - whether tools run without asking
     */
    constructor({ ask, listTools, callTool, getSystem, getStamp, onWaiting, onIdle, saved, isAutonomous }) {
        this._ask = ask;
        this._listTools = listTools;
        this._callTool = callTool;
        this._getSystem = getSystem;
        this._getStamp = getStamp;
        this._onWaiting = onWaiting;
        this._onIdle = onIdle;
        this._isAutonomous = isAutonomous;
        // What is shown, each with a `type`: user, assistant, tool or error
        this.items = saved?.items ?? [];
        this.busy = false;
        this._history = saved?.history ?? [];
        this._allowed = new Set();
        this._shownErrors = new Set();
        this._signal = null;
        this._callNumber = 0;
        // Of the chat on screen: {onAdded, onChanged, onBusy}
        this.view = null;
    }

    _add(item) {
        this.items.push(item);
        this.view?.onAdded(item);
        return item;
    }

    _change(item, changes) {
        Object.assign(item, changes);
        this.view?.onChanged(item);
    }

    _setBusy(busy) {
        this.busy = busy;
        this.view?.onBusy(busy);
    }

    /**
     * @param {string} text
     * @param {string[]} [images] - the paths of images that go with it
     * @returns {Promise} that is done when the model has answered
     */
    async send(text, images = []) {
        if (this.busy)
            return;
        let signal = this._signal = new StopSignal();
        this._add({ type: 'user', text, ...images.length ? { images: [...images] } : {} });
        // The time goes with the message, where it stays as it is: in the
        // instructions it would change them from one request to the next
        let stamp = this._getStamp?.();
        this._history.push({
            role: 'user', content: stamp ? `[${stamp}]\n${text}` : text,
            ...images.length ? { images: [...images] } : {},
        });
        this._setBusy(true);
        try {
            await this._run(signal);
        } catch (e) {
            if (!signal.stopped)
                this._add({ type: 'error', text: e.message });
        }
        // Another one may be busy by now
        if (this._signal === signal) {
            this._signal = null;
            this._setBusy(false);
            this._onIdle?.();
        }
    }

    /** Show something that went wrong outside of the conversation. */
    report(text) {
        this._add({ type: 'error', text });
    }

    /** The messages for the model, for keeping. Not complete while it is busy. */
    get history() {
        return this._history;
    }

    async _run(signal) {
        let { tools, errors } = await this._listTools();
        if (signal.stopped)
            return;
        if (tools.length > MAX_TOOLS) {
            errors = [...errors, { server: 'MCP', message: `${tools.length} > ${MAX_TOOLS} tools` }];
            tools = tools.slice(0, MAX_TOOLS);
        }
        for (let { server, message } of errors) {
            let text = `${server}: ${message}`;
            // Not again with each message
            if (!this._shownErrors.has(text))
                this._add({ type: 'error', text });
            this._shownErrors.add(text);
        }

        for (let step = 0; step < MAX_STEPS; step++) {
            let { content, error, toolCalls, native } = await this._ask({
                messages: this._history,
                tools,
                system: tools.length ? this._getSystem() : '',
            }, signal);
            if (signal.stopped)
                return;
            if (error) {
                this._add({ type: 'error', text: error });
                return;
            }
            if (content)
                this._add({ type: 'assistant', text: content });
            if (!toolCalls) {
                this._history.push({ role: 'assistant', content });
                return;
            }
            this._history.push({ role: 'assistant', content, toolCalls, native });
            // Each call needs a result, or no model accepts the history again
            let images = [];
            for (let call of toolCalls) {
                let result = signal.stopped
                    ? { content: STOPPED, isError: true }
                    : await this._use(call, tools.find(t => t.name === call.name), signal, tools);
                this._history.push({
                    role: 'tool', id: call.id, content: result.content, isError: result.isError,
                });
                if (!result.isError && Array.isArray(result.images))
                    images.push(...result.images);
            }
            // What a tool made to be looked at (a screenshot): a result is only
            // text for some providers, so it comes as a message after them
            if (images.length)
                this._history.push({ role: 'user', content: TOOL_IMAGES, images });
            if (signal.stopped)
                return;
        }
        this._add({ type: 'error', text: `${MAX_STEPS} steps` });
    }

    async _use(call, tool, signal, tools = []) {
        let item = {
            type: 'tool', tool: tool ?? { name: call.name }, arguments: call.arguments ?? {},
            status: 'running', output: '',
        };
        if (!tool || !call.arguments) {
            let content = tool ? 'The arguments are not valid JSON.' : 'There is no such tool.';
            this._add({ ...item, status: 'failed', output: content });
            return { content, isError: true };
        }

        // What cannot be taken back (a mail that is sent) waits for the user
        // whatever the mode, and is never allowed for a whole chat
        let asks = tool.mustAsk ||
            (!tool.readOnly && !this._allowed.has(tool.name) && !this._isAutonomous?.());
        let name = tool.name;
        if (asks) {
            // What the user can have done instead, with the same arguments
            let other = tool.alternative && tools.find(t => t.name === tool.alternative);
            if (other)
                item.alternative = other;
            item.status = 'waiting';
            let answered = new Promise(resolve => (item.answer = resolve));
            let forget = signal.onStop(() => item.answer('stop'));
            this._add(item);
            this._onWaiting?.(item);
            let answer = await answered;
            forget();
            item.answer = null;
            if (answer === 'stop') {
                this._change(item, { status: 'stopped' });
                return { content: STOPPED, isError: true };
            }
            if (answer === 'alternative' && item.alternative) {
                name = item.alternative.name;
            } else if (answer !== 'once' && answer !== 'always') {
                this._change(item, { status: 'denied' });
                return { content: DENIED, isError: true };
            }
            if (answer === 'always' && !tool.alwaysAsk && !tool.mustAsk)
                this._allowed.add(tool.name);
            this._change(item, { status: 'running' });
        } else {
            this._add(item);
        }

        let result;
        try {
            result = await this._callTool(
                `${++this._callNumber}`, name, call.arguments, signal);
        } catch (e) {
            result = { content: e.message, isError: true };
        }
        if (name !== tool.name)
            result = { ...result, content: `${INSTEAD.replace('%s', () => name)}\n${result.content}` };
        this._change(item, {
            status: signal.stopped ? 'stopped' : result.isError ? 'failed' : 'done',
            output: result.content,
        });
        return result;
    }

    stop() {
        this._signal?.stop();
    }

    /** Stop for good. */
    destroy() {
        this.view = null;
        this._onWaiting = null;
        this._onIdle = null;
        this.stop();
    }
}
