/* chatView.js
 *
 * What is in the AI chat: the conversation, the tools that were used, and the
 * box to type in. The conversation itself is a ChatSession (chatSession.js),
 * which goes on without this.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import { Spinner } from 'resource:///org/gnome/shell/ui/animation.js';

import { parseMarkdown, revealHidden } from './chatMarkdown.js';
import { bars, holdWidth, isTap, pushLevel } from './chatVoice.js';
import { enableTouchScroll, lockHorizontalScroll } from './touch-helper.js';
import { _ } from './translations.js';

const MAX_COLUMN = 1200;
// The same as under the input: `margin-bottom` of .praya-chat-input
const SIDE_MARGIN = 24;
const SELECTION_COLOR = new Cogl.Color({ red: 53, green: 132, blue: 228, alpha: 255 });
const SELECTED_TEXT_COLOR = new Cogl.Color({ red: 255, green: 255, blue: 255, alpha: 255 });
// How often it is looked at whether Super is held
const HOLD_POLL_MS = 40;
// Letting the key go is told a moment after it was seen
const HOLD_RELEASED_MS = 500;
const SUPER_MASK = Clutter.ModifierType.MOD4_MASK | Clutter.ModifierType.SUPER_MASK;
const OTHER_MASK = Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.SHIFT_MASK |
    Clutter.ModifierType.MOD1_MASK | Clutter.ModifierType.BUTTON1_MASK |
    Clutter.ModifierType.BUTTON2_MASK | Clutter.ModifierType.BUTTON3_MASK;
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
    if (tool.name === 'web_search')
        return _('Web search');
    if (tool.name === 'fetch_page')
        return _('Read page');
    let name = tool.name.replace(/^(gnome|calendar)_/, '').replaceAll('_', ' ');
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
        // Set here: the style sheet gives these colours to entries only, and
        // what Clutter takes by itself is a white block with unreadable text
        try {
            clutterText.set_selection_color(SELECTION_COLOR);
            clutterText.set_selected_text_color(SELECTED_TEXT_COLOR);
        } catch (e) {
            // Colours are of another type in a version of GNOME: it stays as it is
        }
        // Seen on its way to the text, which selects with the pointer
        this.connect('captured-event', (_actor, event) => {
            if (links.length > 0)
                this._onEvent(event);
            return Clutter.EVENT_PROPAGATE;
        });
        // What is selected changes while the pointer is dragged: looked at
        // once its button is up again. The text keeps the events of that to
        // itself, so the pointer is asked.
        const changed = () => {
            if (!clutterText.get_selection()) {
                this._chatView()?.onUnselected(clutterText);
                return;
            }
            if (this._selectionId)
                return;
            this._selectionId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
                const [x, y, state] = global.get_pointer();
                if (state & Clutter.ModifierType.BUTTON1_MASK)
                    return GLib.SOURCE_CONTINUE;
                this._selectionId = 0;
                this._chatView()?.onSelected(clutterText, x, y);
                return GLib.SOURCE_REMOVE;
            });
        };
        clutterText.connect('notify::selection-bound', changed);
        clutterText.connect('cursor-changed', changed);
        this.connect('destroy', () => {
            if (this._selectionId)
                GLib.source_remove(this._selectionId);
            this._selectionId = 0;
        });
    }

    // The chat this text is in
    _chatView() {
        for (let actor = this.get_parent(); actor; actor = actor.get_parent()) {
            if (actor.onSelected)
                return actor;
        }
        return null;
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

// The icons of the header are our own, in assets/: those of the theme for
// these three differ in size
const ASSETS = GLib.build_filenamev(
    [GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]), 'assets']);

function ownIcon(name) {
    return Gio.icon_new_for_string(GLib.build_filenamev([ASSETS, `chat-${name}-symbolic.svg`]));
}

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
    _init({ session, settings, width, height, onClose, onNew, history, voice, onKeyTap }) {
        super._init({
            style_class: 'praya-chat',
            orientation: Clutter.Orientation.VERTICAL,
            // Or it does not get to see the keys on their way to the input
            reactive: true,
            width,
            height,
        });
        this._session = session;
        this._history = history;
        this._voiceApi = voice ?? null;
        this._onKeyTap = onKeyTap;
        this._voice = null;
        this._lineWidth = 0;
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
        this.connect('captured-event', (_actor, event) => this._onKey(event));
        // No key by itself is seen while it is held, only that Super is down
        this._holdId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOLD_POLL_MS, () => {
            this._pollHold();
            return GLib.SOURCE_CONTINUE;
        });
        // The popup would stay where the text no longer is
        vadjustment.connectObject('notify::value', () => this._hideCopyPopup(), this);
        this.connect('destroy', () => this._onDestroy());
    }

    _onDestroy() {
        if (this._holdId)
            GLib.source_remove(this._holdId);
        this._holdId = 0;
        if (this._voice) {
            const recording = this._voice.state === 'recording';
            this._voice = null;
            if (recording)
                this._voiceApi.stop(false);
        }
        this._hideModelMenu();
        this._hideCopyPopup();
        this._selected = null;
        this._session.draft = this._entry.get_text();
        this._session.view = null;
        this._scrollView.vadjustment.disconnectObject(this);
        if (this._thinkingId)
            GLib.source_remove(this._thinkingId);
        this._thinkingId = 0;
    }

    // ------------------------------------------------------------------
    // Voice input: a line in place of the text, that moves with the voice
    // ------------------------------------------------------------------
    _canVoice() {
        return !!this._voiceApi?.available && !this._session.busy && !this._historyView;
    }

    // @width: of the input, from 0 (no line) to 1
    _showLine(width) {
        if (this._lineWidth === 0) {
            // As tall as the text was, so that nothing moves
            this._line.height = this._entry.height;
            this._entry.opacity = 0;
            this._line.show();
        }
        this._lineWidth = width;
        this._line.queue_repaint();
    }

    _hideLine() {
        this._lineWidth = 0;
        this._line.hide();
        this._entry.opacity = 255;
    }

    _drawLine(area) {
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();
        const scale = getScale();
        const thin = 3 * scale;
        const step = 5 * scale;
        const total = width * this._lineWidth;
        const count = Math.max(1, Math.floor(total / step));
        const levels = bars(this._voice?.levels ?? [], count);
        const left = (width - count * step) / 2;
        // Paler while what was said is made into text
        cr.setSourceRGBA(0.21, 0.52, 0.89, this._voice?.state === 'sending' ? 0.4 : 1);
        for (let i = 0; i < count; i++) {
            const tall = Math.max(thin, levels[i] * height);
            // No gaps while it is flat: a line
            cr.rectangle(left + i * step, (height - tall) / 2, tall > thin ? thin : step, tall);
        }
        cr.fill();
        cr.$dispose();
    }

    async _startVoice() {
        if (this._voice || !this._canVoice())
            return;
        const voice = this._voice = { levels: [], state: 'recording' };
        this._showLine(1);
        this._micButton?.add_style_pseudo_class('checked');
        try {
            await this._voiceApi.start(level => {
                if (this._voice !== voice || voice.state !== 'recording')
                    return;
                // Long enough: it stopped by itself
                if (level < 0) {
                    this._sendVoice();
                    return;
                }
                pushLevel(voice.levels, level);
                this._line.queue_repaint();
            });
        } catch (e) {
            if (this._voice === voice) {
                this._endVoice();
                this._session.report(e.message);
            }
        }
    }

    _endVoice() {
        this._voice = null;
        this._hideLine();
        this._micButton?.remove_style_pseudo_class('checked');
    }

    /** Stop listening, and forget it. Returns whether it was listening. */
    cancelVoice() {
        if (!this._voice)
            return false;
        const recording = this._voice.state === 'recording';
        this._endVoice();
        if (recording)
            this._voiceApi.stop(false);
        return true;
    }

    // What was said goes to the AI as it is, without a look at it first
    async _sendVoice() {
        const voice = this._voice;
        if (voice?.state !== 'recording')
            return;
        voice.state = 'sending';
        this._line.queue_repaint();
        const path = await this._voiceApi.stop(true);
        // Given up meanwhile
        if (this._voice !== voice) {
            this._voiceApi.discard(path);
            return;
        }
        const result = path
            ? await this._voiceApi.transcribe(path)
            : { text: null, error: _('Nothing was recorded') };
        if (this._voice !== voice)
            return;
        this._endVoice();
        if (result.error) {
            this._session.report(result.error);
        } else if (result.text) {
            this._atEnd = true;
            this._session.send(result.text).catch(logError);
        }
    }

    // Holding Super shows the line, short at first; once it is as wide as the
    // input, it listens, also after the key is let go
    /**
     * The key of the chat went down, as told by the shell: the time it is held
     * counts from here. @closes: whether a tap closes the chat.
     */
    keyPressed(closes) {
        this._holdStart = GLib.get_monotonic_time() / 1000;
        this._holdBlocked = false;
        this._tapCloses = closes;
    }

    _pollHold() {
        if (!this.mapped && !this._holdStart)
            return;
        const [, , state] = global.get_pointer();
        const down = (state & SUPER_MASK) !== 0 && (state & OTHER_MASK) === 0;
        const now = GLib.get_monotonic_time() / 1000;
        if (!down) {
            if (this._holdStart) {
                this._holdLength = now - this._holdStart;
                this._holdEnd = now;
                this._holdStart = 0;
                if (!this._voice && this._lineWidth > 0)
                    this._hideLine();
                const tapped = this._tapCloses && !this._holdBlocked && isTap(this._holdLength);
                this._tapCloses = false;
                this._holdBlocked = false;
                if (tapped) {
                    this._onKeyTap?.();
                    return;
                }
            }
            this._holdBlocked = false;
            return;
        }
        this._holdStart ||= now;
        if (this._voice || this._holdBlocked || !this._canVoice())
            return;
        const width = holdWidth(now - this._holdStart);
        if (width > 0)
            this._showLine(width);
        if (width >= 1)
            this._startVoice();
    }

    /** Whether Super was held just now, not tapped: letting go closes nothing. */
    wasKeyHeld() {
        const now = GLib.get_monotonic_time() / 1000;
        if (this._holdStart)
            return !isTap(now - this._holdStart);
        return now - (this._holdEnd ?? -Infinity) < HOLD_RELEASED_MS && !isTap(this._holdLength);
    }

    // ------------------------------------------------------------------
    // Choosing the model
    // ------------------------------------------------------------------
    _showModelMenu(button, settings) {
        const menu = this._modelMenu = column({ style_class: 'praya-chat-menu', x_expand: false });
        for (const name of settings.models) {
            const item = new St.Button({
                label: name,
                style_class: 'praya-chat-menu-item',
                x_align: Clutter.ActorAlign.FILL,
                can_focus: true,
            });
            item.get_child().x_align = Clutter.ActorAlign.START;
            if (name === settings.effectiveModel)
                item.add_style_class_name('praya-chat-menu-current');
            item.connect('clicked', () => {
                settings.chooseModel(name);
                button.label = settings.effectiveModel;
                this._hideModelMenu();
                this.focusInput();
            });
            menu.add_child(item);
        }
        // Over the chat, above the name of the model
        const parent = this.get_parent();
        parent.add_child(menu);
        const [x, y] = button.get_transformed_position();
        const [, px, py] = parent.transform_stage_point(x, y);
        const [, height] = menu.get_preferred_height(-1);
        menu.set_position(Math.round(px), Math.round(Math.max(0, py - height - 6 * getScale())));
    }

    _hideModelMenu() {
        this._modelMenu?.destroy();
        this._modelMenu = null;
    }

    // ------------------------------------------------------------------
    // Copying a part of a message
    // ------------------------------------------------------------------

    /** A part of @text was selected with the pointer, which is at (x, y). */
    onSelected(text, x, y) {
        if (!text.get_selection()) {
            this.onUnselected(text);
            return;
        }
        // One selection at a time
        if (this._selected && this._selected !== text && this._selected.get_stage())
            this._selected.set_selection(0, 0);
        this._selected = text;

        this._copyPopup?.destroy();
        const popup = this._copyPopup = new St.Button({
            style_class: 'praya-chat-selection-copy',
            label: _('Copy'),
            can_focus: false,
        });
        popup.connect('clicked', () => {
            this._copySelection();
            this._hideCopyPopup();
        });
        // Over the chat, not laid out with it
        const parent = this.get_parent();
        parent.add_child(popup);
        const [, px, py] = parent.transform_stage_point(x, y);
        const [, width] = popup.get_preferred_width(-1);
        const [, height] = popup.get_preferred_height(-1);
        const gap = 10 * getScale();
        popup.set_position(
            Math.round(Math.max(gap, Math.min(px - width / 2, parent.width - width - gap))),
            Math.round(py - height - gap > gap ? py - height - gap : py + 2 * gap));
        // The text keeps the keyboard, as it shows what is selected only then.
        // Ctrl+C is seen here, and typing goes on in the input (_onKey).
        text.grab_key_focus();
    }

    onUnselected(text) {
        if (this._selected !== text)
            return;
        this._selected = null;
        this._hideCopyPopup();
    }

    _hideCopyPopup() {
        this._copyPopup?.destroy();
        this._copyPopup = null;
    }

    // Returns whether there was something to copy
    _copySelection() {
        const selection = this._selected?.get_stage() ? this._selected.get_selection() : '';
        if (!selection)
            return false;
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, selection);
        return true;
    }

    // Ctrl+C copies what is selected in a message, unless the input has a
    // selection of its own
    _onKey(event) {
        // A click elsewhere closes the list of models
        if (this._modelMenu && (event.type() === Clutter.EventType.BUTTON_PRESS ||
            event.type() === Clutter.EventType.TOUCH_BEGIN)) {
            const source = global.stage.get_actor_at_pos(
                Clutter.PickMode.REACTIVE, ...event.get_coords());
            if (!source?.has_style_class_name?.('praya-chat-model-button'))
                this._hideModelMenu();
        }
        if (event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;
        const symbol = event.get_key_symbol();
        const isSuper = symbol === Clutter.KEY_Super_L || symbol === Clutter.KEY_Super_R;
        // Typing while a part of a message is selected goes to the input
        if (this._selected && global.stage.key_focus === this._selected &&
            !(event.get_state() & (Clutter.ModifierType.CONTROL_MASK |
                Clutter.ModifierType.MOD1_MASK | SUPER_MASK))) {
            const character = event.get_key_unicode();
            if (character && character >= ' ' && character !== '\x7f') {
                this._hideCopyPopup();
                this._selected.set_selection(0, 0);
                this._entry.grab_key_focus();
                const input = this._entry.clutter_text;
                input.delete_selection();
                input.insert_text(character, input.get_cursor_position());
                return Clutter.EVENT_STOP;
            }
        }
        // Super with another key is a shortcut, not the start of talking
        if (!isSuper && this._holdStart)
            this._holdBlocked = true;
        // While it listens, the input is not there: Enter sends what was said
        if (this._voice || this._lineWidth > 0) {
            if (symbol === Clutter.KEY_Escape || isSuper)
                return Clutter.EVENT_PROPAGATE;
            if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter)
                this._sendVoice();
            return Clutter.EVENT_STOP;
        }
        if (!(event.get_state() & Clutter.ModifierType.CONTROL_MASK))
            return Clutter.EVENT_PROPAGATE;
        if (symbol !== Clutter.KEY_c && symbol !== Clutter.KEY_C)
            return Clutter.EVENT_PROPAGATE;
        const input = this._entry.clutter_text;
        if (input.has_key_focus() && input.get_selection())
            return Clutter.EVENT_PROPAGATE;
        if (!this._copySelection())
            return Clutter.EVENT_PROPAGATE;
        this._hideCopyPopup();
        return Clutter.EVENT_STOP;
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
                child: new St.Icon({ gicon: ownIcon(icon), style_class: 'praya-chat-icon' }),
                accessible_name: name,
                can_focus: true,
            });
            it.connect('clicked', action);
            header.add_child(it);
            return it;
        };
        button('new', _('New chat'), () => onNew());
        this._historyButton = button('history', _('Past chats'),
            () => this._showHistory(!this._historyView));
        button('close', _('Close'), () => onClose());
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
            if (symbol !== Clutter.KEY_Return && symbol !== Clutter.KEY_KP_Enter)
                return Clutter.EVENT_PROPAGATE;
            if (shift) {
                // A new line. Put in here: what the text does with Enter
                // itself differs between the versions of GNOME.
                text.delete_selection();
                text.insert_text('\n', text.get_cursor_position());
            } else {
                this._send();
            }
            return Clutter.EVENT_STOP;
            return Clutter.EVENT_PROPAGATE;
        });
        // The line of the voice input takes the place of the text
        this._line = new St.DrawingArea({
            style_class: 'praya-chat-voice',
            x_expand: true,
            y_expand: true,
            visible: false,
        });
        this._line.connect('repaint', area => this._drawLine(area));
        const field = new St.Widget({ layout_manager: new Clutter.BinLayout(), x_expand: true });
        field.add_child(this._entry);
        field.add_child(this._line);
        box.add_child(field);

        const bar = new St.BoxLayout({ style_class: 'praya-chat-bar', x_expand: true });
        bar.add_child(new St.Label({
            text: settings.providerName,
            style_class: 'praya-chat-provider',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        // The model, with the others of the provider to choose from
        const model = new St.Button({
            label: settings.effectiveModel,
            style_class: 'praya-chat-model praya-chat-model-button',
            y_align: Clutter.ActorAlign.CENTER,
            can_focus: settings.models.length > 1,
            reactive: settings.models.length > 1,
            accessible_name: _('Model'),
        });
        model.connect('clicked', () => {
            if (this._modelMenu)
                this._hideModelMenu();
            else
                this._showModelMenu(model, settings);
        });
        bar.add_child(model);
        bar.add_child(new St.Widget({ x_expand: true }));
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
        if (this._voiceApi?.available) {
            this._micButton = new St.Button({
                style_class: 'praya-chat-mic',
                child: new St.Icon({
                    icon_name: 'audio-input-microphone-symbolic',
                    style_class: 'praya-chat-icon',
                }),
                can_focus: true,
                accessible_name: _('Voice input'),
            });
            // Again to leave it
            this._micButton.connect('clicked', () => {
                if (!this.cancelVoice())
                    this._startVoice();
                this.focusInput();
            });
            bar.add_child(this._micButton);
        }
        this._sendButton = new St.Button({
            style_class: 'praya-chat-send',
            child: new St.Icon({ icon_name: 'go-up-symbolic', style_class: 'praya-chat-icon' }),
            can_focus: true,
        });
        this._sendButton.connect('clicked', () => {
            if (this._session.busy)
                this._session.stop();
            else if (this._voice)
                this._sendVoice();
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

        // Only there while the pointer is on the reply, or the keyboard on it.
        // Hidden with its opacity, so that nothing moves.
        row.set({ reactive: true, track_hover: true });
        const show = () => {
            copy.ease({
                opacity: row.hover || copy.has_key_focus() ? 255 : 0,
                duration: 120,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        };
        copy.opacity = row.hover ? 255 : 0;
        row.connectObject('notify::hover', show, copy);
        copy.connect('key-focus-in', show);
        copy.connect('key-focus-out', show);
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
