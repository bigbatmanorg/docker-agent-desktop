import { clipboard } from '@neutralinojs/lib';

export function copyText(text: string): Promise<void> {
  return clipboard.writeText(text);
}
