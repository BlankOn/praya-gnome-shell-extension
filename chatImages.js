/* chatImages.js
 *
 * Images and files in the AI chat: which ones can be sent, and where they
 * are. This module deliberately has no `gi://…` imports so it can be unit
 * tested with plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

// What the providers take, by the end of the file name
export const IMAGE_TYPES = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
};
// Of one image: the smallest limit among the providers
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
// With one message
export const MAX_IMAGES = 6;

/** @returns {string} the type of an image by its file name, or '' */
export function imageType(path) {
    const match = /\.([a-z0-9]+)$/i.exec(String(path ?? ''));
    return (match && IMAGE_TYPES[match[1].toLowerCase()]) || '';
}

/** @returns {string} the end of the file name for a type, or '' */
export function imageExtension(type) {
    return Object.keys(IMAGE_TYPES).find(key => IMAGE_TYPES[key] === type) ?? '';
}

/**
 * Which of what the clipboard offers to take as an image.
 *
 * @param {string[]} offered - the types of the clipboard
 * @returns {string} one of them, or ''. Another kind of image than the
 *   providers take comes last: it has to be converted.
 */
export function clipboardImageType(offered) {
    const types = (offered ?? []).map(String);
    for (const type of new Set(Object.values(IMAGE_TYPES))) {
        if (types.includes(type))
            return type;
    }
    return types.find(type => /^image\/(bmp|tiff|x-bmp|x-tiff|svg\+xml)$/.test(type)) ?? '';
}

/**
 * The files of a copied list of files, as a file manager puts on the
 * clipboard.
 *
 * @param {string} text - text/uri-list
 * @returns {string[]} the paths of those that are images
 */
export function imageFiles(text) {
    const found = [];
    for (const line of String(text ?? '').split(/\r?\n/)) {
        const path = localPath(line.trim(), '');
        if (line.trim().startsWith('file://') && path && imageType(path))
            found.push(path);
    }
    return found;
}

/**
 * The path of a file on this computer that a link points to.
 *
 * @param {string} target - `file:///…`, `/…` or `~/…`
 * @param {string} home - the home directory
 * @returns {string} the path, or '' when it is something else
 */
export function localPath(target, home) {
    let text = String(target ?? '');
    if (text.startsWith('file://')) {
        text = text.slice('file://'.length).replace(/^localhost(?=\/)/, '');
        try {
            text = decodeURIComponent(text);
        } catch (e) {
            return '';
        }
    } else if (text === '~' || text.startsWith('~/')) {
        if (!home)
            return '';
        text = home + text.slice(1);
    }
    // Nothing that is not a plain path from the top
    if (!text.startsWith('/') || text.includes('\0') || text.split('/').includes('..'))
        return '';
    return text;
}

/**
 * The files that a link of an answer may mean, the likeliest first. A model
 * often writes a space in a plain path as %20, as a link cannot have spaces.
 *
 * @returns {string[]} paths; empty when it is no file on this computer
 */
export function localPaths(target, home) {
    const path = localPath(target, home);
    if (!path)
        return [];
    const found = [path];
    if (!String(target).startsWith('file://') && path.includes('%')) {
        try {
            const decoded = localPath(decodeURIComponent(path), home);
            if (decoded && decoded !== path)
                found.push(decoded);
        } catch (e) {
            // A % of the name itself
        }
    }
    return found;
}

/** @returns {string} the name of a file, without its folders */
export function fileName(path) {
    return String(path ?? '').replace(/\/+$/, '').split('/').pop() ?? '';
}

/**
 * The size to show an image at: as it is when it fits, otherwise smaller.
 *
 * @returns {{width: number, height: number}}
 */
export function fitImage(width, height, maxWidth, maxHeight) {
    if (!(width > 0 && height > 0))
        return { width: 0, height: 0 };
    const scale = Math.min(1, maxWidth / width, maxHeight / height);
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
    };
}

/**
 * The images that the kept chats still use: the others can go.
 *
 * @param {object[]} chats
 * @returns {Set<string>} their paths
 */
export function usedImages(chats) {
    const used = new Set();
    for (const chat of chats ?? []) {
        for (const list of [chat?.items, chat?.history]) {
            for (const entry of list ?? []) {
                for (const image of entry?.images ?? []) {
                    if (typeof image === 'string')
                        used.add(image);
                }
            }
        }
    }
    return used;
}

/** Only paths, as text: what a chat read from a file may carry as images. */
export function cleanImages(images) {
    return Array.isArray(images)
        ? images.filter(image => typeof image === 'string' && image.startsWith('/')).slice(0, MAX_IMAGES)
        : [];
}
