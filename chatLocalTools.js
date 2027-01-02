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
        'use this first. Names are matched word by word: give the words with spaces ' +
        'between them, as the user may say a name differently than it is written ' +
        '("noctua-consolidated" for "Noctua Consolidated FS.xlsx"). Dashes, underscores ' +
        'and capitals do not matter, and when nothing has all the words, what has some ' +
        'of them is given. Before saying that something is not there, search again with ' +
        'fewer words or another spelling.',
    inputSchema: {
        type: 'object',
        properties: {
            query: {
                type: 'string',
                description: 'Words of the name, or of the content, with spaces between them.',
            },
        },
        required: ['query'],
    },
    source: 'gnome',
    readOnly: true,
};

const WINDOW_ID = {
    type: 'integer',
    description: 'The id of the window, from gnome_list_windows.',
};
const WORKSPACE = {
    type: 'integer',
    description: 'The number of the workspace, 1 for the first.',
};

/** The windows and workspaces, which only the shell can get at. */
export const WINDOW_TOOLS = [
    {
        name: 'gnome_list_windows',
        description:
            'The windows that are open: the id, title and app of each, the workspace it ' +
            'is on, and which one has the focus.',
        inputSchema: { type: 'object', properties: {} },
        readOnly: true,
    },
    {
        name: 'gnome_focus_window',
        description: 'Bring a window to the front, going to its workspace.',
        inputSchema: { type: 'object', properties: { id: WINDOW_ID }, required: ['id'] },
    },
    {
        name: 'gnome_move_window_to_workspace',
        description: 'Move a window to another workspace.',
        inputSchema: {
            type: 'object',
            properties: { id: WINDOW_ID, workspace: WORKSPACE },
            required: ['id', 'workspace'],
        },
    },
    {
        name: 'gnome_close_window',
        description:
            'Close a window, as its close button does: the app may ask about what is ' +
            'not saved.',
        inputSchema: { type: 'object', properties: { id: WINDOW_ID }, required: ['id'] },
        alwaysAsk: true,
    },
    {
        name: 'gnome_switch_workspace',
        description: 'Go to another workspace.',
        inputSchema: {
            type: 'object', properties: { workspace: WORKSPACE }, required: ['workspace'],
        },
    },
].map(tool => ({ readOnly: false, alwaysAsk: false, ...tool, source: 'gnome' }));

/** A picture of the screen, for the model to look at. */
export const SCREENSHOT_TOOL = {
    name: 'gnome_take_screenshot',
    description:
        'Take a picture of the whole screen, without this chat on it, and look at it: ' +
        'for what the user points at on their screen ("what is this error?", "what is ' +
        'wrong here?"). The picture goes to the AI provider, so only take it when the ' +
        'user asks about what is on the screen.',
    inputSchema: { type: 'object', properties: {} },
    source: 'gnome',
    readOnly: false,
    alwaysAsk: true,
};

/** All tools that the shell runs itself. */
export const SHELL_TOOLS = [SEARCH_TOOL, ...WINDOW_TOOLS, SCREENSHOT_TOOL];
const SHELL_TOOL_NAMES = new Set(SHELL_TOOLS.map(tool => tool.name));

/** @returns {boolean} whether the shell runs a tool itself */
export function isShellTool(name) {
    return SHELL_TOOL_NAMES.has(name);
}

/**
 * @param {object[]} windows - {id, title, app, workspace (from 1, 0 for all),
 *   focused, minimized}
 * @param {number} workspaces - how many there are
 * @param {number} current - the one shown, from 1
 * @returns {string} for the model
 */
export function formatWindows(windows, workspaces, current) {
    const lines = (windows ?? []).map(w => {
        const marks = [
            w.workspace ? `workspace ${w.workspace}` : 'on all workspaces',
            ...w.focused ? ['has the focus'] : [],
            ...w.minimized ? ['minimized'] : [],
        ];
        return `- ${short(w.title) || '(no title)'} — ${short(w.app) || 'unknown app'} ` +
            `(${marks.join(', ')}) [id ${w.id}]`;
    });
    return [
        lines.length ? lines.join('\n') : 'No window is open.',
        `Workspace ${current} of ${workspaces} is shown.`,
    ].join('\n');
}

/**
 * @param {*} value - what the model gave as the number of a workspace
 * @param {number} count - how many there are
 * @returns {number} its index from 0, or -1 when there is none
 */
export function workspaceIndex(value, count) {
    return Number.isInteger(value) && value >= 1 && value <= count ? value - 1 : -1;
}

/** Tools that put a window on the desktop, by name. */
const OPENING = new Set(['gnome_launch_application', 'gnome_open_with_default',
    'gnome_open_settings', 'gnome_focus_window', 'gnome_switch_workspace', 'mail_draft']);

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

// Of a looser search: the words tried alone, and how short one may be
const MAX_LOOSE_WORDS = 3;
const MIN_LOOSE_WORD = 3;

/**
 * What to search for, from exact to loose: the next is only tried when the one
 * before found nothing. A name is often said differently than it is written:
 * with a dash for a space, or as one word of several.
 *
 * @param {string} query - as the model gave it
 * @returns {string[][]} lists of terms, without doubles
 */
export function searchQueries(query) {
    const given = searchTerms(query);
    // Apart at what is no letter or digit, and where a capital starts a word
    const words = String(query ?? '')
        .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean);
    const loose = [...new Set(words.map(word => word.toLowerCase()))]
        .filter(word => [...word].length >= MIN_LOOSE_WORD)
        .sort((a, b) => b.length - a.length)
        .slice(0, MAX_LOOSE_WORDS);
    const out = [];
    const seen = new Set();
    for (const terms of [given, words, ...words.length > 1 ? loose.map(word => [word]) : []]) {
        const key = terms.join(' ').toLowerCase();
        if (terms.length === 0 || seen.has(key))
            continue;
        seen.add(key);
        out.push(terms);
    }
    return out;
}

/** Whether a search gave something that formatSearch() shows. */
export function foundAny(sections) {
    return (sections ?? []).some(section => !section?.isSystemAction &&
        (section?.results ?? []).some(result => result?.name || result?.id));
}

/**
 * The answer of the tool, when the search as asked found nothing but a looser
 * one did.
 *
 * @param {string[]} asked - the terms as given
 * @param {object[]} tries - {terms, sections} of each looser search that found
 *   something
 */
export function formatLooseSearch(asked, tries) {
    if (tries.length === 0)
        return 'Nothing was found.';
    const lines = [`Nothing has "${short(asked.join(' '))}" as written. The closest by name:`];
    for (const { terms, sections } of tries)
        lines.push('', `With "${short(terms.join(' '))}":`, formatSearch(sections));
    lines.push('', 'Pick what the user most likely means. If several fit, ask which.');
    return lines.join('\n');
}
