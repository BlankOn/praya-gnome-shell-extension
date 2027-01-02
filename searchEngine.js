/* searchEngine.js
 *
 * Pure helpers for the "search the web" fallback in the Praya search box.
 *
 * This module deliberately has no `gi://…` imports so its logic can be
 * unit tested with plain Node. The preference that selects the engine lives
 * in services.json and is edited from praya-preferences.py, which keeps the
 * same engine keys (see test_praya_preferences.py).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

// Preset engines, as URL templates. `%s` marks where the encoded query goes.
// The keys must stay in sync with SEARCH_ENGINES in praya-preferences.py.
export const SEARCH_ENGINES = {
    google: 'https://www.google.com/search?q=%s',
    duckduckgo: 'https://duckduckgo.com/?q=%s',
    bing: 'https://www.bing.com/search?q=%s',
    yahoo: 'https://search.yahoo.com/search?p=%s',
};

export const DEFAULT_SEARCH_ENGINE = 'google';
export const CUSTOM_SEARCH_ENGINE = 'custom';

// Display order used by the preferences combo box.
export const SEARCH_ENGINE_ORDER = [
    'google',
    'duckduckgo',
    'bing',
    'yahoo',
    CUSTOM_SEARCH_ENGINE,
];

/**
 * Build the URL to open for a web search.
 *
 * A custom URL is used as-is when it contains a `%s` placeholder; otherwise
 * the encoded query is appended. An empty custom URL (or an unknown engine)
 * falls back to the default engine so the fallback always works.
 *
 * @param {string} engine - engine key from services.json
 * @param {string} customUrl - custom URL template
 * @param {string} query - the raw search query
 * @returns {string} the URL to open
 */
export function resolveSearchUrl(engine, customUrl, query) {
    const encoded = encodeURIComponent(query || '');

    let template = engine === CUSTOM_SEARCH_ENGINE
        ? String(customUrl || '').trim()
        : SEARCH_ENGINES[engine];

    if (!template)
        template = SEARCH_ENGINES[DEFAULT_SEARCH_ENGINE];

    if (template.includes('%s'))
        return template.split('%s').join(encoded);

    return template + encoded;
}

// Endings that are far more often a file than a website, though some are
// domains too: "notes.md" is to be found, not opened in the browser.
const FILE_ENDINGS = new Set([
    'txt', 'md', 'pdf', 'doc', 'docx', 'odt', 'rtf', 'xls', 'xlsx', 'ods', 'csv',
    'ppt', 'pptx', 'odp', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico',
    'mp3', 'ogg', 'wav', 'flac', 'mp4', 'mkv', 'mov', 'avi', 'webm',
    'zip', 'tar', 'gz', 'xz', 'bz', 'rar', 'iso', 'deb', 'rpm', 'apk', 'exe',
    'py', 'js', 'ts', 'json', 'xml', 'yml', 'yaml', 'toml', 'ini', 'conf', 'log',
    'sh', 'rs', 'go', 'java', 'cpp', 'css', 'html', 'htm', 'php', 'sql', 'lock',
    'desktop', 'service', 'patch', 'diff', 'bak', 'tmp', 'po', 'mo',
]);

const ADDRESS = /^((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]+|localhost)(:\d{1,5})?([/?#]\S*)?$/i;

/**
 * What was typed, as the address of a website, when it is one: "google.com",
 * "docs.gtk.org/gtk4", "localhost:3000", "192.168.1.1" or a whole
 * "https://..." address.
 *
 * @param {string} text - what is in the search box
 * @returns {string|null} the address to open, or null when it is something to search for
 */
export function typedAddress(text) {
    let typed = String(text ?? '').trim();
    if (typed === '' || /\s/.test(typed))
        return null;
    if (/^https?:\/\/[^/?#]+/i.test(typed))
        return typed;

    let match = ADDRESS.exec(typed);
    if (!match)
        return null;
    let [, host, port, rest] = match;
    if (host.toLowerCase() === 'localhost')
        return `http://${typed}`;

    let labels = host.split('.');
    // A number of the local network, not a version such as 1.2.3
    if (labels.every(label => /^\d+$/.test(label)))
        return labels.length === 4 && labels.every(label => Number(label) <= 255) ? `http://${typed}` : null;

    let ending = labels.at(-1).toLowerCase();
    if (!/^[a-z]{2,}$/.test(ending))
        return null;
    // With a port or a path it is no file name
    if (FILE_ENDINGS.has(ending) && !port && !rest)
        return null;
    return `https://${typed}`;
}
