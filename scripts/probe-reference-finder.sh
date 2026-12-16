#!/bin/bash
# Ordinary Launch Services launch, no internal startup flags.
# A visible-sized native window proves the app did not exit; not a DOM or FCP assertion.
set -euo pipefail
app="$1"
scratch="$2"
identifier="${3:-com.hatecut.reference}"
case "$identifier" in
  com.hatecut.desktop|com.hatecut.reference) ;;
  *) exit 2 ;;
esac
exe="$app/Contents/MacOS/podcast-desktop"
test -x "$exe"
test "$(plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist")" = "$identifier"
cat > "$scratch/windows.swift" <<'SWIFT'
import CoreGraphics
import Foundation
let wanted = Int(CommandLine.arguments[1])!
let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] ?? []
let visible = list.contains { window in
    guard let pid = window[kCGWindowOwnerPID as String] as? Int, pid == wanted,
          let bounds = window[kCGWindowBounds as String] as? [String: Any],
          let width = bounds["Width"] as? Double, let height = bounds["Height"] as? Double else { return false }
    return width >= 480 && height >= 360 && (window[kCGWindowLayer as String] as? Int ?? -1) == 0
}
exit(visible ? 0 : 1)
SWIFT
/usr/bin/swiftc "$scratch/windows.swift" -o "$scratch/visible-window"
/usr/bin/open -g -n "$app"
pid=""
app_pid() {
  ps -axo pid=,command= | awk -v binary="$exe" '
    { child=$1; sub(/^[[:space:]]*[0-9]+[[:space:]]+/, ""); if ($0 == binary) {print child; exit} }'
}
cleanup() {
  if [ -n "$pid" ] && [ "$(app_pid)" = "$pid" ]; then kill -TERM "$pid" || true; fi
}
trap cleanup EXIT
for try in $(seq 1 45); do
  pid="$(app_pid)"
  if [ -n "$pid" ] && "$scratch/visible-window" "$pid"; then
    echo 'Normal Finder launch created a visible-sized native window (not a DOM/FCP assertion).'
    exit 0
  fi
  sleep 1
done
echo "Normal Finder launch did not produce a visible-sized application window within 45 seconds." >&2
exit 1
