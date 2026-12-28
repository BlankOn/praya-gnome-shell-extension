/* workspaceGlanceLayout.js
 *
 * Pure geometry for the workspace previews in workspaceGlance.js.
 *
 * This module deliberately has no `gi://…` imports so its logic can be unit
 * tested with plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

// Width of a preview, as a fraction of the screen. They get smaller when that
// many do not fit.
export const PREVIEW_WIDTH_RATIO = 0.08;

// How much of the screen's width all of them may take
export const STRIP_WIDTH_RATIO = 0.8;

/**
 * Lay out @count previews of a work area ({x, y, width, height}) in a strip at
 * its top. The strip is in stage coordinates, and the @frames are relative to
 * it, in workspace order. @padding, @spacing and @margin are in pixels.
 */
export function stripLayout({ workArea, count, padding, spacing, margin, rtl = false }) {
    let gaps = spacing * (count - 1) + padding * 2;
    let previewWidth = Math.max(1, Math.floor(Math.min(
        workArea.width * PREVIEW_WIDTH_RATIO,
        (workArea.width * STRIP_WIDTH_RATIO - gaps) / count)));
    let previewHeight = Math.max(1, Math.round(
        previewWidth * workArea.height / workArea.width));

    let width = previewWidth * count + gaps;
    let frames = [];
    for (let i = 0; i < count; i++) {
        let place = rtl ? count - 1 - i : i;
        frames.push({
            x: padding + place * (previewWidth + spacing),
            y: padding,
            width: previewWidth,
            height: previewHeight,
        });
    }
    return {
        x: Math.round(workArea.x + (workArea.width - width) / 2),
        y: workArea.y + margin,
        width,
        height: previewHeight + padding * 2,
        frames,
    };
}

/**
 * Where the marker of the current workspace goes at @position, which is a
 * workspace index, or between two of them (1.5) half-way through a switch.
 */
export function markerX(frames, position) {
    let clamped = Math.min(frames.length - 1, Math.max(0, position));
    let from = frames[Math.floor(clamped)].x;
    let to = frames[Math.ceil(clamped)].x;
    return Math.round(from + (to - from) * (clamped - Math.floor(clamped)));
}
