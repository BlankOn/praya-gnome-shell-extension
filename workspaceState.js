/* workspaceState.js
 *
 * Pure helpers for the workspace pane. Kept free of GI imports so they can be
 * unit tested with plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

/**
 * Text shown on the Show Desktop counter badge.
 *
 * @param {number} activeIndex Zero-based active workspace index.
 * @returns {string} One-based workspace number.
 */
export function workspaceCounterText(activeIndex) {
    const index = Number.isFinite(activeIndex) ? Math.trunc(activeIndex) : 0;
    return String(Math.max(0, index) + 1);
}

/**
 * Whether a workspace card gets a remove button.
 *
 * Only fixed workspace layouts are removable from the pane; dynamic
 * workspaces keep GNOME Shell's automatic cleanup.
 *
 * @param {object} options
 * @param {boolean} options.dynamicWorkspaces
 * @param {number} options.workspaceCount
 * @param {number} options.index
 * @returns {boolean}
 */
export function canRemoveWorkspace({dynamicWorkspaces, workspaceCount, index}) {
    return !dynamicWorkspaces &&
        Number.isFinite(workspaceCount) &&
        workspaceCount > 1 &&
        Number.isFinite(index) &&
        index >= 0 &&
        index < workspaceCount;
}
