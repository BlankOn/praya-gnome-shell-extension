/* notch.js
 *
 * Pure geometry for keeping the taskbar clear of a display notch.
 *
 * Reading and projecting the notch follows Aurora Top Bar
 * (https://github.com/aurora-silicon/fedora-aurora),
 * Copyright (c) 2026 Ryan Murray <ryan@aurorasilicon.org>.
 *
 * This module deliberately has no `gi://…` imports so its logic can be unit
 * tested with plain Node. The GNOME Shell glue lives in notchMonitor.js.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

// Space kept free on either side of the notch, in logical pixels. It clears
// the glow of the camera and microphone privacy outline drawn around it.
export const NOTCH_CLEARANCE = 8;

function validCutout(cutout) {
    let { panelWidth, panelHeight, x, width, rows } = cutout;
    let valid = panelWidth > 0 && panelHeight > 0 && width > 0 &&
        x + width <= panelWidth && rows > 0 && rows < panelHeight;
    return valid ? cutout : null;
}

// Parse /sys/class/drm/card*-eDP-*/cutout_geometry, in native pixels:
//   panel_width panel_height x y width height top_radius bottom_radius notch_rows
export function parseCutoutGeometry(text) {
    let items = String(text ?? '').trim().split(/\s+/);
    if (items.length !== 9 || items.some(item => !/^\d+$/.test(item)))
        return null;
    let [panelWidth, panelHeight, x, , width, , , , rows] = items.map(Number);
    return validCutout({ panelWidth, panelHeight, x, width, rows });
}

// The same from the device tree, for kernels without cutout_geometry:
// apple,panel-cutout (the first 8 values) and apple,notch-height, big-endian.
export function parseDeviceTreeCutout(cutoutBytes, heightBytes) {
    if (cutoutBytes?.length !== 32 || heightBytes?.length !== 4)
        return null;
    let read = (bytes, index) => new DataView(
        bytes.buffer, bytes.byteOffset, bytes.length).getUint32(index * 4, false);
    return validCutout({
        panelWidth: read(cutoutBytes, 0),
        panelHeight: read(cutoutBytes, 1),
        x: read(cutoutBytes, 2),
        width: read(cutoutBytes, 4),
        rows: read(heightBytes, 0),
    });
}

// Where the notch is on a monitor of the given logical size, clearance
// included. Null when the notch is not part of the picture: the display can
// also run without the rows beside the notch.
export function projectNotch(cutout, monitorWidth, monitorHeight) {
    if (!cutout || !(monitorWidth > 0) || !(monitorHeight > 0))
        return null;

    let scale = monitorWidth / cutout.panelWidth;
    // Rounding can move each edge by a pixel
    if (Math.abs(monitorHeight - cutout.panelHeight * scale) > 2)
        return null;

    return {
        left: Math.floor(cutout.x * scale) - NOTCH_CLEARANCE,
        right: Math.ceil((cutout.x + cutout.width) * scale) + NOTCH_CLEARANCE,
        height: Math.ceil(cutout.rows * scale - 1e-6),
    };
}

// The notch as seen from the other edge, for right-to-left layouts.
export function mirrorNotch(notch, monitorWidth) {
    return {
        ...notch,
        left: monitorWidth - notch.right,
        right: monitorWidth - notch.left,
    };
}

// Split a taskbar starting at @start into the part before the notch and the
// gap over it. Null when it starts past the notch, so nothing is in the way.
export function splitAtNotch(start, notch) {
    if (start >= notch.right)
        return null;
    return {
        before: Math.max(0, Math.floor(notch.left - start)),
        gap: Math.ceil(notch.right - Math.max(notch.left, start)),
    };
}

function rowWidth(widths, spacing) {
    return widths.reduce((sum, width) => sum + width, 0) +
        spacing * Math.max(0, widths.length - 1);
}

// Widen @widths towards @full, the narrowest first, to fill @available.
function fillRow(widths, full, spacing, available) {
    let widen = limit => widths.map((width, i) => Math.max(width, Math.min(full[i], limit)));
    let limit = Math.max(0, ...full);
    while (limit > 0 && rowWidth(widen(limit), spacing) > available)
        limit--;
    return widen(limit);
}

// How many of @widths fit in @available
function countFitting(widths, spacing, available) {
    let count = 0;
    let used = 0;
    while (count < widths.length && used + widths[count] <= available)
        used += widths[count++] + spacing;
    return count;
}

// Widths for a row of buttons that runs on past the notch: @before is the room
// before it and @after the room after it. The buttons on both sides are
// narrowed alike, from @full down to @min, until all of them fit. When even
// that is not enough they stay at @min, and the row has to be scrolled.
//
// Otherwise a button is narrowed only to get one more in before the notch, and
// to no less than @readable.
//
// @count buttons go before the notch, and @pad is the space to add after them
// so that the next one starts right at the notch instead of across it.
export function fitAroundNotch({ full, min, spacing, before, after, readable }) {
    let narrowest = Math.min(...min);
    let limit = Math.max(0, ...full);
    let widths, count;
    for (;; limit--) {
        widths = full.map((width, i) => Math.max(min[i], Math.min(width, limit)));
        count = countFitting(widths, spacing, before);
        // Narrowed buttons can fill the room by getting wider again instead
        if (count < widths.length && rowWidth(full.slice(0, count), spacing) < before) {
            let squeezed = widths.slice(0, count + 1)
                .map((width, i) => Math.max(min[i], Math.min(width, readable)));
            if (limit >= readable && rowWidth(squeezed, spacing) <= before) {
                widths.splice(0, count + 1, ...squeezed);
                count++;
            }
        }
        if (rowWidth(widths.slice(count), spacing) <= after || limit <= narrowest)
            break;
    }

    let head = fillRow(widths.slice(0, count), full.slice(0, count), spacing, before);
    let tail = widths.slice(count);
    if (rowWidth(tail, spacing) <= after)
        tail = fillRow(tail, full.slice(count), spacing, after);
    let used = head.reduce((sum, width) => sum + width + spacing, 0);
    return {
        widths: [...head, ...tail],
        count,
        pad: tail.length > 0 ? before - used : 0,
    };
}

// Where to show a button that is @x into the visible part of the row. The part
// of the row past @before is shifted by @gap, over the notch. A button across
// the edge is shown in two pieces: the larger one is the button itself, @rest
// the other. Each is {shift, from, to}, the last two being the piece to show.
export function placeAtNotch(x, width, { before, gap }) {
    let cut = Math.min(width, Math.max(0, before - x));
    let first = { shift: 0, from: 0, to: cut };
    let second = { shift: gap, from: cut, to: width };
    if (cut === width)
        return { main: first, rest: null };
    if (cut === 0)
        return { main: second, rest: null };
    return cut >= width / 2
        ? { main: first, rest: second }
        : { main: second, rest: first };
}
