#!/bin/sh
set -eu
url='https://studio.yingxu.art/publisher-assets/0.7.0/b8e085adb790e963f63c0e5bdd62ab77721811edec154464a51c4ede8012830b/install-publisher.sh'
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT HUP INT TERM
curl -fSsL --proto '=https' "$url" -o "$tmp"
if command -v sha256sum >/dev/null 2>&1; then actual="$(sha256sum "$tmp" | cut -d ' ' -f 1)"; else actual="$(shasum -a 256 "$tmp" | cut -d ' ' -f 1)"; fi
[ "$actual" = 'b8e085adb790e963f63c0e5bdd62ab77721811edec154464a51c4ede8012830b' ] || { echo 'installer checksum mismatch' >&2; exit 3; }
exec sh "$tmp" "$@"
