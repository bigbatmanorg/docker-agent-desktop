// Ported from packages/agent-client/src/controller/attachments.ts (old project, MIT), changed for
// roadmap 0.3 milestone 2: text files go as `document` parts with inline text, images (PNG, JPEG,
// GIF, WebP) as `image_url` data URLs; at most 10 MB per file and 32 MB per request (docker-agent's
// default request limit). PDFs and other binary files are refused.
//
// docker-agent's HTTP server stores the parts as sent and does not read files itself; images
// reach the model only when docker-agent knows it accepts image input (models.dev, or
// `capabilities: { image: true }` on a model in the agent file), otherwise it drops them
// (docs/DOCKER-AGENT-FACTS.md, "Attachments"). Pure functions; the app reads the bytes.
import type { MessagePart } from '../sdk/index.ts';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_REQUEST_BYTES = 32 * 1024 * 1024;
/** Room kept for the JSON envelope and the other parts of the request. */
export const REQUEST_OVERHEAD_BYTES = 64 * 1024;
export const MAX_ATTACHMENTS = 10;

export type AttachmentKind = 'image' | 'text';

export interface PreparedAttachment {
  name: string;
  mimeType: string;
  kind: AttachmentKind;
  /** Original byte size. */
  size: number;
  /** Bytes this part adds to the request body. */
  encodedSize: number;
  part: MessagePart;
}

export type AttachmentResult = { ok: true; attachment: PreparedAttachment } | { ok: false; name: string; reason: string };

/** Image types docker-agent accepts, recognised by content. */
export function sniffImageType(b: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 4) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return 'image/gif';
  if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Text = valid UTF-8 without NUL bytes. */
export function decodeText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return utf8.decode(bytes);
  } catch {
    return null;
  }
}

export function base64Encode(bytes: Uint8Array): string {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}

const base64Size = (n: number) => Math.ceil(n / 3) * 4;
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(n % (1024 * 1024) === 0 ? 0 : 1)} MB`;

/** Display name only, never the full path (it would reach the model and the history). */
export function attachmentName(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255) || 'attachment';
}

/** Validates file bytes and turns them into a message part. */
export function prepareAttachment(name: string, bytes: Uint8Array): AttachmentResult {
  if (bytes.length === 0) return { ok: false, name, reason: 'The file is empty.' };
  if (bytes.length > MAX_FILE_BYTES) return { ok: false, name, reason: `The file is larger than ${mb(MAX_FILE_BYTES)}.` };
  const image = sniffImageType(bytes);
  if (image) {
    const url = `data:${image};base64,${base64Encode(bytes)}`;
    return { ok: true, attachment: { name, mimeType: image, kind: 'image', size: bytes.length, encodedSize: url.length, part: { type: 'image_url', image_url: { url } } } };
  }
  const text = decodeText(bytes);
  if (text === null) return { ok: false, name, reason: 'Only text files and images (PNG, JPEG, GIF, WebP) can be attached.' };
  return {
    ok: true,
    attachment: {
      name, mimeType: 'text/plain', kind: 'text', size: bytes.length,
      // JSON escaping can grow text; count it twice to stay on the safe side.
      encodedSize: bytes.length * 2,
      part: { type: 'document', document: { name, mime_type: 'text/plain', size: bytes.length, source: { inline_text: text } } },
    },
  };
}

/** Checks the whole message against the request limit; null when it fits. */
export function checkRequestBudget(attachments: Pick<PreparedAttachment, 'encodedSize'>[], textBytes: number, max = MAX_REQUEST_BYTES): string | null {
  if (attachments.length > MAX_ATTACHMENTS) return `At most ${MAX_ATTACHMENTS} attachments per message.`;
  const total = attachments.reduce((n, a) => n + a.encodedSize, 0) + textBytes * 2 + REQUEST_OVERHEAD_BYTES;
  return total > max ? `The attachments are too large together: about ${mb(total)}, the limit is ${mb(max)}.` : null;
}

/** Attachments shown on a user message, from its stored or streamed parts. */
export interface ShownAttachment { name: string; kind: AttachmentKind; url?: string }

export function shownAttachments(parts: unknown[] | null): ShownAttachment[] {
  const out: ShownAttachment[] = [];
  for (const p of (parts ?? []) as MessagePart[]) {
    if (p?.type === 'image_url' && p.image_url?.url) {
      const url = p.image_url.url;
      out.push({ name: 'image', kind: 'image', ...(url.startsWith('data:image/') ? { url } : {}) });
    } else if (p?.type === 'document' && p.document) {
      const d = p.document;
      const isImage = (d.mime_type ?? '').startsWith('image/') && d.source?.inline_data;
      out.push({ name: d.name ?? 'attachment', kind: isImage ? 'image' : 'text', ...(isImage ? { url: `data:${d.mime_type};base64,${d.source!.inline_data}` } : {}) });
    }
  }
  return out;
}
