# `gonowd` Binary Distribution & Code-Signing Gate

This document separates internal fleet binary distribution (**S1**) from external public release distribution (**S2**) for `gonowd` across Linux (`x86_64`), macOS (`arm64`), and Windows (`x86_64`).

## S1 — Internal Fleet & Self-Hosted Distribution

- **Signing posture**: Unsigned (Linux/Windows) or ad-hoc signed (macOS `arm64` linker default).
- **Mandatory integrity gate**: Every installation and upgrade MUST verify the binary SHA-256 digest before atomic replacement:
  ```bash
  gonowd update --verify-sha256 <64-hex-sha256> --file /path/to/staged/gonowd --dest ~/.local/bin/gonowd
  ```
- **Prohibited pattern**: Unverified `curl | bash` or `irm | iex` auto-updates are disabled.
- **Cutover safety**: Use `cutover-gonowd.sh` (Linux/macOS) or `cutover-gonowd.ps1` (Windows):
  - Snapshots `$GONOW_STATE_DIR` and SQLite state (`.backup`) before mutation.
  - Refuses cutover if legacy `gild-host` lock/service is active without `--stop-legacy` (prevents duplicate `hostId` reconnect thrashing on `relay-hub`).
  - Never disables or modifies `doriface-host`.
  - Supports `--rollback` (and `--rollback --dry-run`) to restore the latest snapshot cleanly.

## S2 — External Public Release Distribution (Paid Signing Gate)

External public binary releases MUST remain gated until all platform code-signing prerequisites are provisioned and verified by the release owner:

| Platform | Target Triple | Required S2 Signing & Verification | Blocker Without S2 |
|---|---|---|---|
| macOS | `aarch64-apple-darwin` | Apple Developer ID Application certificate (`codesign --options runtime --timestamp`) + Apple Notary Service (`xcrun notarytool submit --wait` + `xcrun stapler staple`) | macOS Gatekeeper quarantines unsigned/ad-hoc downloaded binaries |
| Windows | `x86_64-pc-windows-msvc` | Paid Authenticode certificate (EV or Cloud HSM / Trusted Signing) via `signtool sign /fd SHA256 /tr <rfc3161-tsa> /td SHA256` | Windows SmartScreen warns/blocks unknown publisher executables |
| Linux | `x86_64-unknown-linux-gnu` | Published `SHA256SUMS` + detached cryptographic signature (Sigstore Cosign / Minisign / GPG) verified alongside `gonowd update --verify-sha256` | Supply-chain provenance unverified for third-party mirrors |

### S2 Release Promotion Checklist

1. Build reproducible release artifacts for all three target triples.
2. Sign macOS binary with Developer ID + hardened runtime, notarize, and verify with `spctl --assess --type execute`.
3. Sign Windows `gonowd.exe` with Authenticode SHA-256 + RFC 3161 timestamp and verify with `signtool verify /pa`.
4. Publish signed `SHA256SUMS` manifest and verify `gonowd update --verify-sha256` passes on each OS.
5. Verify `repo-hygiene-gate` passes with zero leaks before tagging public release.
