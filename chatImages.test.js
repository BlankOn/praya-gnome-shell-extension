/* chatImages.test.js
 *
 * Unit tests for the images and files of the AI chat. Run with `make test`.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    cleanImages, clipboardImageType, fileName, fitImage, imageExtension, imageFiles, imageType,
    localPath, localPaths, usedImages,
} from './chatImages.js';

test('the type of an image by its name', () => {
    assert.equal(imageType('/a/b.PNG'), 'image/png');
    assert.equal(imageType('/a/b.jpeg'), 'image/jpeg');
    assert.equal(imageType('/a/b.txt'), '');
    assert.equal(imageType('/a/png'), '');
    assert.equal(imageExtension('image/jpeg'), 'jpg');
    assert.equal(imageExtension('image/bmp'), '');
});

test('what is taken of the clipboard', () => {
    assert.equal(clipboardImageType(['text/html', 'image/jpeg', 'image/png']), 'image/png');
    assert.equal(clipboardImageType(['image/bmp', 'text/plain']), 'image/bmp');
    assert.equal(clipboardImageType(['text/plain', 'UTF8_STRING']), '');
    assert.equal(clipboardImageType(undefined), '');
});

test('copied files that are images', () => {
    assert.deepEqual(imageFiles('file:///home/me/My%20Pics/a.png\r\nfile:///home/me/notes.txt\n' +
        'https://example.org/b.png\nfile:///home/me/c.JPG\n'), ['/home/me/My Pics/a.png', '/home/me/c.JPG']);
    assert.deepEqual(imageFiles(''), []);
});

test('the file a link points to', () => {
    assert.equal(localPath('file:///home/me/a%20b.png', '/home/me'), '/home/me/a b.png');
    assert.equal(localPath('/tmp/x.pdf', '/home/me'), '/tmp/x.pdf');
    assert.equal(localPath('~/Documents/x.pdf', '/home/me'), '/home/me/Documents/x.pdf');
    assert.equal(localPath('~/x', ''), '');
    assert.equal(localPath('https://example.org/x.png', '/home/me'), '');
    assert.equal(localPath('relative/x.png', '/home/me'), '');
    assert.equal(localPath('/home/me/../other/x', '/home/me'), '');
    assert.equal(localPath('file:///a%ZZ', '/home/me'), '');
    assert.equal(fileName('/home/me/a b.png'), 'a b.png');
    assert.equal(fileName('/home/me/folder/'), 'folder');
});

test('the size an image is shown at', () => {
    assert.deepEqual(fitImage(100, 50, 400, 300), { width: 100, height: 50 });
    assert.deepEqual(fitImage(2000, 1000, 400, 300), { width: 400, height: 200 });
    assert.deepEqual(fitImage(500, 3000, 400, 300), { width: 50, height: 300 });
    assert.deepEqual(fitImage(0, 10, 400, 300), { width: 0, height: 0 });
});

test('the images that are still used', () => {
    let used = usedImages([
        { items: [{ type: 'user', text: 'a', images: ['/i/1.png'] }], history: [{ role: 'user', images: ['/i/1.png', '/i/2.png'] }] },
        { items: [{ type: 'assistant', text: 'b' }], history: [] },
        null,
    ]);
    assert.deepEqual([...used].sort(), ['/i/1.png', '/i/2.png']);
    assert.deepEqual(cleanImages(['/a.png', 'b.png', 3, null]), ['/a.png']);
    assert.deepEqual(cleanImages('x'), []);
});

test('the files a link may mean', () => {
    assert.deepEqual(localPaths('/home/me/Copy%20of%20FS%281%29.xlsx', '/home/me'),
        ['/home/me/Copy%20of%20FS%281%29.xlsx', '/home/me/Copy of FS(1).xlsx']);
    assert.deepEqual(localPaths('/home/me/plain.txt', '/home/me'), ['/home/me/plain.txt']);
    assert.deepEqual(localPaths('file:///home/me/a%20b.txt', '/home/me'), ['/home/me/a b.txt']);
    assert.deepEqual(localPaths('/home/me/100%.txt', '/home/me'), ['/home/me/100%.txt']);
    // Not out of where it says it is
    assert.deepEqual(localPaths('/home/me/%2E%2E/x', '/home/me'), ['/home/me/%2E%2E/x']);
    assert.deepEqual(localPaths('https://example.org/a.png', '/home/me'), []);
});
