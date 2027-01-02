/* chatView.js
 *
 * What is in the AI chat: the conversation, the tools that were used, and the
 * box to type in. The conversation itself is a ChatSession (chatSession.js),
 * which goes on without this.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import { Spinner } from 'resource:///org/gnome/shell/ui/animation.js';

import { parseMarkdown, revealHidden } from './chatMarkdown.js';
import { enableTouchScroll, lockHorizontalScroll } from './touch-helper.js';
import { _ } from './translations.js';

const MAX_COLUMN = 1200;
const SIDE_MARGIN = 32;
// What is shown of the output of a tool; the model gets more
const MAX_OUTPUT = 4000;
// A click meant for something else must not allow a command that just appeared
const ANSWER_DELAY_MS = 500;

const STATUS_ICONS = {
    done: 'object-select-symbolic',
    failed: 'dialog-error-symbolic',
    denied: 'action-unavailable-symbolic',
    stopped: 'media-playback-stop-symbolic',
};

function getScale() {
    return St.ThemeContext.get_for_stage(global.stage).scale_factor;
}

/** What a tool is called in the chat. */
function toolTitle(tool) {
    if (tool.source === 'terminal')
        return _('Terminal');
    if (tool.source === 'mcp')
        return `${tool.server}: ${tool.title}`;
    let name = tool.name.replace(/^gnome_/, '').replaceAll('_', ' ');
    return name.charAt(0).toUpperCase() + name.slice(1);
}

/** What it is going to do, in full. */
function toolDetails({ tool, arguments: args }) {
    if (tool.source !== 'terminal') {
        return Object.entries(args).map(([key, value]) =>
            `${key}: ${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}`).join('\n');
    }
    let { command, directory, ...others } = args;
    return [
        ...directory ? [`cd ${directory}`] : [],
        command,
        ...Object.entries(others).map(([key, value]) => `# ${key}: ${JSON.stringify(value)}`),
    ].join('\n');
}

const MessageText = GObject.registerClass(
class PrayaMessageText extends St.Label {
    _init({ text, markup, links = [], style_class }) {
        super._init({ style_class, x_expand: true, reactive: true });
        this._links = links;
        const { clutter_text: clutterText } = this;
        if (markup === undefined)
            clutterText.set_text(text);
        else
            clutterText.set_markup(markup);
        clutterText.set({
            line_wrap: true,
            line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.NONE,
            selectable: true,
            reactive: true,
        });
        if (links.length > 0) {
            // Seen on its way to the text, which selects with the pointer
            this.connect('captured-event', (_actor, event) => {
                this._onEvent(event);
                return Clutter.EVENT_PROPAGATE;
            });
        }
    }

    _onEvent(event) {
        const type = event.type();
        if (type === Clutter.EventType.BUTTON_PRESS && event.get_button() === 1) {
            this._pressed = this._linkAt(event);
        } else if (type === Clutter.EventType.BUTTON_RELEASE) {
            const url = this._linkAt(event);
            if (url && url === this._pressed)
                openLink(url);
            this._pressed = null;
        }
    }

    _linkAt(event) {
        const [ok, x, y] = this.clutter_text.transform_stage_point(...event.get_coords());
        if (!ok)
            return null;
        for (const { start, end, url } of this._links) {
            for (let i = start; i < end; i++) {
                const [, left, top, height] = this.clutter_text.position_to_coords(i);
                const [, right, nextTop] = this.clutter_text.position_to_coords(i + 1);
                if (y >= top && y < top + height && x >= left && (x < right || nextTop > top))
                    return url;
            }
        }
        return null;
    }
});

function openLink(url) {
    try {
        Gio.AppInfo.launch_default_for_uri(url, global.create_app_launch_context(0, -1));
    } catch (e) {
        log(`Praya: could not open a link: ${e.message}`);
    }
}

// One child of a fixed width, in the middle. A box would ask how tall it is at
// its own width, which is wider: text wraps less there, so the answer is too
// small and the end of the chat is cut off.
const CentredLayout = GObject.registerClass(
class PrayaCentredLayout extends Clutter.LayoutManager {
    _init(width) {
        super._init();
        this._width = width;
    }

    vfunc_get_preferred_width() {
        return [0, this._width];
    }

    vfunc_get_preferred_height(container) {
        const child = container.get_first_child();
        return child ? child.get_preferred_height(this._width) : [0, 0];
    }

    vfunc_allocate(container, box) {
        const child = container.get_first_child();
        if (!child)
            return;
        const width = Math.min(this._width, box.get_width());
        const x = box.x1 + Math.floor((box.get_width() - width) / 2);
        child.allocate(new Clutter.ActorBox({ x1: x, y1: box.y1, x2: x + width, y2: box.y2 }));
    }
});

function column(props) {
    return new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
        ...props,
    });
}

export const ChatView = GObject.registerClass(
class PrayaChatView extends St.BoxLayout {
    /**
     * @param {object} o
     * @param {ChatSession} o.session
     * @param {ChatbotSettings} o.settings
     * @param {number} o.width
     * @param {number} o.height
     * @param {Function} o.onClose - to end the conversation
     * @param {Function} o.onNew - to start another one
     * @param {object} o.history - of the past ones: {list(), open(id), remove(id)}
     */
    _init({ session, settings, width, height, onClose, onNew, history }) {
        super._init({
            style_class: 'praya-chat',
            orientation: Clutter.Orientation.VERTICAL,
            width,
            height,
        });
        this._session = session;
        this._history = history;
        this._rows = new Map();
        const scale = getScale();
        this._columnWidth = Math.min(MAX_COLUMN * scale, width - 2 * SIDE_MARGIN * scale);

        this.add_child(this._createHeader(onClose, onNew));

        this._scrollView = new St.ScrollView({
            style_class: 'praya-chat-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
            clip_to_allocation: true,
        });
        lockHorizontalScroll(this._scrollView);
        enableTouchScroll(this._scrollView);
        this._messages = column({ style_class: 'praya-chat-messages' });
        const centre = new St.Viewport({
            layout_manager: new CentredLayout(this._columnWidth),
            x_expand: true,
        });
        centre.add_child(this._messages);
        this._scrollView.set_child(centre);
        this.add_child(this._scrollView);

        this._input = this._createInput(settings);
        this.add_child(this._input);

        // Stays at the end while things are added there, unless the user
        // scrolled up to read
        this._atEnd = true;
        const { vadjustment } = this._scrollView;
        vadjustment.connectObject(
            'changed', () => {
                if (!this._atEnd)
                    return;
                this._following = true;
                vadjustment.value = vadjustment.upper - vadjustment.page_size;
                this._following = false;
            },
            'notify::value', () => {
                // Only the user decides whether it stays at the end
                if (this._following)
                    return;
                this._atEnd = vadjustment.value >=
                    vadjustment.upper - vadjustment.page_size - 8 * scale;
            }, this);

        session.items.forEach(item => this._addRow(item));
        session.view = {
            onAdded: item => this._addRow(item),
            onChanged: item => this._updateRow(item),
            onBusy: () => this._updateBusy(),
        };
        this._updateBusy();
        this.connect('destroy', () => this._onDestroy());
    }

    _onDestroy() {
        this._session.draft = this._entry.get_text();
        this._session.view = null;
        this._scrollView.vadjustment.disconnectObject(this);
        if (this._thinkingId)
            GLib.source_remove(this._thinkingId);
        this._thinkingId = 0;
    }

    focusInput() {
        if (this._historyView)
            this._historyButton.grab_key_focus();
        else
            this._entry.grab_key_focus();
    }

    _createHeader(onClose, onNew) {
        const header = new St.BoxLayout({ style_class: 'praya-chat-header', x_expand: true });
        header.add_child(new St.Label({
            text: _('Artificial Intelligence'),
            style_class: 'praya-chat-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const button = (icon, name, action) => {
            const it = new St.Button({
                style_class: 'praya-chat-close',
                child: new St.Icon({ icon_name: icon, style_class: 'praya-chat-icon' }),
                accessible_name: name,
                can_focus: true,
            });
            it.connect('clicked', action);
            header.add_child(it);
            return it;
        };
        button('list-add-symbolic', _('New chat'), () => onNew());
        this._historyButton = button('document-open-recent-symbolic', _('Past chats'),
            () => this._showHistory(!this._historyView));
        button('window-close-symbolic', _('Close'), () => onClose());
        return header;
    }

    // ------------------------------------------------------------------
    // The past conversations, in the place of this one
    // ------------------------------------------------------------------
    _showHistory(show) {
        this._historyView?.destroy();
        this._historyView = null;
        this._scrollView.visible = !show;
        this._input.visible = !show;
        if (show) {
            this._historyView = new St.ScrollView({
                style_class: 'praya-chat-scroll',
                hscrollbar_policy: St.PolicyType.NEVER,
                vscrollbar_policy: St.PolicyType.AUTOMATIC,
                overlay_scrollbars: true,
                x_expand: true,
                y_expand: true,
                clip_to_allocation: true,
            });
            lockHorizontalScroll(this._historyView);
            enableTouchScroll(this._historyView);
            const list = column({ style_class: 'praya-chat-history' });
            const centre = new St.Viewport({
                layout_manager: new CentredLayout(this._columnWidth),
                x_expand: true,
            });
            centre.add_child(list);
            this._historyView.set_child(centre);
            this.insert_child_above(this._historyView, this._scrollView);
            this._fillHistory(list);
        }
        this.focusInput();
    }

    _fillHistory(list) {
        list.destroy_all_children();
        const chats = this._history.list();
        if (chats.length === 0) {
            list.add_child(new St.Label({
                text: _('No past chats'), style_class: 'praya-chat-thinking',
            }));
            return;
        }
        for (const chat of chats) {
            const row = new St.BoxLayout({ style_class: 'praya-chat-history-row', x_expand: true });
            const line = new St.BoxLayout({ style_class: 'praya-chat-tool-line', x_expand: true });
            const title = new St.Label({
                text: chat.title, style_class: 'praya-chat-text', x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            line.add_child(title);
            const when = GLib.DateTime.new_from_unix_local(chat.updated ?? 0);
            line.add_child(new St.Label({
                text: when?.format('%e %b %H:%M').trim() ?? '', style_class: 'praya-chat-model',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const open = new St.Button({
                // Not 'praya-chat-tool': its negative margin breaks the width here
                style_class: 'praya-chat-history-item', child: line, x_expand: true, can_focus: true,
            });
            open.connect('clicked', () => this._history.open(chat.id));
            row.add_child(open);
            const remove = new St.Button({
                style_class: 'praya-chat-close',
                child: new St.Icon({ icon_name: 'user-trash-symbolic', style_class: 'praya-chat-icon' }),
                accessible_name: _('Remove'),
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            remove.connect('clicked', () => {
                // May put another conversation in the place of this view
                if (this._history.remove(chat.id))
                    this._fillHistory(list);
            });
            row.add_child(remove);
            list.add_child(row);
        }
    }

    _createInput(settings) {
        const box = column({ style_class: 'praya-chat-input', reactive: true });
        box.connect('button-press-event', () => {
            this.focusInput();
            return Clutter.EVENT_PROPAGATE;
        });

        this._entry = new St.Entry({
            style_class: 'praya-chat-entry',
            hint_text: _('Ask anything...'),
            text: this._session.draft ?? '',
            can_focus: true,
            x_expand: true,
        });
        const { clutter_text: text } = this._entry;
        text.set({
            single_line_mode: false,
            line_wrap: true,
            line_wrap_mode: Pango.WrapMode.WORD_CHAR,
        });
        // Captured on the way to the ClutterText: since GNOME 51 it acts on
        // Enter itself, before 'key-press-event' is emitted.
        this._entry.connect('captured-event', (_actor, event) => {
            if (event.type() !== Clutter.EventType.KEY_PRESS || text.has_preedit())
                return Clutter.EVENT_PROPAGATE;
            const symbol = event.get_key_symbol();
            const shift = (event.get_state() & Clutter.ModifierType.SHIFT_MASK) !== 0;
            if ((symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) && !shift) {
                this._send();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        box.add_child(this._entry);

        const bar = new St.BoxLayout({ style_class: 'praya-chat-bar', x_expand: true });
        bar.add_child(new St.Label({
            text: settings.providerName,
            style_class: 'praya-chat-provider',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        bar.add_child(new St.Label({
            text: settings.effectiveModel,
            style_class: 'praya-chat-model',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        if (settings.autonomous && settings.toolSources.length > 0) {
            bar.add_child(new St.Label({
                text: _('Autonomous'),
                style_class: 'praya-chat-autonomous',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        // Off until turned on in the preferences
        if (settings.toolSources.length === 0) {
            bar.add_child(new St.Label({
                text: _('Tools are off'),
                style_class: 'praya-chat-model',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        this._sendButton = new St.Button({
            style_class: 'praya-chat-send',
            child: new St.Icon({ icon_name: 'go-up-symbolic', style_class: 'praya-chat-icon' }),
            can_focus: true,
        });
        this._sendButton.connect('clicked', () => {
            if (this._session.busy)
                this._session.stop();
            else
                this._send();
            this.focusInput();
        });
        bar.add_child(this._sendButton);
        box.add_child(bar);
        // Its height is that of the text wrapped at the width of the column,
        // not at the width of the window
        const centre = new St.Widget({
            layout_manager: new CentredLayout(this._columnWidth),
            x_expand: true,
        });
        centre.add_child(box);
        return centre;
    }

    _send() {
        const text = this._entry.get_text().trim();
        if (!text || this._session.busy)
            return;
        this._entry.set_text('');
        this._atEnd = true;
        this._session.send(text).catch(logError);
    }

    _updateBusy() {
        const { busy, items } = this._session;
        this._sendButton.child.icon_name = busy
            ? 'media-playback-stop-symbolic' : 'go-up-symbolic';
        this._sendButton.accessible_name = busy ? _('Stop') : _('Send');

        // A tool shows by itself that it is busy
        const last = items.at(-1);
        const thinking = busy &&
            !(last?.type === 'tool' && ['waiting', 'running'].includes(last.status));
        this._thinking?.destroy();
        this._thinking = null;
        if (this._thinkingId)
            GLib.source_remove(this._thinkingId);
        this._thinkingId = 0;
        if (!thinking)
            return;
        let dots = 1;
        this._thinking = new St.Label({
            text: `${_('Thinking')}.`, style_class: 'praya-chat-thinking',
        });
        this._messages.add_child(this._thinking);
        this._thinkingId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            dots = dots % 3 + 1;
            this._thinking.text = `${_('Thinking')}${'.'.repeat(dots)}`;
            return GLib.SOURCE_CONTINUE;
        });
    }

    // ------------------------------------------------------------------
    // The conversation
    // ------------------------------------------------------------------
    _addRow(item) {
        const row = column({ style_class: 'praya-chat-row' });
        this._rows.set(item, row);
        this._messages.add_child(row);
        this._updateRow(item);
    }

    _updateRow(item) {
        const row = this._rows.get(item);
        if (!row)
            return;
        row.destroy_all_children();
        if (item.type === 'user')
            this._fillUser(row, item);
        else if (item.type === 'assistant')
            this._fillAssistant(row, item);
        else if (item.type === 'error')
            this._fillError(row, item);
        else if (item.status === 'waiting')
            this._fillQuestion(row, item);
        else
            this._fillTool(row, item);
        this._updateBusy();
    }

    _fillUser(row, { text }) {
        const bubble = new St.Bin({
            style_class: 'praya-chat-user',
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
            child: new MessageText({ text, style_class: 'praya-chat-text' }),
        });
        const indent = new St.Bin({
            style_class: 'praya-chat-user-row', x_expand: true, child: bubble,
        });
        row.add_child(indent);
    }

    _fillAssistant(row, { text }) {
        for (const block of parseMarkdown(text)) {
            row.add_child(block.type === 'code'
                ? new MessageText({ text: block.text, style_class: 'praya-chat-code' })
                : new MessageText({
                    markup: block.markup, links: block.links, style_class: 'praya-chat-text',
                }));
        }
        const copy = new St.Button({
            style_class: 'praya-chat-copy',
            child: new St.Icon({ icon_name: 'edit-copy-symbolic', style_class: 'praya-chat-icon' }),
            accessible_name: _('Copy'),
            x_align: Clutter.ActorAlign.START,
            can_focus: true,
        });
        copy.connect('clicked', () => {
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
            copy.child.icon_name = 'object-select-symbolic';
        });
        row.add_child(copy);
    }

    _fillError(row, { text }) {
        const box = new St.BoxLayout({ style_class: 'praya-chat-error', x_expand: true });
        box.add_child(new St.Icon({
            icon_name: 'dialog-error-symbolic', style_class: 'praya-chat-icon',
            y_align: Clutter.ActorAlign.START,
        }));
        box.add_child(new MessageText({ text, style_class: 'praya-chat-text' }));
        row.add_child(box);
    }

    _fillTool(row, item) {
        const details = revealHidden(toolDetails(item));
        const line = new St.BoxLayout({ style_class: 'praya-chat-tool-line', x_expand: true });
        line.add_child(item.status === 'running'
            ? this._createSpinner()
            : new St.Icon({
                icon_name: STATUS_ICONS[item.status],
                style_class: `praya-chat-icon praya-chat-tool-icon praya-chat-tool-${item.status}`,
                y_align: Clutter.ActorAlign.CENTER,
            }));
        line.add_child(new St.Label({
            text: toolTitle(item.tool),
            style_class: 'praya-chat-tool-title',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const summary = new St.Label({
            text: details.replace(/\s+/g, ' ').slice(0, 300),
            style_class: 'praya-chat-tool-summary',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        summary.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        line.add_child(summary);

        const button = new St.Button({
            style_class: 'praya-chat-tool',
            child: line,
            x_expand: true,
            can_focus: true,
        });
        button.connect('clicked', () => {
            item.expanded = !item.expanded;
            // Not while it handles the click
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                if (this._rows.get(item)?.get_parent() && this._session.view)
                    this._updateRow(item);
                return GLib.SOURCE_REMOVE;
            });
        });
        row.add_child(button);

        if (item.expanded) {
            const output = item.output.length > MAX_OUTPUT
                ? `${item.output.slice(0, MAX_OUTPUT)}\n…` : item.output;
            row.add_child(new MessageText({
                text: [details, revealHidden(output)].filter(Boolean).join('\n\n') || '…',
                style_class: 'praya-chat-code',
            }));
        }
    }

    _createSpinner() {
        const spinner = new Spinner(14, { animate: true });
        spinner.y_align = Clutter.ActorAlign.CENTER;
        spinner.play();
        return spinner;
    }

    _fillQuestion(row, item) {
        const card = column({ style_class: 'praya-chat-question' });
        card.add_child(new St.Label({
            text: item.tool.source === 'terminal'
                ? _('Run this command?')
                : _('Allow "%s"?').replace('%s', () => revealHidden(toolTitle(item.tool))),
            style_class: 'praya-chat-question-title',
        }));
        const details = revealHidden(toolDetails(item));
        if (details)
            card.add_child(new MessageText({ text: details, style_class: 'praya-chat-code' }));

        const buttons = new St.BoxLayout({ style_class: 'praya-chat-answers', x_expand: true });
        const shownAt = GLib.get_monotonic_time();
        const add = (label, answer, styleClass) => {
            const button = new St.Button({
                label, style_class: `praya-chat-answer ${styleClass}`, can_focus: true,
            });
            button.connect('clicked', () => {
                if (GLib.get_monotonic_time() - shownAt < ANSWER_DELAY_MS * 1000)
                    return;
                this.focusInput();
                // This button goes with the answer
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    item.answer?.(answer);
                    return GLib.SOURCE_REMOVE;
                });
            });
            buttons.add_child(button);
        };
        add(item.tool.source === 'terminal' ? _('Run') : _('Allow'), 'once', 'praya-chat-answer-main');
        if (!item.tool.alwaysAsk)
            add(_('Allow in this chat'), 'always', '');
        add(_('Deny'), 'deny', '');
        card.add_child(buttons);
        row.add_child(card);
    }
});
