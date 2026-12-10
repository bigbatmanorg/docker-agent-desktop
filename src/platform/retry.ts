// Retries an operation that can fail briefly when another Docker Agent window touches the same file at the
// same moment (on Windows a rename over a file another process has open fails).
export async function retrying<T>(
  fn: () => Promise<T>,
  attempts = 5,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= attempts) throw e;
      await sleep(50 * i);
    }
  }
}
