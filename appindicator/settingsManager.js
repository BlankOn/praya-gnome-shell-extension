// This file is part of the AppIndicator/KStatusNotifierItem GNOME Shell extension
//
// This program is free software; you can redistribute it and/or
// modify it under the terms of the GNU General Public License
// as published by the Free Software Foundation; either version 2
// of the License, or (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License
// along with this program; if not, write to the Free Software
// Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301, USA.

import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';

/**
 * The original extension reads these from GSettings. In Praya they are fixed;
 * this offers the part of the Gio.Settings API the other files use, so that
 * they stay close to the original.
 */
const SETTINGS = Object.freeze({
    'legacy-tray-enabled': true,
    'icon-saturation': 0,
    'icon-brightness': 0,
    'icon-contrast': 0,
    'icon-size': 0,
    'compact-mode-enabled': true,
    'tray-pos': 'right',
    'custom-icons': [],
});

class FixedSettings extends Signals.EventEmitter {
    get_boolean(key) {
        return SETTINGS[key];
    }

    get_int(key) {
        return SETTINGS[key];
    }

    get_double(key) {
        return SETTINGS[key];
    }

    get_string(key) {
        return SETTINGS[key];
    }

    get_value(key) {
        return {deep_unpack: () => SETTINGS[key]};
    }

    get_user_value(_key) {
        return null;
    }
}

const settings = new FixedSettings();

export function getDefaultGSettings() {
    return settings;
}
