/* chatLocalTools.js
 *
 * The tools of the AI chat that the shell runs itself, as they use what only
 * it has. This module deliberately has no `gi://…` imports so it can be unit
 * tested with plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

const MAX_RESULTS = 8;
const MAX_TEXT = 200;

/** The search of the Praya menu: files, settings and what else apps offer. */
export const SEARCH_TOOL = {
    name: 'gnome_search_files',
    description:
        'Find files and folders on the computer by name (and by what is in them, where ' +
        'that is indexed), the way the search of the desktop does. It also finds ' +
        'settings and other things apps offer. Much faster than `find` in a terminal: ' +
        'use this first.',
    inputSchema: {
        type: 'object',
        properties: {
            query: { type: 'string', description: 'Words of the name, or of the content.' },
        },
        required: ['query'],
    },
    source: 'gnome',
    readOnly: true,
};

/** Tools that put a window on the desktop, by name. */
const OPENING = new Set(['gnome_launch_application', 'gnome_open_with_default']);

/** @returns {boolean} whether a tool is one that opens a window or an app */
export function opensWindow(name) {
    return OPENING.has(name);
}

function short(text) {
    const line = String(text ?? '').replace(/\s+/g, ' ').trim();
    return [...line].length > MAX_TEXT ? `${[...line].slice(0, MAX_TEXT - 1).join('')}…` : line;
}

// A file is told by its address. Others have an id that means nothing outside.
function place(id) {
    if (typeof id !== 'string' || !id.startsWith('file://'))
        return '';
    try {
        return decodeURIComponent(id.slice('file://'.length));
    } catch (e) {
        return id.slice('file://'.length);
    }
}

/**
 * @param {string} query
 * @returns {string[]} the words to search for
 */
export function searchTerms(query) {
    return String(query ?? '').split(/\s+/).filter(Boolean);
}

/**
 * What a search found, as text for the model.
 *
 * @param {object[]} sections - of SearchProviders.query(): {providerName,
 *   providerId, results: [{id, name, description}]}
 * @returns {string}
 */
export function formatSearch(sections) {
    const lines = [];
    for (const section of sections) {
        const results = (section?.results ?? []).filter(result => result?.name || result?.id);
        // The actions of the shell (Restart...) are not what was asked for
        if (results.length === 0 || section.isSystemAction)
            continue;
        lines.push(`${short(section.providerName || section.providerId || 'Other')}:`);
        for (const result of results.slice(0, MAX_RESULTS)) {
            const path = place(result.id);
            const name = short(result.name || result.id);
            const description = short(result.description);
            // The description of a file is its folder
            if (path)
                lines.push(`- ${path}`);
            else
                lines.push(description ? `- ${name}: ${description}` : `- ${name}`);
        }
        if (results.length > MAX_RESULTS)
            lines.push(`- (${results.length - MAX_RESULTS} more)`);
    }
    return lines.length ? lines.join('\n') : 'Nothing was found.';
}

/** Tools after which the calendar app is shown, with what they did. */
const CALENDAR_CHANGES = new Set(
    ['calendar_create_event', 'calendar_update_event', 'calendar_delete_event']);

/** @returns {boolean} whether a tool adds, changes or removes an event */
export function changesCalendar(name) {
    return CALENDAR_CHANGES.has(name);
}

/**
 * The day to show in the calendar app after a change.
 *
 * @param {object} args - of the tool
 * @returns {string} as 2027-01-31, or '' for where the app is
 */
export function calendarDay(args) {
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(String(args?.start ?? '').trim());
    if (!match || Number(match[2]) < 1 || Number(match[2]) > 12 ||
        Number(match[3]) < 1 || Number(match[3]) > 31)
        return '';
    return `${match[1]}-${match[2]}-${match[3]}`;
}
