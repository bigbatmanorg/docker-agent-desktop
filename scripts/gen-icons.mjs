// Generates the app's icons from the one source image, assets/icon/docker-agent-desktop.png
// (1254×1254 RGBA). The outputs are committed, so ImageMagick (`magick`) is needed only to run this
// again after the source changes:  node scripts/gen-icons.mjs
//
//   resources/icons/appIcon.png        256 px: the window icon, and the source `neu build` turns
//                                      into the Windows .exe icon (neu exepatch.js)
//   assets/icon/hicolor/<n>.png        Linux icon theme sizes, installed by install.sh as
//                                      ~/.local/share/icons/hicolor/<n>x<n>/apps/docker-agent-desktop.png
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const SOURCE = join('assets', 'icon', 'docker-agent-desktop.png');
export const HICOLOR_SIZES = [16, 24, 32, 48, 64, 128, 256, 512];

const resize = (size, out) =>
  execFileSync('magick', [SOURCE, '-filter', 'Lanczos', '-resize', `${size}x${size}`, '-strip', '-define', 'png:color-type=6', out]);

mkdirSync(join('assets', 'icon', 'hicolor'), { recursive: true });
resize(256, join('resources', 'icons', 'appIcon.png'));
for (const n of HICOLOR_SIZES) resize(n, join('assets', 'icon', 'hicolor', `${n}.png`));
console.log(`icons generated from ${SOURCE}`);
