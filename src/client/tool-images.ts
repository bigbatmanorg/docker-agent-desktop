// Images in a tool result (roadmap 0.8 milestone 18): docker-agent's `tool_call_response` event keeps
// an MCP tool's image content in `result.images` (`{data, mimeType}`, base64; pkg/tools/tools.go).
// Only raster formats with a clean base64 payload become data URLs (img-src allows data:); SVG and
// anything else is dropped, so a tool cannot put markup or script into the chat.
const RASTER = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** Larger images are left out (about 12 MB decoded). */
export const MAX_IMAGE_CHARS = 16 * 1024 * 1024;
/** At most this many images per tool call. */
export const MAX_IMAGES = 8;

export function toolImages(result: unknown): string[] {
  const images = (result as { images?: unknown } | null | undefined)?.images;
  if (!Array.isArray(images)) return [];
  const out: string[] = [];
  for (const img of images) {
    const { data, mimeType } = (img ?? {}) as { data?: unknown; mimeType?: unknown };
    if (typeof data !== 'string' || typeof mimeType !== 'string') continue;
    const mime = mimeType.toLowerCase();
    if (!RASTER.has(mime) || !data.length || data.length > MAX_IMAGE_CHARS || !BASE64.test(data)) continue;
    out.push(`data:${mime};base64,${data}`);
    if (out.length === MAX_IMAGES) break;
  }
  return out;
}
