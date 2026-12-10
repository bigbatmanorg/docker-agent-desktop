// Roadmap 0.8 milestone 18: screenshots in a tool result become thumbnails; nothing else does.
import { expect, test } from 'vitest';
import { MAX_IMAGES, toolImages } from '../src/client/tool-images.ts';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('png and jpeg become data URLs', () => {
  expect(toolImages({ output: 'saved', images: [{ data: PNG, mimeType: 'image/png' }, { data: 'AAAA', mimeType: 'IMAGE/JPEG' }] }))
    .toEqual([`data:image/png;base64,${PNG}`, 'data:image/jpeg;base64,AAAA']);
});

test('svg, other types, broken payloads and missing results are dropped', () => {
  expect(toolImages({ images: [
    { data: 'PHN2Zz4=', mimeType: 'image/svg+xml' },
    { data: 'AAAA', mimeType: 'text/html' },
    { data: 'AA"A;<', mimeType: 'image/png' },
    { data: '', mimeType: 'image/png' },
    { mimeType: 'image/png' },
    null,
  ] })).toEqual([]);
  expect(toolImages(undefined)).toEqual([]);
  expect(toolImages({ images: 'x' })).toEqual([]);
});

test('at most MAX_IMAGES', () => {
  expect(toolImages({ images: Array.from({ length: 20 }, () => ({ data: PNG, mimeType: 'image/png' })) })).toHaveLength(MAX_IMAGES);
});
