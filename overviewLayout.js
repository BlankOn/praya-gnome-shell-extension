/* overviewLayout.js
 *
 * Pure geometry for showing the Praya panel next to GNOME's overview.
 *
 * This module deliberately has no `gi://…` imports so its logic can be unit
 * tested with plain Node. The GNOME Shell glue lives in overviewPanel.js.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

// How much of the room beside the panel the current workspace may take. The
// rest is split between both sides, where the neighbouring workspaces peek in.
export const WORKSPACE_WIDTH_RATIO = 0.82;

export function clampProgress(value) {
    return Math.min(1, Math.max(0, value));
}

// Position and opacity of the panel, from hidden (0) to in place (1).
export function panelStateForProgress(value, shownX, width) {
    let progress = clampProgress(value);
    return {
        x: Math.round(shownX - width * (1 - progress)),
        opacity: Math.round(255 * progress),
    };
}

// The box GNOME centres the current workspace in, to the right of the panel.
//
// @top is where the free area starts and @height how much of it there is.
// GNOME derives the workspace's width from the height of this box, so a
// smaller workspace is made by lowering the height.
export function workspacesBox({
    width, top, height, panelExtent, dashHeight, thumbnailsHeight, spacing, aspect,
}) {
    let boxWidth = Math.max(1, width - panelExtent);
    let above = thumbnailsHeight + spacing;
    let available = Math.max(1, height - above - dashHeight - spacing);

    let workspaceWidth = Math.min(
        available * aspect, boxWidth * WORKSPACE_WIDTH_RATIO);
    let boxHeight = workspaceWidth / aspect;

    return {
        x: panelExtent,
        y: Math.round(top + above + (available - boxHeight) / 2),
        width: boxWidth,
        height: Math.round(boxHeight),
    };
}
