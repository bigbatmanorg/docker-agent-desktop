import { describe, expect, test } from 'vitest';
import { attachmentName, checkRequestBudget, MAX_FILE_BYTES, MAX_REQUEST_BYTES, prepareAttachment, shownAttachments } from '../src/client/attachments.ts';

const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));

describe('attachments', () => {
  test('a text file becomes a document part with inline text', () => {
    const r = prepareAttachment('notes.txt', new TextEncoder().encode('héllo\n'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.attachment.kind).toBe('text');
    expect(r.attachment.part).toEqual({ type: 'document', document: { name: 'notes.txt', mime_type: 'text/plain', size: 7, source: { inline_text: 'héllo\n' } } });
  });
  test('a PNG becomes an image_url data URL', () => {
    const r = prepareAttachment('dot.png', PNG);
    expect(r.ok && r.attachment.part).toEqual({ type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from(PNG).toString('base64')}` } });
  });
  test('binary, empty and oversized files are refused with a reason', () => {
    const pdf = new TextEncoder().encode('%PDF-1.7\n\0\0binary');
    expect(prepareAttachment('a.pdf', pdf)).toMatchObject({ ok: false, reason: expect.stringMatching(/Only text files and images/) });
    expect(prepareAttachment('e.txt', new Uint8Array())).toMatchObject({ ok: false, reason: 'The file is empty.' });
    expect(prepareAttachment('big.txt', new Uint8Array(MAX_FILE_BYTES + 1).fill(65))).toMatchObject({ ok: false, reason: 'The file is larger than 10 MB.' });
    expect(prepareAttachment('max.txt', new Uint8Array(MAX_FILE_BYTES).fill(65)).ok).toBe(true);
  });
  test('the request budget is 32 MB in total, at most 10 attachments', () => {
    expect(checkRequestBudget([{ encodedSize: 10 * 1024 * 1024 }, { encodedSize: 10 * 1024 * 1024 }], 100)).toBeNull();
    expect(checkRequestBudget([{ encodedSize: 14 * 1024 * 1024 }, { encodedSize: 14 * 1024 * 1024 }, { encodedSize: 4 * 1024 * 1024 }], 0)).toMatch(/limit is 32 MB/);
    expect(checkRequestBudget(Array.from({ length: 11 }, () => ({ encodedSize: 1 })), 0)).toMatch(/At most 10/);
    expect(MAX_REQUEST_BYTES).toBe(32 * 1024 * 1024);
  });
  test('only the file name is used, never the folder', () => {
    expect(attachmentName('C:\\Users\\me\\my file.txt')).toBe('my file.txt');
    expect(attachmentName('/home/me/a\u0007b.txt')).toBe('ab.txt');
  });
  test('stored parts are shown as attachments', () => {
    const shown = shownAttachments([
      { type: 'text', text: 'hi' },
      { type: 'document', document: { name: 'n.txt', mime_type: 'text/plain', source: { inline_text: 'x' } } },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      { type: 'image_url', image_url: { url: 'https://example.com/x.png' } },
    ]);
    expect(shown).toEqual([{ name: 'n.txt', kind: 'text' }, { name: 'image', kind: 'image', url: 'data:image/png;base64,AAAA' }, { name: 'image', kind: 'image' }]);
  });
});
