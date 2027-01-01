/* hotCorner.js
 *
 * Pure helpers for overriding GNOME's hot corners.
 *
 * Main.layoutManager.hotCorners is not a list of only GNOME's own HotCorner
 * objects: it has null entries for monitors without a top-left corner, and
 * other extensions push their own hot areas into the same array (Dock!ng's
 * DockNGHotArea has no _toggleOverview). Reading _toggleOverview.bind on
 * those throws and aborts enable(), which leaves the extension in ERROR.
 *
 * This module deliberately has no `gi://…` imports so its logic can be
 * unit tested with plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

// Override every real hot corner in `corners` so it calls `onCornerActivated`
// instead of toggling the overview. Returns what was replaced, for
// restoreHotCornerOverrides().
export function installHotCornerOverrides(corners, onCornerActivated) {
    const originals = [];

    for (const corner of corners) {
        if (!corner)
            continue;

        // Only a GNOME HotCorner has a _toggleOverview to replace.
        if (typeof corner._toggleOverview !== 'function')
            continue;

        originals.push({
            corner,
            originalToggle: corner._toggleOverview.bind(corner),
        });

        corner._toggleOverview = () => onCornerActivated();
    }

    return originals;
}

// Put back the _toggleOverview of every corner that was overridden.
export function restoreHotCornerOverrides(originals) {
    if (!originals)
        return;

    for (const { corner, originalToggle } of originals)
        corner._toggleOverview = originalToggle;
}
