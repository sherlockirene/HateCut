#!/usr/bin/env bash
# Public DMG acceptance on a disposable hosted macOS runner. No credentials or test flags.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${GITHUB_REPOSITORY:-}" = sherlockirene/HateCut ]
[ "${GITHUB_REPOSITORY_ID:-}" = 1498136827 ]
case "$(uname -m)" in arm64) arch=arm64;; x86_64) arch=x64;; *) exit 2;; esac
phase="$1"
case "$phase" in before|after) ;; *) exit 2;; esac
A=0.1.20
B=0.1.21
tag="v$A-reference"
filename="HateCut-Reference-$A-$arch.dmg"
base=https://github.com/sherlockirene/HateCut/releases/download
public_get() {
  /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/curl -q --proto '=https' --proto-redir '=https' \
    --location --max-redirs 4 --fail --show-error --silent --connect-timeout 12 --max-time 180 --retry 2 "$1" -o "$2"
}
scratch="$(mktemp -d "$(cd "$RUNNER_TEMP" && pwd -P)/installed-reference.XXXXXX")"
mount="$scratch/mount"
work="$scratch/Applications"
app="$work/HateCut Reference.app"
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
public_get "$base/$tag/$filename" "$scratch/$filename"
public_get "$base/$tag/SHA256SUMS.txt" "$scratch/SHA256SUMS.txt"
python3 - "$scratch" "$filename" <<'PY'
import hashlib
from pathlib import Path
import sys
root=Path(sys.argv[1])
wanted=sys.argv[2]
rows=[r.split() for r in (root/'SHA256SUMS.txt').read_text().splitlines() if r.endswith(f'  {wanted}')]
assert len(rows)==1 and rows[0][1]==wanted
with (root/wanted).open('rb') as f:
    assert hashlib.file_digest(f,'sha256').hexdigest()==rows[0][0], wanted
print('Released A DMG downloaded anonymously and verified:', wanted)
PY
/usr/bin/hdiutil attach "$scratch/$filename" -readonly -nobrowse -mountpoint "$mount" >/dev/null
/usr/bin/ditto "$mount/HateCut Reference.app" "$app"
/usr/bin/hdiutil detach "$mount" >/dev/null
/usr/bin/codesign --verify --deep --strict "$app"
test "$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" = "$A"
bash scripts/probe-reference-finder.sh "$app" "$scratch"
cli="$app/Contents/MacOS/podcastctl"
client() {
  local profile='(version 1)(allow default)(deny process-exec (regex #"/gh$"))'
  /usr/bin/env -i HOME="$scratch/home" TMPDIR="$scratch/home" PATH=/usr/bin:/bin \
    /usr/bin/sandbox-exec -p "$profile" "$cli" "$@"
}
checked=0
for attempt in 1 2 3; do
  if client update check > "$scratch/result.json"; then checked=1; break; fi
  code="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("error",{}).get("code","unavailable"))' "$scratch/result.json")"
  printf 'Anonymous installed updater attempt %s: %s\n' "$attempt" "$code"
  test "$code" = UPDATE_NETWORK || exit 9
  sleep "$((attempt*5))"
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
  test -s "$scratch/verified.app.tar.gz"
  echo 'Installed A downloaded and verified the real B updater.'
  /usr/bin/swiftc scripts/public-reference-ota.swift -o "$scratch/ota"
  ax=0
  "$scratch/ota" --can-drive || ax=$?
  if test "$ax" = 77; then
    echo "::warning::Runner lacks pre-existing Accessibility permission. Live UI install and restart not verified; no security settings changed."
    exit 0
  fi
  test "$ax" = 0
  project="$scratch/Acceptance.podedit"
  name="Reference update acceptance"
  client --project "$project" project create > /dev/null
  client --project "$project" snapshot create --text "$name" > /dev/null
  before="$(/usr/bin/shasum -a 256 "$project" | awk '{print $1}')"
  /usr/bin/open -n "$app"
  "$scratch/ota" "$app" "$A" "$B"
  after="$(/usr/bin/shasum -a 256 "$project" | awk '{print $1}')"
  test "$before" = "$after"
  client --project "$project" snapshot list > "$scratch/project.json"
  grep -Fq "$name" "$scratch/project.json"
  echo 'Installed B can still open the unchanged test project and its named snapshot.'
fi
