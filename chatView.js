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

import { firstShown, olderFrom } from './chatHistory.js';
import {
    MAX_IMAGES, clipboardImageType, fileName, fitImage, imageFiles, localPaths,
} from './chatImages.js';
import { parseMarkdown, revealHidden } from './chatMarkdown.js';
import { bars, countsAsHold, holdWidth, isTap, pushLevel, waveBars } from './chatVoice.js';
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
// Of the key of the chat: what tells that it is down, and its key symbols.
// Left and right cannot be told apart while held.
const HOLD_KEYS = {
    Super_R: { mask: SUPER_MASK, symbols: [Clutter.KEY_Super_L, Clutter.KEY_Super_R] },
    Alt_R: { mask: Clutter.ModifierType.MOD1_MASK, symbols: [Clutter.KEY_Alt_L, Clutter.KEY_Alt_R] },
    Control_R: {
        mask: Clutter.ModifierType.CONTROL_MASK,
        symbols: [Clutter.KEY_Control_L, Clutter.KEY_Control_R],
    },
};
const ALL_MASK = SUPER_MASK | Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.SHIFT_MASK |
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
            return links.length > 0 ? this._onEvent(event) : Clutter.EVENT_PROPAGATE;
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

    // Ctrl and a click open a link; a click alone selects text. Done when the
    // button goes down: the text keeps its release to itself.
    _onEvent(event) {
        if (event.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== 1 ||
            !(event.get_state() & Clutter.ModifierType.CONTROL_MASK))
            return Clutter.EVENT_PROPAGATE;
        const url = this._linkAt(event);
        if (!url)
            return Clutter.EVENT_PROPAGATE;
        // Ctrl can be the key of the chat: it was not held to talk
        this._chatView()?.ignoreHold();
        openLink(url);
        return Clutter.EVENT_STOP;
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

// The file on this computer that a link of an answer means: the one that is
// there, of what it may mean. '' when it is no file.
function filePath(target) {
    const paths = localPaths(target, GLib.get_home_dir());
    return paths.find(path => GLib.file_test(path, GLib.FileTest.EXISTS)) ?? paths[0] ?? '';
}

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
     * @param {object} o.history - of the past ones: {list(), open(id), remove(id),
     *   clear()}
     */
    _init({ session, settings, width, height, onClose, onNew, history, voice, images, onKeyTap, pressesTold }) {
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
        this._images = images ?? null;
        // The images that go with the next message: the paths of their files
        this._attached = [...session.draftImages ?? []];
        this._settings = settings;
        this._onKeyTap = onKeyTap;
        this._pressesTold = pressesTold;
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
                // Older messages were put above: what was read stays in place
                const grew = this._grewFrom;
                this._grewFrom = null;
                if (grew && vadjustment.upper > grew.upper) {
                    this._following = true;
                    vadjustment.value = grew.value + vadjustment.upper - grew.upper;
                    this._following = false;
                }
                // Nothing to scroll yet: more of them fit
                if (vadjustment.upper <= vadjustment.page_size)
                    this._showOlder();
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
                if (vadjustment.value <= 8 * scale)
                    this._showOlder();
            }, this);

        // The last messages only: the older ones come when the user scrolls
        // up to the first of them
        this._firstShown = firstShown(session.items.length);
        session.items.slice(this._firstShown).forEach(item => this._addRow(item));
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
        // Its row went with the rest
        this._heard = null;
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
        this._session.draftImages = this._attached;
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
        return !!this._voiceApi?.available && !this._session.busy && !this._historyView &&
            !this._heard;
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
        cr.setSourceRGBA(0.21, 0.52, 0.89, 1);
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
        // The input is as it was; what was said is a message already, shown
        // as moving bars until its text is known
        this._endVoice();
        const heard = this._heard = this._addHeard();
        let result;
        try {
            const path = await this._voiceApi.stop(true);
            result = path
                ? await this._voiceApi.transcribe(path)
                : { text: null, error: _('Nothing was recorded') };
        } catch (e) {
            result = { text: null, error: e.message };
        }
        // The chat may be closed by now: it is sent all the same
        if (this._heard === heard) {
            this._heard = null;
            heard.destroy();
        }
        if (result.error) {
            this._session.report(result.error);
        } else if (result.text) {
            this._atEnd = true;
            this._session.send(result.text).catch(logError);
        }
    }

    // The message of what was said, while its text is not known yet
    _addHeard() {
        const scale = getScale();
        const icon = new St.DrawingArea({
            width: 44 * scale, height: 22 * scale, accessible_name: _('Voice input'),
        });
        icon.connect('repaint', area => {
            const cr = area.get_context();
            const [width, height] = area.get_surface_size();
            const tall = waveBars(GLib.get_monotonic_time() / 1000);
            const step = width / tall.length;
            cr.setSourceRGBA(1, 1, 1, 0.9);
            cr.setLineWidth(Math.max(1, step * 0.45));
            // Round ends
            cr.setLineCap(1);
            tall.forEach((bar, i) => {
                const half = Math.max(0, bar * height - step * 0.45) / 2;
                cr.moveTo((i + 0.5) * step, height / 2 - half);
                cr.lineTo((i + 0.5) * step, height / 2 + half);
            });
            cr.stroke();
            cr.$dispose();
        });
        let timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
            icon.queue_repaint();
            return GLib.SOURCE_CONTINUE;
        });
        icon.connect('destroy', () => {
            if (timer)
                GLib.source_remove(timer);
            timer = 0;
        });
        const row = column({ style_class: 'praya-chat-row' });
        row.add_child(new St.Bin({
            style_class: 'praya-chat-user-row',
            x_expand: true,
            child: new St.Bin({
                style_class: 'praya-chat-user',
                x_expand: true,
                x_align: Clutter.ActorAlign.END,
                child: icon,
            }),
        }));
        this._messages.add_child(row);
        this._atEnd = true;
        return row;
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

    /** The key that is held now is for something else. */
    ignoreHold() {
        this._holdBlocked = true;
    }

    _pollHold() {
        if (!this.mapped && !this._holdStart)
            return;
        const [, , state] = global.get_pointer();
        const { mask } = HOLD_KEYS[this._settings.chatKey] ?? HOLD_KEYS.Super_R;
        const down = (state & mask) !== 0 && (state & ALL_MASK & ~mask) === 0;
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
        // The left key looks the same here: only the key that the shell told
        // of counts, where it tells
        if (!countsAsHold(!!this._holdStart, !!this._pressesTold?.()))
            return;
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
        const choices = settings.choices;
        for (const { provider, providerName, models } of choices) {
            // The models of each provider that is set up, under its name
            if (choices.length > 1) {
                menu.add_child(new St.Label({
                    text: providerName, style_class: 'praya-chat-menu-heading',
                }));
            }
            for (const name of models) {
                // The name at the left: a button puts its own label in the middle
                const item = new St.Button({
                    child: new St.Label({
                        text: name, x_align: Clutter.ActorAlign.START, x_expand: true,
                    }),
                    style_class: 'praya-chat-menu-item',
                    x_align: Clutter.ActorAlign.FILL,
                    x_expand: true,
                    can_focus: true,
                    accessible_name: name,
                });
                if (provider === settings.provider && name === settings.effectiveModel)
                    item.add_style_class_name('praya-chat-menu-current');
                item.connect('clicked', () => {
                    settings.chooseModel(name, provider);
                    button.label = settings.effectiveModel;
                    this._hideModelMenu();
                    this.focusInput();
                });
                menu.add_child(item);
            }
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
        const isSuper = (HOLD_KEYS[this._settings.chatKey] ?? HOLD_KEYS.Super_R)
            .symbols.includes(symbol);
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
        if (!isSuper && this._holdStart) {
            this._holdBlocked = true;
            if (!this._voice && this._lineWidth > 0)
                this._hideLine();
        }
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
        // An image on the clipboard goes with the message
        if ((symbol === Clutter.KEY_v || symbol === Clutter.KEY_V) &&
            this._entry.clutter_text.has_key_focus() && this._pasteImage())
            return Clutter.EVENT_STOP;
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
        // Only with the past chats on the screen, see _showHistory()
        this._clearButton = new St.Button({
            style_class: 'praya-chat-close',
            child: new St.Icon({ icon_name: 'edit-clear-all-symbolic', style_class: 'praya-chat-icon' }),
            accessible_name: _('Remove all past chats'),
            can_focus: true,
            visible: false,
        });
        this._clearButton.connect('clicked', () => this._askToClear());
        header.add_child(this._clearButton);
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
        this._clearPopup = null;
        this._clearButton.visible = false;
        this._scrollView.visible = !show;
        this._input.visible = !show;
        if (show) {
            // The list, and over it the question before all are removed
            this._historyView = new St.Widget({
                layout_manager: new Clutter.BinLayout(),
                x_expand: true,
                y_expand: true,
            });
            const scroll = new St.ScrollView({
                style_class: 'praya-chat-scroll',
                hscrollbar_policy: St.PolicyType.NEVER,
                vscrollbar_policy: St.PolicyType.AUTOMATIC,
                overlay_scrollbars: true,
                x_expand: true,
                y_expand: true,
                clip_to_allocation: true,
            });
            lockHorizontalScroll(scroll);
            enableTouchScroll(scroll);
            const list = column({ style_class: 'praya-chat-history' });
            const centre = new St.Viewport({
                layout_manager: new CentredLayout(this._columnWidth),
                x_expand: true,
            });
            centre.add_child(list);
            scroll.set_child(centre);
            this._historyView.add_child(scroll);
            this.insert_child_above(this._historyView, this._scrollView);
            this._fillHistory(list);
        }
        this.focusInput();
    }

    // Asks before all past chats are removed: they do not come back
    _askToClear() {
        if (!this._historyView || this._clearPopup)
            return;
        const popup = new St.Widget({
            style_class: 'praya-chat-confirm',
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            x_expand: true,
            y_expand: true,
        });
        const close = () => {
            if (this._clearPopup === popup)
                this._clearPopup = null;
            popup.destroy();
        };
        // A click beside the question takes it back
        popup.connect('button-release-event', () => {
            close();
            return Clutter.EVENT_STOP;
        });
        const card = column({
            style_class: 'praya-chat-confirm-card',
            reactive: true,
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        card.connect('button-release-event', () => Clutter.EVENT_STOP);
        card.add_child(new St.Label({
            text: _('Remove all past chats?'), style_class: 'praya-chat-text',
        }));
        const answers = new St.BoxLayout({
            style_class: 'praya-chat-answers', x_align: Clutter.ActorAlign.END,
        });
        const answer = (label, styleClass, action) => {
            const it = new St.Button({
                label, style_class: `praya-chat-answer ${styleClass}`, can_focus: true,
            });
            it.connect('clicked', action);
            answers.add_child(it);
            return it;
        };
        const cancel = answer(_('Cancel'), '', close);
        // Puts a new conversation in the place of this view
        answer(_('Remove All'), 'praya-chat-answer-danger', () => this._history.clear());
        card.add_child(answers);
        popup.add_child(card);
        this._historyView.add_child(popup);
        this._clearPopup = popup;
        cancel.grab_key_focus();
    }

    _fillHistory(list) {
        list.destroy_all_children();
        const chats = this._history.list();
        this._clearButton.visible = chats.length > 0;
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
        // The images that go with the message, above its text
        this._attachRow = new St.BoxLayout({ style_class: 'praya-chat-attachments', visible: false });
        box.add_child(this._attachRow);
        box.add_child(field);
        this._updateAttachments();

        const bar = new St.BoxLayout({ style_class: 'praya-chat-bar', x_expand: true });
        // The model, with the others to choose from: those of the provider,
        // and of the other providers that are set up
        const canChoose = settings.choices.reduce((n, choice) => n + choice.models.length, 0) > 1;
        const model = new St.Button({
            label: settings.effectiveModel,
            style_class: 'praya-chat-model praya-chat-model-button',
            y_align: Clutter.ActorAlign.CENTER,
            can_focus: canChoose,
            reactive: canChoose,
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
        const images = this._attached;
        // Not before what was said: that comes first
        if ((!text && images.length === 0) || this._session.busy || this._heard)
            return;
        this._entry.set_text('');
        this._attached = [];
        this._updateAttachments();
        this._atEnd = true;
        this._session.send(text, images).catch(logError);
    }

    // ------------------------------------------------------------------
    // Images: pasted into the message, shown in answers; files handed over
    // ------------------------------------------------------------------

    // What Ctrl+V does when the clipboard has an image, or copied files that
    // are images. Returns whether it took the paste.
    _pasteImage() {
        if (!this._images)
            return false;
        const clipboard = St.Clipboard.get_default();
        const offered = clipboard.get_mimetypes(St.ClipboardType.CLIPBOARD) ?? [];
        const type = clipboardImageType(offered);
        if (type) {
            clipboard.get_content(St.ClipboardType.CLIPBOARD, type, (_clipboard, bytes) => {
                const data = bytes?.get_data?.() ?? bytes;
                if (data?.length)
                    this._attach(() => this._images.save(data, type));
            });
            return true;
        }
        if (!offered.includes('text/uri-list'))
            return false;
        clipboard.get_content(St.ClipboardType.CLIPBOARD, 'text/uri-list', (_clipboard, bytes) => {
            const data = bytes?.get_data?.() ?? bytes;
            const files = imageFiles(data ? new TextDecoder().decode(data) : '');
            for (const file of files)
                this._attach(() => this._images.copy(file));
            // Other files: their names, as it was
            if (files.length === 0) {
                clipboard.get_text(St.ClipboardType.CLIPBOARD, (_c, text) => {
                    if (!text || !this._entry.get_stage())
                        return;
                    const input = this._entry.clutter_text;
                    input.delete_selection();
                    input.insert_text(text, input.get_cursor_position());
                });
            }
        });
        return true;
    }

    _attach(keep) {
        if (!this._entry.get_stage())
            return;
        if (this._attached.length >= MAX_IMAGES)
            return;
        try {
            const path = keep();
            if (!this._attached.includes(path))
                this._attached.push(path);
            this._updateAttachments();
        } catch (e) {
            this._session.report(e.message);
        }
    }

    _thumbnail(path, size) {
        return new St.Icon({
            gicon: new Gio.FileIcon({ file: Gio.File.new_for_path(path) }),
            icon_size: size,
            style_class: 'praya-chat-thumbnail',
        });
    }

    _updateAttachments() {
        this._attachRow.destroy_all_children();
        this._attachRow.visible = this._attached.length > 0;
        for (const path of this._attached) {
            const item = new St.Widget({ layout_manager: new Clutter.BinLayout() });
            item.add_child(this._thumbnail(path, 56));
            const remove = new St.Button({
                style_class: 'praya-chat-attachment-remove',
                child: new St.Icon({ icon_name: 'window-close-symbolic', icon_size: 12 }),
                x_align: Clutter.ActorAlign.END,
                y_align: Clutter.ActorAlign.START,
                x_expand: true,
                y_expand: true,
                accessible_name: _('Remove'),
            });
            remove.connect('clicked', () => {
                this._attached = this._attached.filter(other => other !== path);
                this._updateAttachments();
                this.focusInput();
            });
            item.add_child(remove);
            this._attachRow.add_child(item);
        }
    }

    // An image as big as it is, or as fits. A click opens it.
    _picture(path) {
        const size = this._images?.size(path);
        if (!size)
            return null;
        const scale = getScale();
        const fit = fitImage(size.width, size.height,
            this._columnWidth - 2 * SIDE_MARGIN * scale, 420 * scale);
        const file = Gio.File.new_for_path(path);
        const button = new St.Button({
            style_class: 'praya-chat-image',
            x_align: Clutter.ActorAlign.START,
            // Quoted, and what could end the quotes is written as %22 there
            style: `background-image: url("${file.get_uri()}"); background-size: contain;`,
            width: fit.width,
            height: fit.height,
            accessible_name: _('Image'),
        });
        button.connect('clicked', () => openLink(file.get_uri()));
        return button;
    }

    _imageBlock({ target, label }) {
        const path = filePath(target);
        if (path) {
            return this._picture(path) ?? new MessageText({
                text: `${label || fileName(path)} (${path})`, style_class: 'praya-chat-text',
            });
        }
        // From the internet only when the user wants it: fetching it tells
        // that server, and its address can carry what should stay here
        let host = '';
        try {
            host = GLib.Uri.parse(target, GLib.UriFlags.NONE).get_host() ?? '';
        } catch (e) {
            // Shown without
        }
        const box = new St.Bin({ x_align: Clutter.ActorAlign.START });
        const button = new St.Button({
            style_class: 'praya-chat-file',
            label: `${_('Show image')}${host ? ` · ${host}` : ''}`,
            can_focus: true,
        });
        button.connect('clicked', () => {
            if (!this._images)
                return;
            button.reactive = false;
            button.label = _('Loading...');
            this._images.download(target).then(file => {
                if (!box.get_stage())
                    return;
                const picture = this._picture(file);
                if (picture)
                    box.child = picture;
                else
                    button.label = _('Not an image');
            }).catch(e => {
                if (box.get_stage())
                    button.label = e.message;
            });
        });
        box.child = button;
        return box;
    }

    // A file to hand over: a click opens it
    _fileBlock({ target, label }) {
        const path = filePath(target);
        const file = path ? Gio.File.new_for_path(path) : null;
        let info = null;
        try {
            info = file?.query_info('standard::icon,standard::type', Gio.FileQueryInfoFlags.NONE, null);
        } catch (e) {
            // It is not there
        }
        if (!info) {
            return new MessageText({
                text: `${label} (${path || target}: ${_('not found')})`, style_class: 'praya-chat-text',
            });
        }
        const line = new St.BoxLayout({ style_class: 'praya-chat-file-line' });
        line.add_child(new St.Icon({ gicon: info.get_icon(), icon_size: 32 }));
        const names = column({ y_align: Clutter.ActorAlign.CENTER });
        names.add_child(new St.Label({ text: fileName(path) || label, style_class: 'praya-chat-file-name' }));
        const where = new St.Label({ text: path, style_class: 'praya-chat-file-path' });
        where.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
        names.add_child(where);
        line.add_child(names);
        const button = new St.Button({
            style_class: 'praya-chat-file',
            child: line,
            x_align: Clutter.ActorAlign.START,
            can_focus: true,
            accessible_name: fileName(path),
        });
        button.connect('clicked', () => {
            openLink(file.get_uri());
            // Out of the way of what opened
            this._onKeyTap?.();
        });
        return button;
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
    // @index: where among the messages, at the end when left out
    _addRow(item, index = -1) {
        const row = column({ style_class: 'praya-chat-row' });
        this._rows.set(item, row);
        if (index < 0)
            this._messages.add_child(row);
        else
            this._messages.insert_child_at_index(row, index);
        this._updateRow(item);
    }

    // The messages before the first one shown, a page of them
    _showOlder() {
        if (!(this._firstShown > 0) || this._grewFrom)
            return;
        const { vadjustment } = this._scrollView;
        const from = olderFrom(this._firstShown);
        const older = this._session.items.slice(from, this._firstShown);
        this._firstShown = from;
        this._grewFrom = { upper: vadjustment.upper, value: vadjustment.value };
        older.forEach((item, i) => this._addRow(item, i));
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

    _fillUser(row, { text, images = [] }) {
        const content = column({});
        if (images.length > 0) {
            const pictures = new St.BoxLayout({ style_class: 'praya-chat-attachments' });
            for (const path of images) {
                const button = new St.Button({ child: this._thumbnail(path, 96) });
                button.connect('clicked', () => openLink(Gio.File.new_for_path(path).get_uri()));
                pictures.add_child(button);
            }
            content.add_child(pictures);
        }
        if (text || images.length === 0)
            content.add_child(new MessageText({ text, style_class: 'praya-chat-text' }));
        const bubble = new St.Bin({
            style_class: 'praya-chat-user',
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
            child: content,
        });
        const indent = new St.Bin({
            style_class: 'praya-chat-user-row', x_expand: true, child: bubble,
        });
        row.add_child(indent);
    }

    _fillAssistant(row, { text }) {
        for (const block of parseMarkdown(text)) {
            if (block.type === 'image') {
                row.add_child(this._imageBlock(block));
            } else if (block.type === 'file') {
                row.add_child(this._fileBlock(block));
            } else {
                row.add_child(block.type === 'code'
                    ? new MessageText({ text: block.text, style_class: 'praya-chat-code' })
                    : new MessageText({
                        markup: block.markup, links: block.links, style_class: 'praya-chat-text',
                    }));
            }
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
                : item.tool.name === 'mail_send' ? _('Send this mail?')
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
        add(item.tool.source === 'terminal' ? _('Run')
            : item.tool.name === 'mail_send' ? _('Send') : _('Allow'),
        'once', 'praya-chat-answer-main');
        if (!item.tool.alwaysAsk && !item.tool.mustAsk)
            add(_('Allow in this chat'), 'always', '');
        if (item.alternative?.name === 'mail_draft')
            add(_('Open as Draft'), 'alternative', '');
        add(_('Deny'), 'deny', '');
        card.add_child(buttons);
        row.add_child(card);
    }
});
