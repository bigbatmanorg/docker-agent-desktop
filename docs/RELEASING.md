# Releasing

A release is a GitHub release `v<version>` of this repository with five assets:

| Asset | What |
| --- | --- |
| `docker-agent-desktop-<v>-linux-x64.tar.gz` | app, `install.sh`, icons, `LICENSE`, `THIRD_PARTY_NOTICES.md` |
| `docker-agent-desktop-<v>-windows-x64.zip` | app, `install.ps1`, `LICENSE`, `THIRD_PARTY_NOTICES.md` |
| `install.sh`, `install.ps1` | the installers, with `<v>` written in (the one-line install commands fetch these) |
| `SHA256SUMS` | SHA-256 of the four files above |

Installers and the app trust only this repository's releases over HTTPS and the `SHA256SUMS` of the same
release. There is no signing key. Builds run on the maintainer's machine; there is no CI.

## Steps

1. Set the version in `package.json` (`npm run bundle` copies it to `neutralino.config.json`).
2. Write `docs/release-notes/v<version>.md`. It is the release text and the app shows it in the update
   dialog.
3. Commit and push to `main`.
4. `npm run release`. It refuses to go on when the tree is not clean, `HEAD` is not the pushed
   `origin/main`, the tag or release exists already, the two versions differ or the notes are missing.
   It then runs the type check, `npm test`, the scope check, the Go tests, `go vet` for Windows and
   `npm run build`, the update integration tests with the built helper (`DOCKER_AGENT_DESKTOP_RUNTIME`
   set to an engine binary also runs the background service case), checks the five assets against
   `SHA256SUMS`, and uploads them as a **draft**.
   Nothing is uploaded when a step fails.
5. Before publishing, run the checks `npm test` skips without a built helper and engine
   (`docs/LOCAL-VERIFICATION.md`), and the lab install and update checks for anything the release
   changes in the installers or the updater (`docs/WINDOWS-TESTING.md`).
6. Publish: `gh release edit v<version> --draft=false`. Publishing needs the owner's go. From then on,
   `releases/latest` serves it, and installed apps offer it at their next check.

A published release is never changed or reused. A broken release is fixed with a new version.

## Testing an update without publishing

Installers and the helper accept two overrides, limited to this repository on GitHub or a loopback
`http://127.0.0.1:<port>/` address:

- `DOCKER_AGENT_DESKTOP_RELEASE_BASE`: where `v<v>/<asset>` is downloaded from (default
  `https://github.com/bigbatmanorg/docker-agent-desktop/releases/download`).
- `DOCKER_AGENT_DESKTOP_RELEASE_API`: the "latest release" URL (default
  `https://api.github.com/repos/bigbatmanorg/docker-agent-desktop/releases/latest`).

Build two versions, serve them and a fake `latest` reply from a small local server, install the older
one into a test profile and start it with both variables set. `test/integration/updates.test.ts` does
this with the real helper and installer; the GUI checks did it with the real app (see
`docs/LOCAL-VERIFICATION.md`).
