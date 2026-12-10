// `neu build` packs everything it finds in .tmp/ into resources.neu. `neu run` leaves files there
// (auth_info.json, window_state.config.json), so clear it before every release build.
import { rmSync } from 'node:fs';
rmSync('.tmp', { recursive: true, force: true });
rmSync('resources/js/main.js.map', { force: true });
