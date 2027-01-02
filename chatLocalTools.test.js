/* chatLocalTools.test.js
 *
 * Unit tests for the tools the shell runs itself. Run with `make test`.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    SEARCH_TOOL, calendarDay, changesCalendar, formatSearch, opensWindow, searchTerms,
} from './chatLocalTools.js';

test('the search tool asks nobody and is part of the desktop tools', () => {
    assert.equal(SEARCH_TOOL.readOnly, true);
    assert.equal(SEARCH_TOOL.source, 'gnome');
    assert.deepEqual(SEARCH_TOOL.inputSchema.required, ['query']);
});

test('the words of a query', () => {
    assert.deepEqual(searchTerms('  Noctua   Consolidated\n'), ['Noctua', 'Consolidated']);
    assert.deepEqual(searchTerms(''), []);
    assert.deepEqual(searchTerms(undefined), []);
});

test('files are given by their path, others by name', () => {
    let text = formatSearch([
        {
            providerName: 'Files', providerId: 'org.gnome.Nautilus.desktop',
            results: [
                { id: 'file:///home/me/My%20Docs/Noctua%20FS.xlsx', name: 'Noctua FS.xlsx', description: '/home/me/My Docs' },
                { id: 'file:///home/me/100%.txt', name: '100%.txt' },
            ],
        },
        { providerName: 'Settings', results: [{ id: 'wifi', name: 'Wi-Fi', description: 'Networks\n and  more' }, { id: 'x' }] },
        { providerName: 'System', isSystemAction: true, results: [{ id: 'restart', name: 'Restart' }] },
        { providerName: 'Empty', results: [] },
        null,
    ]);
    assert.equal(text, [
        'Files:',
        '- /home/me/My Docs/Noctua FS.xlsx',
        '- /home/me/100%.txt',
        'Settings:',
        '- Wi-Fi: Networks and more',
        '- x',
    ].join('\n'));
});

test('not more than a few of each, and a word when there is nothing', () => {
    let results = Array.from({ length: 11 }, (_, i) => ({ id: `i${i}`, name: `n${i}` }));
    let lines = formatSearch([{ providerId: 'p.desktop', results }]).split('\n');
    assert.equal(lines[0], 'p.desktop:');
    assert.equal(lines.length, 10);
    assert.equal(lines.at(-1), '- (3 more)');
    assert.equal(formatSearch([]), 'Nothing was found.');
    let long = formatSearch([{ providerName: 'A', results: [{ id: 'a', name: 'x'.repeat(500) }] }]);
    assert.ok(long.length < 220);
});

test('which tools open a window', () => {
    assert.equal(opensWindow('gnome_launch_application'), true);
    assert.equal(opensWindow('gnome_open_with_default'), true);
    assert.equal(opensWindow('run_command'), false);
    assert.equal(opensWindow('gnome_search_files'), false);
});

test('after which tools the calendar app is shown, and on which day', () => {
    assert.equal(changesCalendar('calendar_create_event'), true);
    assert.equal(changesCalendar('calendar_update_event'), true);
    assert.equal(changesCalendar('calendar_delete_event'), true);
    assert.equal(changesCalendar('calendar_list_events'), false);
    assert.equal(calendarDay({ start: '2027-01-08T17:00:00' }), '2027-01-08');
    assert.equal(calendarDay({ start: ' 2027-01-08 ' }), '2027-01-08');
    assert.equal(calendarDay({ start: '2027-13-08' }), '');
    assert.equal(calendarDay({ start: '2027-01-08; rm -rf' }), '');
    assert.equal(calendarDay({ id: 'x' }), '');
    assert.equal(calendarDay(undefined), '');
});

test('what to search for, from exact to loose', async () => {
    const { searchQueries } = await import('./chatLocalTools.js');
    assert.deepEqual(searchQueries('noctua-consolidated'),
        [['noctua-consolidated'], ['noctua', 'consolidated'], ['consolidated'], ['noctua']]);
    // Words already: nothing to take apart, but each alone is still a try
    assert.deepEqual(searchQueries('Noctua Consolidated'),
        [['Noctua', 'Consolidated'], ['consolidated'], ['noctua']]);
    assert.deepEqual(searchQueries('report'), [['report']]);
    assert.deepEqual(searchQueries('annual_report_2026.pdf'),
        [['annual_report_2026.pdf'], ['annual', 'report', '2026', 'pdf'], ['annual', ], ['report'], ['2026']]
            .map(t => t.filter(Boolean)));
    assert.deepEqual(searchQueries('noctuaConsolidated'),
        [['noctuaConsolidated'], ['noctua', 'Consolidated'], ['consolidated'], ['noctua']]);
    assert.deepEqual(searchQueries('laporan keuangan é'),
        [['laporan', 'keuangan', 'é'], ['keuangan'], ['laporan']]);
    assert.deepEqual(searchQueries('  '), []);
    assert.deepEqual(searchQueries(undefined), []);
});

test('the answer of a looser search', async () => {
    const { foundAny, formatLooseSearch } = await import('./chatLocalTools.js');
    const files = [{ providerName: 'Files', results: [{ id: 'file:///home/me/Noctua%20Consolidated.xlsx', name: 'x' }] }];
    assert.equal(foundAny(files), true);
    assert.equal(foundAny([{ isSystemAction: true, results: [{ name: 'Restart' }] }]), false);
    assert.equal(foundAny([{ providerName: 'Files', results: [] }]), false);
    assert.equal(foundAny(undefined), false);
    assert.equal(formatLooseSearch(['a-b'], []), 'Nothing was found.');
    const text = formatLooseSearch(['noctua-consolidated'], [{ terms: ['noctua', 'consolidated'], sections: files }]);
    assert.ok(text.startsWith('Nothing has "noctua-consolidated" as written.'));
    assert.ok(text.includes('With "noctua consolidated":\nFiles:\n- /home/me/Noctua Consolidated.xlsx'));
});

test('the tools of the shell: windows, workspaces and the screenshot', async () => {
    const m = await import('./chatLocalTools.js');
    const names = m.SHELL_TOOLS.map(tool => tool.name);
    assert.deepEqual(names, ['gnome_search_files', 'gnome_list_windows', 'gnome_focus_window',
        'gnome_move_window_to_workspace', 'gnome_close_window', 'gnome_switch_workspace',
        'gnome_take_screenshot']);
    for (const tool of m.SHELL_TOOLS) {
        assert.equal(tool.source, 'gnome', tool.name);
        assert.equal(tool.inputSchema.type, 'object', tool.name);
        assert.equal(typeof tool.readOnly, 'boolean', tool.name);
        assert.ok(m.isShellTool(tool.name));
    }
    assert.ok(!m.isShellTool('gnome_lock_screen'));
    // Only looking needs no yes; closing, and a picture of the screen, need one each time
    const by = Object.fromEntries(m.SHELL_TOOLS.map(tool => [tool.name, tool]));
    assert.equal(by.gnome_list_windows.readOnly, true);
    assert.equal(by.gnome_close_window.alwaysAsk, true);
    assert.equal(by.gnome_take_screenshot.alwaysAsk, true);
    assert.equal(by.gnome_take_screenshot.readOnly, false);
    assert.equal(by.gnome_focus_window.readOnly, false);
    // The chat gets out of the way for what is brought to the front
    assert.ok(m.opensWindow('gnome_focus_window') && m.opensWindow('gnome_open_settings'));
    assert.ok(!m.opensWindow('gnome_list_windows') && !m.opensWindow('gnome_close_window'));
});

test('formatWindows and workspaceIndex', async () => {
    const { formatWindows, workspaceIndex } = await import('./chatLocalTools.js');
    assert.equal(formatWindows([
        { id: 7, title: 'Inbox  —\n Mail', app: 'Firefox', workspace: 1, focused: true, minimized: false },
        { id: 9, title: '', app: '', workspace: 0, focused: false, minimized: true },
    ], 3, 2), [
        '- Inbox — Mail — Firefox (workspace 1, has the focus) [id 7]',
        '- (no title) — unknown app (on all workspaces, minimized) [id 9]',
        'Workspace 2 of 3 is shown.',
    ].join('\n'));
    assert.equal(formatWindows([], 1, 1), 'No window is open.\nWorkspace 1 of 1 is shown.');
    assert.equal(workspaceIndex(1, 3), 0);
    assert.equal(workspaceIndex(3, 3), 2);
    for (const bad of [0, 4, -1, 1.5, '2', null, undefined])
        assert.equal(workspaceIndex(bad, 3), -1, String(bad));
});
