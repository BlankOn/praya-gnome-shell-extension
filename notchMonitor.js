/* notchMonitor.js
 *
 * Finds the notch of the display the panel is on, if it has one. The
 * geometry itself is in notch.js.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    parseCornerRadius,
    parseCutoutGeometry,
    parseDeviceTreeCutout,
    projectNotch,
} from './notch.js';

const DRM_PATH = '/sys/class/drm';
const DEVICE_TREE_PATH = '/sys/firmware/devicetree/base';

// Contents of a file, or null when it cannot be read: most computers have
// none of these.
function readBytes(path) {
    try {
        return Gio.File.new_for_path(path).load_contents(null)[1];
    } catch {
        return null;
    }
}

// A property of the built-in display in the device tree, or null
function readDisplayProperty(name) {
    let alias = readBytes(`${DEVICE_TREE_PATH}/aliases/dcp`);
    let node = alias ? new TextDecoder().decode(alias).split('\0')[0] : '';
    return node.startsWith('/') ? readBytes(`${DEVICE_TREE_PATH}${node}/${name}`) : null;
}

function readDeviceTreeCutout() {
    return parseDeviceTreeCutout(
        readDisplayProperty('apple,panel-cutout'), readDisplayProperty('apple,notch-height'));
}

function readCutout(connector) {
    let names = [];
    try {
        let children = Gio.File.new_for_path(DRM_PATH).enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NONE, null);
        for (let info; (info = children.next_file(null));)
            names.push(info.get_name());
        children.close(null);
    } catch {
        return null;
    }

    for (let name of names) {
        if (!/^card\d+-/.test(name) || name.replace(/^card\d+-/, '') !== connector)
            continue;
        let bytes = readBytes(`${DRM_PATH}/${name}/cutout_geometry`);
        let cutout = bytes && parseCutoutGeometry(new TextDecoder().decode(bytes));
        if (cutout)
            return cutout;
    }
    return readDeviceTreeCutout();
}

// The notch on the primary monitor, relative to that monitor, or null. With the
// radius of the corners of the display.
export function findNotch() {
    let monitor = Main.layoutManager.primaryMonitor;
    let logical = global.backend.get_monitor_manager().get_logical_monitors()
        .find(l => l.get_number() === Main.layoutManager.primaryIndex);
    if (!monitor || !logical)
        return null;

    // Only a built-in display that is not mirrored to another one. When it is
    // turned on its side, projectNotch() finds that the shape does not match.
    let displays = logical.get_monitors();
    if (displays.length !== 1 || !displays[0].is_builtin())
        return null;

    let cutout = readCutout(displays[0].get_connector());
    let notch = projectNotch(cutout, monitor.width, monitor.height);
    if (!notch)
        return null;
    let radius = parseCornerRadius(readDisplayProperty('apple,panel-corner-radius'));
    return {
        ...notch,
        cornerRadius: radius * monitor.width / cutout.panelWidth,
    };
}
