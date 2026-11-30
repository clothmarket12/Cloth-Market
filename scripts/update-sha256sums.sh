#!/usr/bin/env bash
# SYS-DEP-005: regenerate the repository-root SHA256SUMS.txt integrity manifest.
#
# The manifest covers the agent/skill instruction files that ship in .github/
# plus the repository metadata files it has always listed. CI verifies it
# (`sha256sum -c SHA256SUMS.txt` in the build job), so a covered file edited
# without regenerating the manifest fails the tier-1 gate. Run this from
# anywhere after such an edit:
#
#   bash scripts/update-sha256sums.sh
#
# It writes via a temp file and verifies the result, so a failed generation can
# never leave a partial manifest behind. Output uses the POSIX two-space
# separator regardless of platform (Git Bash's sha256sum emits `*` markers).
set -euo pipefail

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT_DIR"

TMP_MANIFEST=$(mktemp)
trap 'rm -f "$TMP_MANIFEST"' EXIT

{
  find .github/agents -maxdepth 1 -type f -name '*.agent.md' -print
  find .github/skills -type f -print
  printf '%s\n' PACKAGE_MANIFEST.json README.md RELEASE_NOTES_v1.4.0.json
} | LC_ALL=C sort | while IFS= read -r file; do
  if [ ! -f "$file" ]; then
    echo "ERROR: manifest source missing: $file" >&2
    exit 1
  fi
  sha256sum "$file" | sed 's/^\([0-9a-f]*\) \*/\1  /'
done > "$TMP_MANIFEST"

[ -s "$TMP_MANIFEST" ] || { echo "ERROR: generated manifest is empty" >&2; exit 1; }
mv "$TMP_MANIFEST" SHA256SUMS.txt
trap - EXIT
sha256sum -c SHA256SUMS.txt
echo "SHA256SUMS.txt regenerated and verified ($(wc -l < SHA256SUMS.txt | tr -d ' ') entries)." >&2
