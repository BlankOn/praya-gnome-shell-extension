/* others.js
 *
 * Only one extension at a time can show app indicators: apps register with
 * the owner of a single D-Bus name, and X11 has a single tray. Praya leaves
 * it to a separate indicator extension while one is on.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

export const OTHER_INDICATOR_UUIDS = [
    'appindicatorsupport@rgcjonas.gmail.com',
    'ubuntu-appindicators@ubuntu.com',
];

/**
 * Whether one of the other indicator extensions is on. @stateOf returns the
 * state name of an extension ('ACTIVE', 'INACTIVE', ...) or null when it is
 * not installed; @enabled and @disabled are the org.gnome.shell lists. One
 * that is about to start, or has not finished stopping, counts as on.
 */
export function otherIndicatorsOn(stateOf, enabled, disabled = []) {
    return OTHER_INDICATOR_UUIDS.some(uuid => {
        let state = stateOf(uuid);
        if (['ACTIVE', 'ACTIVATING', 'DEACTIVATING'].includes(state))
            return true;
        if (state === null || ['ERROR', 'OUT_OF_DATE', 'UNINSTALLED'].includes(state))
            return false;
        return enabled.includes(uuid) && !disabled.includes(uuid);
    });
}
