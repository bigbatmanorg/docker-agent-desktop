import { os } from '@neutralinojs/lib';

/** Native folder picker. Returns null when the user cancels. */
export async function pickFolder(title = 'Open folder'): Promise<string | null> {
  const path = await os.showFolderDialog(title);
  return path ? path : null;
}

/** Native file picker (several files). Returns [] when the user cancels. */
export async function pickFiles(title = 'Attach files'): Promise<string[]> {
  const paths = await os.showOpenDialog(title, { multiSelections: true });
  return Array.isArray(paths) ? paths : paths ? [paths] : [];
}

/** Native save dialog for a Markdown file. Returns null when the user cancels. */
export async function pickSaveFile(title: string, defaultPath: string): Promise<string | null> {
  const path = await os.showSaveDialog(title, { defaultPath, filters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'All files', extensions: ['*'] }] });
  return path ? path : null;
}
