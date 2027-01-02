/* chatMarkdown.test.js
 *
 * Unit tests for the Markdown of the AI chat. Run with `make test`.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { escapeMarkup, parseMarkdown, revealHidden } from './chatMarkdown.js';

// Whether every tag that opens also closes, in order
function balanced(markup) {
    let open = [];
    for (let [, closing, name] of markup.matchAll(/<(\/?)([a-z]+)[^>]*>/g)) {
        if (!closing)
            open.push(name);
        else if (open.pop() !== name)
            return false;
    }
    // No loose < or & either
    let text = markup.replace(/<\/?[a-z]+( [a-z_]+="[^"<>]*")*>/g, '');
    return open.length === 0 && !/[<>]|&(?!(amp|lt|gt);)/.test(text);
}
const shown = markup => markup.replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

test('plain text is escaped', () => {
    assert.equal(escapeMarkup('a < b && c > d'), 'a &lt; b &amp;&amp; c &gt; d');
    assert.equal(escapeMarkup('a\x00b\x1bc'), 'abc');
    let [block] = parseMarkdown('if a < b && <b>no</b>');
    assert.equal(block.markup, 'if a &lt; b &amp;&amp; &lt;b&gt;no&lt;/b&gt;');
});

test('bold, italic, strike and code', () => {
    let [block] = parseMarkdown('**bold** and *it* and _it_ and ~~gone~~ and `x < y`');
    assert.match(block.markup, /<b>bold<\/b> and <i>it<\/i> and <i>it<\/i> and <s>gone<\/s>/);
    assert.match(block.markup, /<span font_family="monospace"[^>]*>\u00a0x &lt; y\u00a0<\/span>/);
    assert.ok(balanced(block.markup));
});

test('nothing in code is formatted', () => {
    let [block] = parseMarkdown('`**not bold** https://example.com`');
    assert.doesNotMatch(block.markup, /<b>|<u>/);
    assert.deepEqual(block.links, []);
});

test('names with underscores and loose stars stay as they are', () => {
    let [block] = parseMarkdown('run_command and snake_case_name, 2 * 3 * 4, **open');
    assert.equal(block.markup, 'run_command and snake_case_name, 2 * 3 * 4, **open');
});

test('links know where they are in the text that is shown', () => {
    let [block] = parseMarkdown('a & b 😀 [the site](https://example.com/a?b=1&c=2) and https://gnome.org/x.');
    assert.ok(balanced(block.markup));
    let text = [...shown(block.markup)];
    assert.deepEqual(block.links.map(l => l.url),
        ['https://example.com/a?b=1&c=2', 'https://gnome.org/x']);
    assert.deepEqual(block.links.map(l => text.slice(l.start, l.end).join('')),
        ['the site', 'https://gnome.org/x']);
});

test('only web and mail links', () => {
    let [block] = parseMarkdown('[x](javascript:alert(1)) [y](file:///etc/passwd)');
    assert.deepEqual(block.links, []);
});

test('headings, lists and quotes', () => {
    let [block] = parseMarkdown('# Title\n- one\n  - two\n1. three\n- [x] done\n> said');
    let lines = block.markup.split('\n');
    assert.equal(lines[0], '<span size="x-large"><b>Title</b></span>');
    assert.equal(lines[1], '• one');
    assert.equal(lines[2], '\u2003• two');
    assert.equal(lines[3], '1. three');
    assert.equal(lines[4], '• ☑ done');
    assert.match(lines[5], /┃ said/);
});

test('code blocks are kept as they are', () => {
    let blocks = parseMarkdown('Run:\n\n```bash\nls -la | grep **x**\n\n  <b>\n```\nDone.');
    assert.deepEqual(blocks.map(b => b.type), ['text', 'code', 'text']);
    assert.equal(blocks[1].text, 'ls -la | grep **x**\n\n  <b>');
});

test('a code block that never ends', () => {
    let blocks = parseMarkdown('```\nhalf');
    assert.deepEqual(blocks, [{ type: 'code', text: 'half' }]);
});

test('a table is shown in a fixed width', () => {
    let blocks = parseMarkdown('Before\n| a | b |\n|---|---|\n| 1 | 2 |\nAfter');
    assert.deepEqual(blocks.map(b => b.type), ['text', 'code', 'text']);
    assert.equal(blocks[1].text, '| a | b |\n|---|---|\n| 1 | 2 |');
    assert.equal(blocks[1].table, undefined);
});

test('the markup is valid whatever the text', () => {
    let pieces = ['**', '*', '_', '`', '``', '~~', '[', ']', '(', ')', '<', '>', '&', '#', '\n',
        ' ', 'a', 'https://x.y/', '- ', '> ', '"', '😀', '&amp;', '</b>', '<span>'];
    let seed = 7;
    let random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    for (let i = 0; i < 3000; i++) {
        let text = Array.from({ length: 1 + Math.floor(random() * 14) },
            () => pieces[Math.floor(random() * pieces.length)]).join('');
        for (let block of parseMarkdown(text)) {
            if (block.type !== 'text')
                continue;
            assert.ok(balanced(block.markup), JSON.stringify([text, block.markup]));
            let length = [...shown(block.markup)].length;
            for (let link of block.links)
                assert.ok(link.start < link.end && link.end <= length, JSON.stringify(text));
        }
    }
});

test('empty and odd input', () => {
    assert.deepEqual(parseMarkdown(''), []);
    assert.deepEqual(parseMarkdown(null), []);
    assert.deepEqual(parseMarkdown('\n\n  \n'), []);
});

test('hidden characters are written out', () => {
    assert.equal(revealHidden('rm -rf ~\u202e # ok'), 'rm -rf ~\\u{202e} # ok');
    assert.equal(revealHidden('a\u200bb\x1b[0m'), 'a\\u{200b}b\\u{1b}[0m');
    assert.equal(revealHidden('x\u{e0041}'), 'x\\u{e0041}');
    assert.equal(revealHidden('ls -la\n\tcafé 😀'), 'ls -la\n\tcafé 😀');
});

test('an image or a file on a line of its own', async () => {
    const { parseMarkdown } = await import('./chatMarkdown.js');
    let blocks = parseMarkdown([
        'Here it is:',
        '![A chart](/home/me/chart.png)',
        '- ![](https://example.org/a_(1).png)',
        '[report.pdf](~/Documents/report.pdf)',
        '1. [data](file:///tmp/data%20set.csv)',
        'See [the site](https://example.org) and ![inline](https://example.org/i.png) here.',
        '[not a file](relative/path.txt)',
    ].join('\n'));
    assert.deepEqual(blocks.map(b => b.type), ['text', 'image', 'image', 'file', 'file', 'text']);
    assert.deepEqual(blocks[1], { type: 'image', target: '/home/me/chart.png', label: 'A chart' });
    assert.deepEqual(blocks[2], { type: 'image', target: 'https://example.org/a_(1).png', label: '' });
    assert.deepEqual(blocks[3], { type: 'file', target: '~/Documents/report.pdf', label: 'report.pdf' });
    assert.deepEqual(blocks[4], { type: 'file', target: 'file:///tmp/data%20set.csv', label: 'data' });
    // In a sentence an image is a link, and a path is left as it was written
    assert.deepEqual(blocks[5].links.map(l => l.url), ['https://example.org', 'https://example.org/i.png']);
    assert.ok(blocks[5].markup.includes('[not a file](relative/path.txt)'));
});

test('files with spaces in their name, and files in a sentence', async () => {
    const { parseMarkdown } = await import('./chatMarkdown.js');
    let blocks = parseMarkdown([
        '- [Copy of FS.xlsx](</home/me/Downloads/Copy of FS - Nov 26(1).xlsx>)',
        '- [Copy](/home/me/Downloads/Copy%20of%20FS%281%29.xlsx)',
        '![shot](<~/Pictures/My shot.png>)',
        'It is in [the folder](/home/me/Downloads) or [here](</home/me/My Files/a.txt>).',
    ].join('\n'));
    assert.deepEqual(blocks.map(b => b.type), ['file', 'file', 'image', 'text']);
    assert.equal(blocks[0].target, '/home/me/Downloads/Copy of FS - Nov 26(1).xlsx');
    assert.equal(blocks[1].target, '/home/me/Downloads/Copy%20of%20FS%281%29.xlsx');
    assert.equal(blocks[2].target, '~/Pictures/My shot.png');
    // In a sentence a file is no link: its label could hide what opens
    assert.deepEqual(blocks[3].links, []);
});
