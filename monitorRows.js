/* monitorRows.js
 *
 * The rows of workspaces of monitors other than the primary one, and how
 * workspaces are divided when monitors come and go.
 *
 * This module deliberately has no `gi://…` imports so its logic can be unit
 * tested with plain Node. The GNOME Shell glue is in monitorWorkspaces.js.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

// Windows on a workspace that is not the current one of its monitor. They are
// minimized to hide them, which is not what the user did to them.
export const hiddenWindows = new Set();

/**
 * The workspaces of one monitor: objects with a Set of `windows`. Like GNOME's
 * dynamic workspaces, there is always one empty workspace at the end, and
 * others go away when they are empty and not current.
 */
export class WorkspaceRow {
    constructor(groups = [], active = 0) {
        this.workspaces = groups.map(windows => ({ windows: new Set(windows) }));
        this.active = this.workspaces[active] ?? this.workspaces[0] ?? null;
        this.tidy();
    }

    get activeIndex() {
        return this.workspaces.indexOf(this.active);
    }

    // The windows of each workspace that has any
    get groups() {
        return this.workspaces.filter(w => w.windows.size).map(w => [...w.windows]);
    }

    find(window) {
        return this.workspaces.find(w => w.windows.has(window)) ?? null;
    }

    add(window, workspace = this.active) {
        this.find(window)?.windows.delete(window);
        workspace.windows.add(window);
        this.tidy();
    }

    remove(window) {
        let workspace = this.find(window);
        workspace?.windows.delete(window);
        this.tidy();
        return workspace !== null;
    }

    // Add a workspace after the others. It becomes the current one when that
    // is an empty one.
    append(windows) {
        let workspace = { windows: new Set(windows) };
        this.workspaces.splice(this.workspaces.length - 1, 0, workspace);
        if (!this.active.windows.size)
            this.active = workspace;
        this.tidy();
        return workspace;
    }

    // Take a workspace out. When it was the current one, its neighbour is next.
    take(workspace) {
        let index = this.workspaces.indexOf(workspace);
        if (index < 0)
            return;
        this.workspaces.splice(index, 1);
        if (this.active === workspace) {
            let next = this.workspaces[index];
            this.active = (next?.windows.size ? next : this.workspaces[index - 1]) ??
                next ?? null;
        }
        this.tidy();
    }

    tidy() {
        this.workspaces = this.workspaces.filter(
            w => w.windows.size || w === this.active);
        if (!this.workspaces.length || this.workspaces.at(-1).windows.size)
            this.workspaces.push({ windows: new Set() });
        this.active ??= this.workspaces[0];
    }
}

/**
 * Divide the workspaces over the monitors after some came or went.
 *
 * @rows maps each monitor there was to its `groups` (of windows, one per
 * workspace that has any) and the index of the `active` group, -1 for none.
 * The result has the same for each of @monitors.
 *
 * Workspaces of a monitor that is gone go to the primary one. New monitors
 * each get an even share of the workspaces of the monitor that was primary,
 * from the end.
 */
export function divideWorkspaces({ rows, monitors, primary, previousPrimary }) {
    let result = new Map(monitors.map(m => [m, {
        groups: [...rows.get(m)?.groups ?? []],
        active: rows.get(m)?.active ?? -1,
    }]));

    for (let [monitor, row] of rows) {
        if (result.has(monitor))
            continue;
        let target = result.get(primary);
        if (target.active < 0 && row.active >= 0)
            target.active = target.groups.length + row.active;
        target.groups.push(...row.groups);
    }

    let added = monitors.filter(m => !rows.has(m));
    let donor = result.get(rows.has(previousPrimary) && result.has(previousPrimary)
        ? previousPrimary : primary);
    let share = Math.floor(donor.groups.length / (added.length + 1));
    if (!share)
        return result;

    // From the last monitor back, so the order stays the same
    for (let monitor of added.reverse()) {
        let target = result.get(monitor);
        // The primary monitor itself can be new, with all of them on it now
        if (target === donor)
            continue;
        let start = donor.groups.length - share;
        target.groups = donor.groups.splice(start);
        // Whatever was in front of the user stays in front
        target.active = Math.max(0, donor.active - start);
        donor.active = Math.min(donor.active, start - 1);
    }
    return result;
}

/**
 * The offset of something @size long in @to, with the same share of the free
 * space on either side as it has at @offset in @from.
 */
export function placeWithin(offset, size, from, to) {
    let share = from > size ? Math.min(1, Math.max(0, offset / (from - size))) : 0;
    return Math.round(Math.max(0, to - size) * share);
}
