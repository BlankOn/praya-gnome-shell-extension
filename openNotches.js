/* openNotches.js
 *
 * Only one of the things that grow out of the top bar is open at a time: the
 * one that opens closes the others. This module deliberately has no `gi://…`
 * imports so it can be unit tested with plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

const open = new Map();

/**
 * Tell that something opened. The others are closed.
 *
 * @param {object} owner - what opened
 * @param {Function} close - closes it
 */
export function notchOpened(owner, close) {
    for (const [other, closeOther] of [...open]) {
        if (other === owner)
            continue;
        open.delete(other);
        try {
            closeOther();
        } catch (e) {
            // One that fails to close must not keep the new one from opening
        }
    }
    open.set(owner, close);
}

/** Tell that something closed. */
export function notchClosed(owner) {
    open.delete(owner);
}
