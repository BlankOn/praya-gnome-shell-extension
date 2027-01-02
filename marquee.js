/* marquee.js
 *
 * A line of text that scrolls when it does not fit: to the left, with the
 * text coming around again, after a pause to read the start.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

const PAUSE_MS = 1500;
// Logical pixels
const SPEED = 45;
const GAP = 40;

export const Marquee = GObject.registerClass(
class PrayaMarquee extends St.Widget {
    /**
     * @param {object} params - for St.Widget
     * @param {number} [maxChars] - room to ask for at most; 0 for all of it
     */
    _init(params, maxChars = 0) {
        super._init({ clip_to_allocation: true, ...params });
        this._maxChars = maxChars;
        this._steadyWidth = 0;
        this._maxWidth = Infinity;
        this._readUntil = 0;

        this._track = new St.Widget();
        this.add_child(this._track);
        // The second one follows the first, so that the text comes around
        this._labels = [new St.Label(), new St.Label({ opacity: 0 })];
        for (const label of this._labels)
            this._track.add_child(label);

        this.connect('notify::mapped', () => this._restart());
        this.connect('destroy', () => this._track.remove_all_transitions());
    }

    get text() {
        return this._labels[0].text;
    }

    set text(text) {
        if (text === this.text)
            return;
        // Without animations it cannot scroll: end in an ellipsis
        this._still = !St.Settings.get().enable_animations;
        for (const label of this._labels) {
            label.clutter_text.ellipsize = this._still
                ? Pango.EllipsizeMode.END : Pango.EllipsizeMode.NONE;
            label.text = text;
        }
        this._restart();
    }

    /** Room to ask for even when the text is shorter. */
    get steadyWidth() {
        return this._steadyWidth;
    }

    set steadyWidth(width) {
        if (width === this._steadyWidth)
            return;
        this._steadyWidth = width;
        this.queue_relayout();
    }

    /** Room to ask for at most, whatever the text. */
    get maxWidth() {
        return this._maxWidth;
    }

    set maxWidth(width) {
        if (width === this._maxWidth)
            return;
        this._maxWidth = width;
        this.queue_relayout();
    }

    /** Room to ask for if there was no maxWidth. */
    get wantedWidth() {
        return Math.max(this._steadyWidth, this.widthOf(this.text));
    }

    /**
     * The room @text would ask for. Do not measure with the label's
     * get_font_description(): GJS frees what it returns, which is still in
     * use, and that crashes the shell.
     */
    widthOf(text) {
        const [label] = this._labels;
        // The font is only known on the stage
        if (!label.get_stage())
            return 0;
        const own = label.text;
        if (text !== own)
            label.text = text;
        const natural = label.get_preferred_width(-1)[1];
        if (text !== own)
            label.text = own;
        // About as wide as that many characters
        const { length } = [...text];
        return this._maxChars && length > this._maxChars
            ? Math.ceil(natural * this._maxChars / length) : Math.ceil(natural);
    }

    /** How long until the whole text has come by once, in ms. */
    get remainingMs() {
        return Math.max(0, this._readUntil - GLib.get_monotonic_time() / 1000);
    }

    vfunc_get_preferred_width(_forHeight) {
        return [0, Math.min(this._maxWidth, this.wantedWidth)];
    }

    vfunc_get_preferred_height(_forWidth) {
        return this._labels[0].get_preferred_height(-1);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width();
        const height = box.get_height();
        const natural = this._labels[0].get_preferred_width(-1)[1];
        const shown = this._still ? Math.min(natural, width) : natural;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const step = natural + GAP * scale;

        this._track.allocate(new Clutter.ActorBox({ x1: 0, y1: 0, x2: step + shown, y2: height }));
        this._labels.forEach((label, i) => label.allocate(new Clutter.ActorBox({
            x1: i * step, y1: 0, x2: i * step + shown, y2: height,
        })));

        // widthOf() and the label may round differently
        const distance = !this._still && natural > width + 2 ? step : 0;
        if (distance !== this._distance) {
            this._distance = distance;
            this._speed = SPEED * scale;
            this._restart();
        }
    }

    _restart() {
        this._track.remove_all_transitions();
        this._track.translation_x = 0;
        this._labels[1].opacity = this._distance ? 255 : 0;
        this._readUntil = 0;
        if (!this._distance || !this.mapped)
            return;
        const duration = this._distance / this._speed * 1000;
        this._readUntil = GLib.get_monotonic_time() / 1000 + PAUSE_MS + duration;
        this._scroll(duration);
    }

    _scroll(duration) {
        this._track.translation_x = 0;
        this._track.ease({
            translation_x: -this._distance,
            delay: PAUSE_MS,
            duration,
            mode: Clutter.AnimationMode.LINEAR,
            onComplete: () => {
                if (this.mapped && this._distance && St.Settings.get().enable_animations)
                    this._scroll(duration);
            },
        });
    }
});
