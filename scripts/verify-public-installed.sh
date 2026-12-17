#!/usr/bin/env bash
# Public DMG acceptance on a disposable hosted macOS runner. No credentials or test flags.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${GITHUB_REPOSITORY:-}" = sherlockirene/HateCut ]
[ "${GITHUB_REPOSITORY_ID:-}" = 1498136827 ]
case "$(uname -m)" in arm64) arch=arm64;; x86_64) arch=x64;; *) exit 2;; esac
channel="${ACCEPTANCE_CHANNEL:-reference}"
case "$channel" in
  stable) bundle="HateCut.app"; bundle_id=com.hatecut.desktop ;;
  reference) bundle="HateCut Reference.app"; bundle_id=com.hatecut.reference ;;
  *) exit 2 ;;
esac
export ACCEPTANCE_CHANNEL="$channel"
phase="$1"
case "$phase" in before|after) ;; *) exit 2;; esac
tag="${ACCEPTANCE_A_TAG:-}"
second="${ACCEPTANCE_B_TAG:-}"
[ "${ACCEPTANCE_ARCH:-}" = "$arch" ]
case "$arch" in
  arm64) first_digest="${ACCEPTANCE_A_ARM64_DMG_SHA256:-}"
         second_digest="${ACCEPTANCE_B_ARM64_ARCHIVE_SHA256:-}" ;;
  x64)   first_digest="${ACCEPTANCE_A_X64_DMG_SHA256:-}"
         second_digest="${ACCEPTANCE_B_X64_ARCHIVE_SHA256:-}" ;;
esac
python3 -I -B scripts/reference_receipts.py plan "$phase" "$tag" "$second" "$first_digest" "$second_digest"
A="${tag#v}"; A="${A%-reference}"
B="${second#v}"; B="${B%-reference}"
filename="HateCut-Reference-$A-$arch.dmg"
if test "$channel" = stable; then filename="podcast-desktop-$A-$arch.dmg"; fi
base=https://github.com/sherlockirene/HateCut/releases/download
public_get() {
  /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/curl -q --proto '=https' --proto-redir '=https' \
    --location --max-redirs 4 --fail --show-error --silent --connect-timeout 12 --max-time 180 --retry 2 --max-filesize "$3" "$1" -o "$2"
}
scratch="$(mktemp -d "$(cd "$RUNNER_TEMP" && pwd -P)/installed-$channel.XXXXXX")"
mount="$scratch/mount"
work="$scratch/Applications"
app="$work/$bundle"
cleanup() {
  if test -x "$app/Contents/MacOS/podcast-desktop"; then
    pid="$(ps -axo pid=,command= | awk -v bin="$app/Contents/MacOS/podcast-desktop" '
      { pid=$1; sub(/^[[:space:]]*[0-9]+[[:space:]]+/, ""); if ($0==bin) {print pid; exit} }')"
    if test -n "$pid"; then kill -TERM "$pid" 2>/dev/null || true; fi
  fi
  /usr/bin/hdiutil detach "$mount" >/dev/null 2>&1 || true
  rm -rf -- "$scratch"
}
trap cleanup EXIT
mkdir "$mount" "$work" "$scratch/home"
client_home="$scratch/home"
if test "$phase" = after; then
  # Launch Services chooses the CI user's actual HOME on restart. A and B's
  # packaged CLIs must read the same dedicated reference store as their GUIs.
  test "${RUNNER_ENVIRONMENT:-}" = github-hosted
  client_home="$(cd "$HOME" && pwd -P)"
  test "$client_home" = /Users/runner
  test ! -e "$client_home/Library/Application Support/$bundle_id/components"
  export ACCEPTANCE_USE_HOSTED_HOME=1
fi
public_get "$base/$tag/$filename" "$scratch/$filename" 268435456
public_get "$base/$tag/SHA256SUMS.txt" "$scratch/SHA256SUMS.txt" 65536
python3 -I -B scripts/reference_receipts.py check-dmg "$scratch" "$filename" "$first_digest"
printf 'Pinned A DMG downloaded anonymously and verified: %s (%s).\n' "$filename" "$first_digest"
/usr/bin/hdiutil attach "$scratch/$filename" -readonly -nobrowse -mountpoint "$mount" >/dev/null
/usr/bin/ditto "$mount/$bundle" "$app"
/usr/bin/hdiutil detach "$mount" >/dev/null
/usr/bin/codesign --verify --deep --strict "$app"
test "$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" = "$A"
bash scripts/probe-reference-finder.sh "$app" "$scratch" "$bundle_id"
cli="$app/Contents/MacOS/podcastctl"
client() {
  local profile='(version 1)(allow default)(deny process-exec (regex #"/gh$"))'
  /usr/bin/env -i HOME="$client_home" TMPDIR="$scratch/home" PATH=/usr/bin:/bin \
    /usr/bin/sandbox-exec -p "$profile" "$cli" "$@"
}
diagnose_update_endpoint() {
  local http=0 headers="$scratch/update-endpoint.headers"
  # Diagnose the same anonymous endpoint. This response is never passed to
  # the updater, no auth, and neither body nor other headers are logged.
  /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/curl -q -sS --proto '=https' \
    --connect-timeout 5 --max-time 15 --max-filesize 8388608 -D "$headers" -o /dev/null \
    -w 'Anonymous GitHub releases endpoint: HTTP %{http_code}\n' \
    https://api.github.com/repos/sherlockirene/HateCut/releases || http=$?
  printf 'Anonymous endpoint diagnostic: curl exit %s (not app acceptance).\n' "$http"
  if test -f "$headers"; then
    LC_ALL=C awk 'tolower($1) ~ /^(x-ratelimit-remaining:|x-ratelimit-reset:|retry-after:)$/ && $2 ~ /^[0-9]+\r?$/ { print $1, $2 }' "$headers"
  fi
}
checked=0
for attempt in 1 2 3; do
  if client update check > "$scratch/result.json"; then checked=1; break; fi
  code="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("error",{}).get("code","unavailable"))' "$scratch/result.json")"
  printf 'Anonymous installed updater attempt %s: %s\n' "$attempt" "$code"
  test "$code" = UPDATE_NETWORK || exit 9
  if test "$attempt" = 1; then diagnose_update_endpoint; fi
  if test "$attempt" != 3; then sleep "$((attempt*8))"; fi
done
test "$checked" = 1
python3 - "$scratch/result.json" "$A" "$B" "$phase" "$arch" <<'PY'
import json,sys
doc=json.load(open(sys.argv[1]))
assert doc['ok'], doc
result=doc['result']
assert (result['current'],result['arch'])==(sys.argv[2],sys.argv[5]), result
updates=sys.argv[4]=='after'
assert result['available'] is updates
if updates:
    assert result['automatic'] and result['version']==sys.argv[3], result
print(f"Installed A checked anonymously: {result['current']} → {result['version']}.")
PY
if test "$phase" = after; then
  client update download --output "$scratch/verified.app.tar.gz" > "$scratch/signed.json"
  python3 -I -B scripts/reference_receipts.py check-update "$scratch/verified.app.tar.gz" "$second_digest"
  printf 'Installed A verified the signature and pinned SHA-256 of the real B updater (%s).\n' "$second_digest"
  /usr/bin/swiftc scripts/public-app-ota.swift -o "$scratch/ota"
  ax=0
  "$scratch/ota" --can-drive || ax=$?
  if test "$ax" = 77; then
    echo "::error::Runner lacks pre-existing Accessibility permission. Live UI install and restart were not verified; no security settings changed."
    exit 77
  fi
  test "$ax" = 0
fi
python3 -E -s -B scripts/reference_persistence.py seed "$scratch" "$app"
if test "$phase" = after; then
  /usr/bin/open -n "$app"
  "$scratch/ota" "$app" "$A" "$B"
  /usr/bin/codesign --verify --deep --strict "$app"
  test "$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" = "$B"
  test "$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist")" = "$bundle_id"
  if test "$channel" = reference; then
    for locale in en zh-Hans zh-Hant; do
      test "$(/usr/bin/plutil -extract CFBundleDisplayName raw -o - "$app/Contents/Resources/$locale.lproj/InfoPlist.strings")" = HateCut
    done
  else
    test "$(/usr/bin/plutil -extract CFBundleName raw -o - "$app/Contents/Info.plist")" = HateCut
  fi
  python3 -I -B scripts/reference_receipts.py check-installed "$scratch/verified.app.tar.gz" "$app"
  python3 -E -s -B scripts/reference_persistence.py verify "$scratch" "$app"
fi
