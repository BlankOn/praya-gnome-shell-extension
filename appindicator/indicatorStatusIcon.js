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

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Panel from 'resource:///org/gnome/shell/ui/panel.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import * as AppIndicator from './appIndicator.js';
import * as SettingsManager from './settingsManager.js';
import * as Util from './util.js';
import * as DBusMenu from './dbusMenu.js';
import {trayWindowGeometry} from './trayGeometry.js';

const DEFAULT_ICON_SIZE = Panel.PANEL_ICON_SIZE || 16;

function getClutterSettings() {
    // When we will depend on GNOME 47 we can just use Clutter.Actor.get_context()
    try {
        const clutterContext = global.stage.context;
        return clutterContext.get_settings();
    } catch {
        return Clutter.Settings.get_default();
    }
}

export function addIconToPanel(statusIcon) {
    if (!(statusIcon instanceof BaseStatusIcon))
        throw TypeError(`Unexpected icon type: ${statusIcon}`);

    const settings = SettingsManager.getDefaultGSettings();
    const indicatorId = `praya-appindicator-${statusIcon.uniqueId}`;

    const currentIcon = Main.panel.statusArea[indicatorId];
    if (currentIcon) {
        if (currentIcon !== statusIcon)
            currentIcon.destroy();

        Main.panel.statusArea[indicatorId] = null;
    }

    // Left of the quick settings, which Praya keeps next to the clock.
    const quickSettings = Main.panel.statusArea.quickSettings?.container;
    const position = Main.panel._rightBox.get_children().indexOf(quickSettings);
    Main.panel.addToStatusArea(indicatorId, statusIcon, Math.max(position, 0),
        settings.get_string('tray-pos'));

    Util.connectSmart(settings, 'changed::tray-pos', statusIcon, () =>
        addIconToPanel(statusIcon));
}

export function getTrayIcons() {
    return Object.values(Main.panel.statusArea).filter(
        i => i instanceof IndicatorStatusTrayIcon);
}

export function getAppIndicatorIcons() {
    return Object.values(Main.panel.statusArea).filter(
        i => i instanceof IndicatorStatusIcon);
}

export const BaseStatusIcon = GObject.registerClass(
class IndicatorBaseStatusIcon extends PanelMenu.Button {
    _init(menuAlignment, nameText, iconActor, dontCreateMenu) {
        super._init(menuAlignment, nameText, dontCreateMenu);

        const settings = SettingsManager.getDefaultGSettings();
        Util.connectSmart(settings, 'changed::icon-opacity', this, this._updateOpacity);
        this.connect('notify::hover', () => this._onHoverChanged());

        if (!super._onDestroy)
            this.connect('destroy', () => this._onDestroy());

        this._box = new St.BoxLayout({style_class: 'panel-status-indicators-box'});
        this.add_child(this._box);

        this._setIconActor(iconActor);
        this._showIfReady();

        this.set_style(IndicatorBaseStatusIcon.DEFAULT_STYLE);
    }

    _setIconActor(icon) {
        if (!(icon instanceof Clutter.Actor))
            throw new Error(`${icon} is not a valid actor`);

        if (this._icon && this._icon !== icon)
            this._icon.destroy();

        this._icon = icon;
        this._updateEffects();
        this._monitorIconEffects();

        if (this._icon) {
            this._box.add_child(this._icon);
            const id = this._icon.connect('destroy', () => {
                this._icon.disconnect(id);
                this._icon = null;
                this._monitorIconEffects();
            });
        }
    }

    _onDestroy() {
        if (this._icon)
            this._icon.destroy();

        if (super._onDestroy)
            super._onDestroy();
    }

    isReady() {
        throw new GObject.NotImplementedError('isReady() in %s'.format(this.constructor.name));
    }

    get icon() {
        return this._icon;
    }

    get uniqueId() {
        throw new GObject.NotImplementedError('uniqueId in %s'.format(this.constructor.name));
    }

    _showIfReady() {
        this.visible = this.isReady();
    }

    _onHoverChanged() {
        if (this.hover) {
            this.opacity = 255;
            if (this._icon)
                this._icon.remove_effect_by_name('desaturate');
        } else {
            this._updateEffects();
        }
    }

    _updateOpacity() {
        const settings = SettingsManager.getDefaultGSettings();
        const userValue = settings.get_user_value('icon-opacity');
        if (userValue)
            this.opacity = userValue.unpack();
        else
            this.opacity = 255;
    }

    _updateEffects() {
        this._updateOpacity();

        if (this._icon) {
            this._updateSaturation();
            this._updateBrightnessContrast();
        }
    }

    _monitorIconEffects() {
        const settings = SettingsManager.getDefaultGSettings();
        const monitoring = !!this._iconSaturationIds;

        if (!this._icon && monitoring) {
            Util.disconnectSmart(settings, this, this._iconSaturationIds);
            delete this._iconSaturationIds;

            Util.disconnectSmart(settings, this, this._iconBrightnessIds);
            delete this._iconBrightnessIds;

            Util.disconnectSmart(settings, this, this._iconContrastIds);
            delete this._iconContrastIds;

            Util.disconnectSmart(settings, this, this._compactModeEnabledIds);
            delete this._compactModeEnabledIds;
        } else if (this._icon && !monitoring) {
            this._iconSaturationIds =
                Util.connectSmart(settings, 'changed::icon-saturation', this,
                    this._updateSaturation);
            this._iconBrightnessIds =
                Util.connectSmart(settings, 'changed::icon-brightness', this,
                    this._updateBrightnessContrast);
            this._iconContrastIds =
                Util.connectSmart(settings, 'changed::icon-contrast', this,
                    this._updateBrightnessContrast);
            this._compactModeEnabledIds =
                Util.connectSmart(settings, 'changed::compact-mode-enabled', this,
                    this._updateCompactMode);
        }
    }

    static get DEFAULT_STYLE() {
        const settings = SettingsManager.getDefaultGSettings();
        if (!settings.get_boolean('compact-mode-enabled'))
            return null; // drop to default -natural-hpadding.

        return '-natural-hpadding: 10px';
    }

    _updateCompactMode() {
        this._icon.set_style(AppIndicator.IconActor.DEFAULT_STYLE);
        this.set_style(IndicatorBaseStatusIcon.DEFAULT_STYLE);
    }

    _updateSaturation() {
        const settings = SettingsManager.getDefaultGSettings();
        const desaturationValue = settings.get_double('icon-saturation');
        let desaturateEffect = this._icon.get_effect('desaturate');

        if (desaturationValue > 0) {
            if (!desaturateEffect) {
                desaturateEffect = new Clutter.DesaturateEffect();
                this._icon.add_effect_with_name('desaturate', desaturateEffect);
            }
            desaturateEffect.set_factor(desaturationValue);
        } else if (desaturateEffect) {
            this._icon.remove_effect(desaturateEffect);
        }
    }

    _updateBrightnessContrast() {
        const settings = SettingsManager.getDefaultGSettings();
        const brightnessValue = settings.get_double('icon-brightness');
        const contrastValue = settings.get_double('icon-contrast');
        let brightnessContrastEffect = this._icon.get_effect('brightness-contrast');

        if (brightnessValue !== 0 | contrastValue !== 0) {
            if (!brightnessContrastEffect) {
                brightnessContrastEffect = new Clutter.BrightnessContrastEffect();
                this._icon.add_effect_with_name('brightness-contrast', brightnessContrastEffect);
            }
            brightnessContrastEffect.set_brightness(brightnessValue);
            brightnessContrastEffect.set_contrast(contrastValue);
        } else if (brightnessContrastEffect) {
            this._icon.remove_effect(brightnessContrastEffect);
        }
    }
});

/*
 * IndicatorStatusIcon implements an icon in the system status area
 */
export const IndicatorStatusIcon = GObject.registerClass(
class IndicatorStatusIcon extends BaseStatusIcon {
    _init(indicator) {
        super._init(0.5, indicator.accessibleName,
            new AppIndicator.IconActor(indicator, DEFAULT_ICON_SIZE));

        // Disable upstream's click gesture and fall back to vfunc_button_press_event etc.
        this._clickGesture?.set_enabled(false);

        this._indicator = indicator;

        this._lastClickTime = -1;
        this._lastClickX = -1;
        this._lastClickY = -1;

        this._box.add_style_class_name('appindicator-box');

        Util.connectSmart(this._indicator, 'ready', this, this._showIfReady);
        Util.connectSmart(this._indicator, 'menu', this, this._updateMenu);
        Util.connectSmart(this._indicator, 'label', this, this._updateLabel);
        Util.connectSmart(this._indicator, 'status', this, this._updateStatus);
        Util.connectSmart(this._indicator, 'reset', this, () => {
            this._updateStatus();
            this._updateLabel();
        });
        Util.connectSmart(this._indicator, 'accessible-name', this, () =>
            this.set_accessible_name(this._indicator.accessibleName));
        Util.connectSmart(this._indicator, 'destroy', this, () => this.destroy());

        this.connect('notify::visible', () => this._updateMenu());
        this.menu.connect('open-state-changed', (_menu, isOpen) =>
            this._onMenuOpenStateChanged(isOpen));

        this._showIfReady();
    }

    _onDestroy() {
        if (this._menuClient) {
            this._menuClient.disconnect(this._menuReadyId);
            this._menuClient.destroy();
            this._menuClient = null;
        }

        super._onDestroy();
    }

    get uniqueId() {
        return this._indicator.uniqueId;
    }

    isReady() {
        return this._indicator && this._indicator.isReady;
    }

    _updateLabel() {
        const {label} = this._indicator;
        if (label) {
            if (!this._label || !this._labelBin) {
                this._labelBin = new St.Bin({
                    yAlign: Clutter.ActorAlign.CENTER,
                });
                this._label = new St.Label();
                Util.addActor(this._labelBin, this._label);
                Util.addActor(this._box, this._labelBin);
            }
            this._label.set_text(label);
            if (!this._box.contains(this._labelBin))
                Util.addActor(this._box, this._labelBin); // FIXME: why is it suddenly necessary?
        } else if (this._label) {
            this._labelBin.destroy_all_children();
            Util.removeActor(this._box, this._labelBin);
            this._labelBin.destroy();
            delete this._labelBin;
            delete this._label;
        }
    }

    _updateStatus() {
        const wasVisible = this.visible;
        this.visible = this._indicator.status !== AppIndicator.SNIStatus.PASSIVE;

        if (this.visible !== wasVisible)
            this._indicator.checkAlive().catch(logError);
    }

    _updateMenu() {
        if (this._menuClient) {
            this._menuClient.disconnect(this._menuReadyId);
            this._menuClient.destroy();
            this._menuClient = null;
            this.menu.removeAll();
        }

        if (this.visible && this._indicator.menuPath) {
            this._menuClient = new DBusMenu.Client(this._indicator.busName,
                this._indicator.menuPath, this._indicator);

            if (this._menuClient.isReady)
                this._menuClient.attachToMenu(this.menu);

            this._menuReadyId = this._menuClient.connect('ready-changed', () => {
                if (this._menuClient.isReady)
                    this._menuClient.attachToMenu(this.menu);
                else
                    this._updateMenu();
            });
        }
    }

    _showIfReady() {
        if (!this.isReady())
            return;

        this._updateLabel();
        this._updateStatus();
        this._updateMenu();
    }

    _updateClickCount(event) {
        const [x, y] = event.get_coords();
        const time = event.get_time();
        const {doubleClickDistance, doubleClickTime} = getClutterSettings();

        if (time > (this._lastClickTime + doubleClickTime) ||
            (Math.abs(x - this._lastClickX) > doubleClickDistance) ||
            (Math.abs(y - this._lastClickY) > doubleClickDistance))
            this._clickCount = 0;

        this._lastClickTime = time;
        this._lastClickX = x;
        this._lastClickY = y;

        this._clickCount = (this._clickCount % 2) + 1;

        return this._clickCount;
    }

    // FIXME: Add a double click gesture handle when we can depend on GNOME 49.
    _maybeHandleDoubleClick(event) {
        if (this._indicator.supportsActivation === false)
            return Clutter.EVENT_PROPAGATE;

        if (event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;

        if (this._updateClickCount(event) === 2) {
            this._indicator.open(...event.get_coords(), event.get_time());
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    // Open it right away, as the other menus in the panel. The second click
    // of a double click then goes to the menu, which closes: see
    // _onMenuOpenStateChanged().
    _openMenu(event) {
        const [x, y] = event.get_coords();
        this._menuOpened = {x, y, time: GLib.get_monotonic_time()};
        this.menu.toggle();

        // GNOME ignores clicks until the menu has faded in, which would lose
        // the second click of a fast double-click
        const pointer = this.menu._boxPointer;
        if (typeof pointer?._muteInput === 'boolean')
            pointer._muteInput = false; // GNOME 50
        else if (pointer?._muteInput)
            pointer._muteInput.enabled = false; // GNOME 51 and later
    }

    _onMenuOpenStateChanged(isOpen) {
        if (isOpen || !this._menuOpened)
            return;

        const opened = this._menuOpened;
        this._menuOpened = null;
        const {doubleClickDistance, doubleClickTime} = getClutterSettings();
        const [x, y] = global.get_pointer();
        if (GLib.get_monotonic_time() - opened.time > doubleClickTime * 1000 ||
            Math.abs(x - opened.x) > doubleClickDistance ||
            Math.abs(y - opened.y) > doubleClickDistance)
            return;

        this._lastClickTime = -1;
        this._indicator.open(x, y, global.get_current_time());
    }

    vfunc_event(event) {
        if (this.menu.numMenuItems && event.type() === Clutter.EventType.TOUCH_BEGIN)
            this.menu.toggle();

        return Clutter.EVENT_PROPAGATE;
    }

    vfunc_button_press_event(event) {
        // if middle mouse button clicked send SecondaryActivate dbus event and do not show appindicator menu
        if (event.get_button() === Clutter.BUTTON_MIDDLE) {
            if (Main.panel.menuManager.activeMenu)
                Main.panel.menuManager._closeMenu(true, Main.panel.menuManager.activeMenu);
            this._indicator.secondaryActivate(event.get_time(), ...event.get_coords());
            return Clutter.EVENT_STOP;
        }

        if (event.get_button() === Clutter.BUTTON_SECONDARY) {
            this.menu.toggle();
            return Clutter.EVENT_PROPAGATE;
        }

        const doubleClickHandled = this._maybeHandleDoubleClick(event);
        if (doubleClickHandled === Clutter.EVENT_PROPAGATE &&
            event.get_button() === Clutter.BUTTON_PRIMARY &&
            this.menu.numMenuItems) {
            if (this._indicator.supportsActivation !== false)
                this._openMenu(event);
            else
                this.menu.toggle();
        }

        return Clutter.EVENT_PROPAGATE;
    }

    vfunc_scroll_event(event) {
        // Since Clutter 1.10, clutter will always send a smooth scrolling event
        // with explicit deltas, no matter what input device is used
        // In fact, for every scroll there will be a smooth and non-smooth scroll
        // event, and we can choose which one we interpret.
        if (event.get_scroll_direction() === Clutter.ScrollDirection.SMOOTH) {
            const [dx, dy] = event.get_scroll_delta();

            this._indicator.scroll(dx, dy);
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }
});

/*
 * An icon in the legacy (XEmbed) tray, used by apps that cannot reach the
 * session bus, such as those running as root.
 *
 * Shell.TrayIcon copies its own position and size to the X11 window of the
 * icon as they are, but with a scaled display Xwayland has its own, larger
 * coordinates: the app then drew its icon into a window that is too small
 * (it looked cropped), and opened its menu at half of the way to the icon.
 *
 * So the Shell.TrayIcon is not shown. It is kept, invisible, at the position
 * and size its X11 window should have, and the panel shows a clone of that
 * window instead.
 */
export const IndicatorStatusTrayIcon = GObject.registerClass(
class IndicatorTrayIcon extends BaseStatusIcon {
    _init(trayIcon) {
        super._init(0.5, trayIcon.wm_class, new Clutter.Clone({
            xAlign: Clutter.ActorAlign.CENTER,
            yAlign: Clutter.ActorAlign.CENTER,
        }), true);
        this._trayIcon = trayIcon;
        Util.Logger.debug(`Adding legacy tray icon ${this.uniqueId}`);
        this._box.add_style_class_name('appindicator-trayicons-box');
        this.add_style_class_name('appindicator-icon');
        this.add_style_class_name('tray-icon');

        // Invisible but not hidden, since hidden actors get no allocation,
        // which is what moves the X11 window.
        this._holder = new Clutter.Actor({
            name: 'prayaTrayIconHolder',
            opacity: 0,
            reactive: false,
            width: 0,
            height: 0,
        });
        this._holder.add_child(trayIcon);
        Main.layoutManager.uiGroup.add_child(this._holder);

        // The window of the icon appears a bit later than the icon.
        trayIcon.bind_property('source', this._icon, 'source',
            GObject.BindingFlags.SYNC_CREATE);
        Util.connectSmart(trayIcon, 'notify::source', this, this._queueSyncWindow);

        this.connect('button-press-event', (_actor, _event) => {
            this.add_style_pseudo_class('active');
            return Clutter.EVENT_PROPAGATE;
        });
        this.connect('button-release-event', (_actor, event) => {
            this._trayIcon.click(event);
            this.remove_style_pseudo_class('active');
            return Clutter.EVENT_PROPAGATE;
        });
        this.connect('key-press-event', (_actor, event) => {
            this.add_style_pseudo_class('active');
            this._trayIcon.click(event);
            return Clutter.EVENT_PROPAGATE;
        });
        this.connect('key-release-event', (_actor, event) => {
            this._trayIcon.click(event);
            this.remove_style_pseudo_class('active');
            return Clutter.EVENT_PROPAGATE;
        });

        Util.connectSmart(trayIcon, 'destroy', this, () => {
            this._trayIcon = null;
            this.destroy();
        });

        // Everything that can move the icon on the screen.
        [this._icon, this.container, Main.panel._rightBox, Main.layoutManager.panelBox].forEach(
            actor => Util.connectSmart(actor, 'notify::allocation', this, this._queueSyncWindow));
        this.connect('notify::hover', () => this._queueSyncWindow());
        this._monitorsChangedId = Main.layoutManager.connect('monitors-changed',
            () => this._queueSyncWindow());

        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        Util.connectSmart(themeContext, 'notify::scale-factor', this, () =>
            this._updateIconSize());

        this._updateIconSize();
    }

    _onDestroy() {
        Main.layoutManager.disconnect(this._monitorsChangedId);
        if (this._syncLaterId) {
            global.compositor.get_laters().remove(this._syncLaterId);
            this._syncLaterId = 0;
        }

        this._holder.destroy();
        this._trayIcon = null;

        super._onDestroy();
    }

    isReady() {
        return !!this._icon;
    }

    get trayIcon() {
        return this._trayIcon;
    }

    get uniqueId() {
        return `legacy:${this._trayIcon.wm_class}:${this._trayIcon.pid}`;
    }

    vfunc_navigate_focus(from, direction) {
        this.grab_key_focus();
        return super.vfunc_navigate_focus(from, direction);
    }

    vfunc_leave_event(event) {
        this.remove_style_pseudo_class('active');
        return super.vfunc_leave_event(event);
    }

    _updateIconSize() {
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        this.height = -1;
        this._icon.set_size(DEFAULT_ICON_SIZE * scaleFactor, DEFAULT_ICON_SIZE * scaleFactor);
        this._queueSyncWindow();
    }

    // Not right away: this is called in the middle of a layout, where actors
    // cannot be moved.
    _queueSyncWindow() {
        if (this._syncLaterId)
            return;

        this._syncLaterId = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => {
                this._syncLaterId = 0;
                this._syncWindow();
                return GLib.SOURCE_REMOVE;
            });
    }

    _syncWindow() {
        const window = this._trayIcon?.source?.meta_window;
        if (!window || !this._icon)
            return;

        const [x, y] = this._icon.get_transformed_position();
        const geometry = trayWindowGeometry({x, y, size: this._icon.width}, (px, py) => {
            const rect = window.stage_to_protocol_rect(
                new Mtk.Rectangle({x: px, y: py, width: 1, height: 1}));
            return [rect.x, rect.y];
        });
        if (!geometry)
            return;

        this._trayIcon.set_position(geometry.x, geometry.y);
        this._trayIcon.set_size(geometry.size, geometry.size);
    }
});
