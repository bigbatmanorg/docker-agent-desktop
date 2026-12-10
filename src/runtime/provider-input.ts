// Validation of the provider setup form. Rules copied from validateStarter in the old project
// (packages/agent-client/src/starter/index.ts), without its folder check.
export const MODEL_NAME = /^[\w./:@+-]{1,200}$/;

export function validateBaseUrl(baseUrl: string): string | null {
  let u: URL;
  try {
    u = new URL(baseUrl);
  } catch {
    return 'The endpoint URL is not a valid URL.';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'The endpoint URL must start with http:// or https://.';
  if (u.username || u.password) return 'Put credentials in the API key field, not in the URL.';
  return null;
}

export function validateModel(model: string): string | null {
  return MODEL_NAME.test(model) ? null : 'Enter a model name (letters, digits and . / : @ + - _ only).';
}

export function validateKey(key: string): string | null {
  return key !== '' && /[\s"'`$\\]/.test(key) ? 'The API key must not contain spaces, quotes, "`", "$" or backslashes.' : null;
}
