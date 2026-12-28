/* monitorWorkspaceViews.js
 *
 * What is seen of the workspaces in monitorWorkspaces.js: the animation when
 * switching, the previews, and the thumbnails in the overview. They look like
 * GNOME's own, which only know GNOME's workspaces.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    WINDOW_ANIMATION_TIME, WORKSPACE_SPACING, WorkspaceBackground,
} from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';
import { MAX_THUMBNAIL_SCALE } from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';

const DRAG_OPACITY = 200;

const isRtl = () =>
    Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;

// Copies of the windows on a workspace, relative to the corner of @area
function createWindows(rows, workspace, area) {
    let windows = new Clutter.Actor();
    for (let actor of rows.windowActorsOf(workspace)) {
        let clone = new Clutter.Clone({
            source: actor,
            x: actor.x - area.x,
            y: actor.y - area.y,
        });
        windows.add_child(clone);
    }
    return windows;
}

// The windows on a workspace at the size of @frame
export function createRowPreview(rows, workspace, workArea, frame) {
    let windows = createWindows(rows, workspace, workArea);
    windows.set_scale(frame.width / workArea.width, frame.height / workArea.height);
    return windows;
}

/**
 * Let @actor be dragged to another monitor. @delegate is what drop targets get
 * to see, with the @workspace as described at moveWorkspace(). GNOME lets the
 * windows inside be dragged; as @contents they are not in the way.
 */
export function makeThumbnailDraggable(actor, delegate, workspace, contents = null) {
    delegate.prayaWorkspace = workspace;
    delegate.getDragActor = () => new Clutter.Clone({
        source: actor,
        width: actor.width,
        height: actor.height,
    });
    delegate.getDragActorSource = () => actor;
    actor._delegate = delegate;
    actor.reactive = true;
    if (contents)
        Shell.util_set_hidden_from_pick(contents, true);
    return DND.makeDraggable(actor, { dragActorOpacity: DRAG_OPACITY });
}

// All workspaces of a row side by side, moving over the monitor
export const RowSlide = GObject.registerClass({
    Properties: {
        'progress': GObject.ParamSpec.double(
            'progress', null, null,
            GObject.ParamFlags.READWRITE,
            -Infinity, Infinity, 0),
    },
}, class PrayaRowSlide extends St.Widget {
    _init(rows, row, monitor, position, onProgress) {
        super._init({
            style_class: 'workspace-animation',
            clip_to_allocation: true,
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
        });
        this.workspaces = [...row.workspaces];
        this._onProgress = onProgress;

        let { scaleFactor } = St.ThemeContext.get_for_stage(global.stage);
        this.distance = monitor.width + WORKSPACE_SPACING * scaleFactor;
        this._direction = isRtl() ? -1 : 1;

        this._container = new Clutter.Actor();
        this.add_child(this._container);
        this.workspaces.forEach((workspace, i) => {
            let group = new Clutter.Actor({
                x: i * this.distance * this._direction,
                width: monitor.width,
                height: monitor.height,
                clip_to_allocation: true,
            });
            group.add_child(new WorkspaceBackground(null, monitor));
            group.add_child(createWindows(rows, workspace, monitor));
            this._container.add_child(group);
        });
        this.progress = position;

        Main.uiGroup.insert_child_above(this, global.window_group);
        // Otherwise a fullscreen window may be drawn without anything on top
        global.compositor.disable_unredirect();
        this.connect('destroy', () => {
            this._onProgress = null;
            global.compositor.enable_unredirect();
        });
    }

    get progress() {
        return this._progress ?? 0;
    }

    set progress(progress) {
        this._progress = progress;
        this._container.x = -Math.round(progress * this.distance) * this._direction;
        this._onProgress?.(progress);
        this.notify('progress');
    }

    slideTo(progress, onComplete, duration = WINDOW_ANIMATION_TIME) {
        this.ease_property('progress', progress, {
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete,
        });
    }
});

/**
 * The thumbnails of a row in the overview. Takes the place of GNOME's
 * ThumbnailsBox in its SecondaryMonitorDisplay, which uses `expandFraction`,
 * `maxThumbnailScale` and the size.
 */
export const RowThumbnails = GObject.registerClass(
class PrayaRowThumbnails extends St.Widget {
    _init(rows, connector, monitorIndex) {
        super._init({ style_class: 'workspace-thumbnails', reactive: true });
        this._rows = rows;
        this._connector = connector;
        this._monitorIndex = monitorIndex;
        this._thumbnails = [];
        this._dragging = false;
        this._laterId = 0;

        this._indicator = new St.Bin({ style_class: 'workspace-thumbnail-indicator' });
        Shell.util_set_hidden_from_pick(this._indicator, true);
        this.add_child(this._indicator);

        rows.addView(this);
        this.connect('destroy', () => {
            if (this._laterId)
                global.compositor.get_laters().remove(this._laterId);
            this._laterId = 0;
            this._rows = null;
        });
        this._rebuild();
    }

    get expandFraction() {
        return 1;
    }

    get maxThumbnailScale() {
        return MAX_THUMBNAIL_SCALE;
    }

    queueRebuild() {
        if (this._laterId || this._dragging)
            return;
        this._laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            this._rebuild();
            return false;
        });
    }

    _rebuild() {
        this._thumbnails.forEach(t => t.destroy());
        this._thumbnails = [];
        let row = this._rows.rowOf(this._connector);
        if (!row)
            return;
        this._area = Main.layoutManager.getWorkAreaForMonitor(this._monitorIndex);
        this._activeIndex = row.activeIndex;
        this._thumbnails = row.workspaces.map(w => this._createThumbnail(w));
        this.set_child_above_sibling(this._indicator, null);
        this.queue_relayout();
    }

    _createThumbnail(workspace) {
        let thumbnail = new St.Widget({
            style_class: 'workspace-thumbnail',
            clip_to_allocation: true,
            reactive: true,
        });
        thumbnail.contents = createWindows(this._rows, workspace, this._area);
        thumbnail.add_child(thumbnail.contents);
        this.add_child(thumbnail);

        let click = new Clutter.ClickGesture();
        click.connect('recognize', () => {
            // Like GNOME's: a click on the current one leaves the overview
            if (this._rows.rowOf(this._connector)?.active === workspace)
                Main.overview.hide();
            else
                this._rows.switchTo(this._connector, workspace);
        });
        thumbnail.add_action(click);

        // Windows can be dropped on it
        let canTake = source => source?.metaWindow &&
            !workspace.windows.has(source.metaWindow);
        let delegate = {
            handleDragOver: source => canTake(source)
                ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.CONTINUE,
            acceptDrop: source => !!canTake(source) &&
                this._rows.placeWindow(source.metaWindow, this._connector, workspace),
        };
        let draggable = makeThumbnailDraggable(thumbnail, delegate,
            { connector: this._connector, workspace });
        draggable.connect('drag-begin', () => (this._dragging = true));
        draggable.connect('drag-end', () => {
            this._dragging = false;
            if (this._rows)
                this.queueRebuild();
        });
        return thumbnail;
    }

    _scaleFor(width) {
        let count = this._thumbnails.length;
        let spacing = this.get_theme_node().get_length('spacing');
        return Math.min(MAX_THUMBNAIL_SCALE,
            (width - spacing * (count - 1)) / count / this._area.width);
    }

    vfunc_get_preferred_height(forWidth) {
        let themeNode = this.get_theme_node();
        let width = forWidth < 0 ? this._area.width : themeNode.adjust_for_width(forWidth);
        let height = Math.round(this._area.height * this._scaleFor(width));
        return themeNode.adjust_preferred_height(height, height);
    }

    vfunc_get_preferred_width(_forHeight) {
        return this.get_theme_node().adjust_preferred_width(0, this._area.width);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        let count = this._thumbnails.length;
        if (!count)
            return;

        let themeNode = this.get_theme_node();
        let content = themeNode.get_content_box(box);
        let spacing = themeNode.get_length('spacing');
        let scale = Math.min(this._scaleFor(content.get_width()),
            content.get_height() / this._area.height);
        let width = Math.round(this._area.width * scale);
        let height = Math.round(this._area.height * scale);
        let start = content.x1 + Math.round(
            (content.get_width() - width * count - spacing * (count - 1)) / 2);

        this._thumbnails.forEach((thumbnail, i) => {
            let place = isRtl() ? count - 1 - i : i;
            let child = new Clutter.ActorBox();
            child.set_origin(start + place * (width + spacing), content.y1);
            child.set_size(width, height);
            thumbnail.contents.set_scale(
                width / this._area.width, height / this._area.height);
            thumbnail.allocate(child);

            if (i !== this._activeIndex)
                return;
            let node = this._indicator.get_theme_node();
            let edge = side => node.get_padding(side) + node.get_border_width(side);
            let marker = new Clutter.ActorBox({
                x1: child.x1 - edge(St.Side.LEFT),
                x2: child.x2 + edge(St.Side.RIGHT),
                y1: child.y1 - edge(St.Side.TOP),
                y2: child.y2 + edge(St.Side.BOTTOM),
            });
            this._indicator.allocate(marker);
        });
    }
});
