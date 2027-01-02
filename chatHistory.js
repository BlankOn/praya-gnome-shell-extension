/* chatHistory.js
 *
 * The past conversations of the AI chat, as they are kept in a file. This
 * module deliberately has no `gi://…` imports so it can be unit tested with
 * plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

import { cleanImages } from './chatImages.js';

export const MAX_CHATS = 50;
const MAX_TITLE = 80;
// Of one tool, as shown. What the model got of it is kept whole.
const MAX_OUTPUT = 4000;

/** What a conversation is called in the list: how it began. */
export function chatTitle(items) {
    const first = items.find(item => item.type === 'user');
    // A message may be an image alone
    const line = (first?.text ?? '').replace(/\s+/g, ' ').trim() ||
        (first?.images?.length ? 'Image' : '');
    return [...line].length > MAX_TITLE ? `${[...line].slice(0, MAX_TITLE - 1).join('')}…` : line;
}

/**
 * The messages for the model without a call of a tool that never got all of
 * its results, and what came after it: no provider accepts those.
 */
export function completeHistory(history) {
    for (let i = 0; i < history.length; i++) {
        const calls = history[i].toolCalls?.length ?? 0;
        for (let n = 1; n <= calls; n++) {
            if (history[i + n]?.role !== 'tool')
                return history.slice(0, i);
        }
    }
    return history;
}

/**
 * A conversation as it is kept.
 *
 * @param {string} id
 * @param {object[]} items - what is shown
 * @param {object[]} history - the messages for the model
 * @param {number} updated - seconds since 1970
 * @returns {?object} null when there is nothing to keep
 */
export function chatRecord(id, items, history, updated) {
    if (!items.some(item => item.type === 'user'))
        return null;
    return {
        id,
        title: chatTitle(items),
        updated,
        items: items.map(item => {
            // Not the function that answers it, nor whether it is folded open
            const { type, text, tool, arguments: args, status, output } = item;
            if (type !== 'tool') {
                const images = cleanImages(item.images);
                return { type, text, ...images.length ? { images } : {} };
            }
            return {
                type,
                tool: { name: tool.name, source: tool.source, server: tool.server, title: tool.title },
                arguments: args,
                // Nothing goes on once it is read back
                status: status === 'waiting' || status === 'running' ? 'stopped' : status,
                output: output.length > MAX_OUTPUT ? `${output.slice(0, MAX_OUTPUT)}\n…` : output,
            };
        }),
        history: completeHistory(history),
    };
}

/** @returns {object[]} the list with @chat first, and no more than MAX_CHATS */
export function saveChat(chats, chat) {
    return [chat, ...chats.filter(other => other.id !== chat.id)].slice(0, MAX_CHATS);
}

export function removeChat(chats, id) {
    return chats.filter(chat => chat.id !== id);
}

/** @returns {object[]} what of the file's text can be used */
export function parseChats(text) {
    let data;
    try {
        data = JSON.parse(text);
    } catch (e) {
        return [];
    }
    if (!Array.isArray(data?.chats))
        return [];
    return data.chats.filter(chat =>
        chat && typeof chat.id === 'string' && typeof chat.title === 'string' &&
        Array.isArray(chat.items) && Array.isArray(chat.history) &&
        chat.items.every(item => item && typeof item.type === 'string' &&
            (item.type !== 'tool' || (item.tool && typeof item.output === 'string'))))
        .slice(0, MAX_CHATS);
}

export function serializeChats(chats) {
    return JSON.stringify({ version: 1, chats });
}

// How many messages of a chat are shown at first, and added each time the
// user scrolls up to the first of them
export const PAGE = 20;

/**
 * Which messages of a chat to show at first: the last ones.
 *
 * @param {number} count - how many there are
 * @returns {number} the index of the first one shown
 */
export function firstShown(count) {
    return Math.max(0, count - PAGE);
}

/**
 * Which messages to add above those shown.
 *
 * @param {number} first - the index of the first one shown
 * @returns {number} the index of the first one to show now
 */
export function olderFrom(first) {
    return Math.max(0, first - PAGE);
}

/**
 * The chat to go on with when none is open yet, as after logging in: the one
 * that was used last.
 *
 * @param {object[]} chats - the newest first
 */
export function chatToResume(chats) {
    return chats?.[0] ?? null;
}
