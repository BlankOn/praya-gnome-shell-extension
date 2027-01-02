/* chatMarkdown.js
 *
 * Turns the Markdown that AI models write into Pango markup. Covers what they
 * use most, and always gives valid markup: with a tag left open, Pango shows
 * nothing at all.
 *
 * This module deliberately has no `gi://…` imports so it can be unit tested
 * with plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

const LINK_COLOR = '#78aeed';
const CODE_COLOR = '#ffffff';
const CODE_BACKGROUND = '#3a3a3e';
const HEADING_SIZES = ['x-large', 'large', 'medium'];

// In this order: nothing inside code is formatted
// What a link points to: as it is, or between < and > when it has spaces
function target(starts) {
    return `(?:<(?:${starts})[^<>\\n]*>|(?:${starts})[^\\s()<>]*(?:\\([^\\s()]*\\)[^\\s()]*)*)`;
}
// A file on this computer
const FILE = target('file://|~?/');

const INLINE = new RegExp([
    '(?<ticks>`+)(?<code>[^`]|[^`][\\s\\S]*?[^`])\\k<ticks>(?!`)',
    // Not to a file: its label could hide what a click opens. A file is
    // shown with its name and place, when alone on a line.
    `\\[(?<label>[^\\[\\]\\n]+)\\]\\((?<href>${target('https?://|mailto:')})\\)`,
    '(?<url>https?://[^\\s<>"`*]+)',
    '(?<strong>\\*\\*|__)(?=\\S)(?<bold>[\\s\\S]*?\\S)\\k<strong>',
    '(?<![\\w*])\\*(?=[^\\s*])(?<star>[^*\\n]*[^\\s*])\\*(?![\\w*])',
    '(?<![\\w_])_(?=[^\\s_])(?<under>[^_\\n]*[^\\s_])_(?![\\w_])',
    '~~(?=\\S)(?<strike>[^~\\n]*\\S)~~',
].join('|'), 'g');

// `![label](target)` or `[label](file)` alone on a line, also as an item of a
// list. An image may be on the internet; a file is on this computer.
const SHOWN = new RegExp(`^\\s*(?:[-*+]\\s+|\\d{1,9}[.)]\\s+)?(?:` +
    `(?<image>!)\\[(?<label>[^\\[\\]\\n]*)\\]\\((?<target>${target('https?://|file://|~?/')})\\)` +
    ')\\s*$');
const HANDED = new RegExp('^\\s*(?:[-*+]\\s+|\\d{1,9}[.)]\\s+)?' +
    `\\[(?<label>[^\\[\\]\\n]+)\\]\\((?<target>${FILE})\\)\\s*$`);

// Without the brackets that a target with spaces is written in
function bare(text) {
    return text.startsWith('<') && text.endsWith('>') ? text.slice(1, -1) : text;
}

export function escapeMarkup(text) {
    return text
        // Not allowed in XML, so not in markup either
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

// Collects markup, and where the links are in the text that is shown
class Output {
    constructor() {
        this.markup = '';
        this.length = 0;
        this.links = [];
    }

    text(text) {
        let clean = escapeMarkup(text);
        this.markup += clean;
        // Counted as Clutter does: by character, not by half of an emoji
        this.length += [...clean.replace(/&(amp|lt|gt);/g, '&')].length;
    }

    tag(open, close, inside) {
        this.markup += open;
        inside();
        this.markup += close;
    }

    link(url, label) {
        let start = this.length;
        this.tag(`<span foreground="${LINK_COLOR}"><u>`, '</u></span>', label);
        this.links.push({ start, end: this.length, url });
    }
}

function inline(out, text, depth = 0) {
    let position = 0;
    for (let match of text.matchAll(INLINE)) {
        let g = match.groups;
        out.text(text.slice(position, match.index));
        position = match.index + match[0].length;
        let nested = inside => () => (depth < 4 ? inline(out, inside, depth + 1) : out.text(inside));
        if (g.code !== undefined) {
            out.tag(`<span font_family="monospace" foreground="${CODE_COLOR}" background="${CODE_BACKGROUND}">`,
                '</span>', () => out.text(`\u00a0${g.code.trim()}\u00a0`));
        } else if (g.href !== undefined) {
            out.link(bare(g.href), () => out.text(g.label));
        } else if (g.url !== undefined) {
            // The end of the sentence is not part of it
            let url = g.url.replace(/[.,;:!?'\])]+$/, end =>
                (end.startsWith(')') && g.url.includes('(') ? ')' : ''));
            out.link(url, () => out.text(url));
            out.text(g.url.slice(url.length));
        } else if (g.bold !== undefined) {
            out.tag('<b>', '</b>', nested(g.bold));
        } else if (g.strike !== undefined) {
            out.tag('<s>', '</s>', nested(g.strike));
        } else {
            out.tag('<i>', '</i>', nested(g.star ?? g.under));
        }
    }
    out.text(text.slice(position));
}

function paragraph(lines) {
    let out = new Output();
    lines.forEach((line, i) => {
        // An image in the middle of a sentence: a link to it
        line = line.replace(/!\[([^\[\]\n]*)\]\((https?:\/\/[^\s()]+)\)/g,
            (_all, label, url) => `[${label.trim() || url}](${url})`);
        if (i > 0)
            out.text('\n');
        let heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/);
        let item = line.match(/^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/);
        let quote = line.match(/^\s{0,3}>\s?(.*)$/);
        if (heading) {
            let size = HEADING_SIZES[Math.min(heading[1].length, HEADING_SIZES.length) - 1];
            out.tag(`<span size="${size}"><b>`, '</b></span>', () => inline(out, heading[2]));
        } else if (item) {
            let bullet = /\d/.test(item[2]) ? item[2] : '•';
            let box = item[3].match(/^\[([ xX])\]\s+(.*)$/);
            out.text(`${'\u2003'.repeat(Math.min(4, Math.floor(item[1].length / 2)))}${bullet} `);
            if (box)
                out.text(box[1] === ' ' ? '☐ ' : '☑ ');
            inline(out, box ? box[2] : item[3]);
        } else if (quote) {
            out.tag('<span alpha="70%">', '</span>', () => {
                out.text('┃ ');
                inline(out, quote[1]);
            });
        } else {
            inline(out, line);
        }
    });
    return { type: 'text', markup: out.markup, links: out.links };
}

/**
 * @param {string} text - Markdown
 * @returns {object[]} blocks to put below each other: {type: 'text', markup,
 *   links: [{start, end, url}]}, {type: 'code', text}, {type: 'image', target,
 *   label} (target: an address or a file) or {type: 'file', target, label}
 */
export function parseMarkdown(text) {
    let blocks = [];
    let lines = [];
    let code = null;
    let end = () => {
        if (lines.some(line => line.trim()))
            blocks.push(paragraph(lines));
        lines = [];
    };
    for (let line of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
        let fence = line.match(/^\s*(```+|~~~+)(.*)$/);
        if (code) {
            if (fence && fence[1].startsWith(code.fence) && !fence[2].trim()) {
                blocks.push({ type: 'code', text: code.lines.join('\n') });
                code = null;
            } else {
                code.lines.push(line);
            }
        } else if (fence && !fence[2].includes('`')) {
            end();
            code = { fence: fence[1], lines: [] };
        } else if (/^\s*\|.*\|\s*$/.test(line)) {
            // A table only lines up in a fixed width
            if (lines.length > 0)
                end();
            let last = blocks.at(-1);
            if (last?.table)
                last.text += `\n${line.trim()}`;
            else
                blocks.push({ type: 'code', text: line.trim(), table: true });
        } else if (!line.trim()) {
            end();
        } else {
            // On a line of its own: an image to show, or a file to hand over
            let shown = line.match(SHOWN) ?? line.match(HANDED);
            if (shown) {
                end();
                blocks.push(shown.groups.image
                    ? { type: 'image', target: bare(shown.groups.target), label: shown.groups.label.trim() }
                    : { type: 'file', target: bare(shown.groups.target), label: shown.groups.label.trim() });
            } else {
                lines.push(line);
            }
        }
    }
    if (code)
        blocks.push({ type: 'code', text: code.lines.join('\n') });
    end();
    return blocks.map(({ table, ...block }) => block);
}

/**
 * Text as it really is, for what the user has to agree to: characters that
 * are invisible, or that change the order of others, are written out.
 */
export function revealHidden(text) {
    return String(text).replace(
        // eslint-disable-next-line no-control-regex
        /[\x00-\x08\x0b-\x1f\x7f-\x9f\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\uffff]|[\u{e0000}-\u{e0fff}]/gu,
        c => `\\u{${c.codePointAt(0).toString(16)}}`);
}
