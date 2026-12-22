#!/bin/bash
# Offline build for macOS with Xcode command line tools. All UI dependencies are included.
set -euo pipefail
cd "$(dirname "$0")"
export MACOSX_DEPLOYMENT_TARGET=13.0
mkdir -p .build/ModuleCache
stage=$(mktemp -d "/private/tmp/agent-watch-bundle.XXXXXX")
trap 'rm -rf "$stage"' EXIT
out="$stage/Agent Watch.app"
mkdir -p "$out/Contents/MacOS" "$out/Contents/Resources"
cp -X Native/Info.plist "$out/Contents/"
cp -X Native/AgentWatch.icns "$out/Contents/Resources/"
cp -RX UI "$out/Contents/Resources/"
xcrun clang -Wall -Wextra -O2 -c Native/Terminal.c -o "$stage/Terminal.o"
xcrun swiftc -swift-version 5 -O -module-cache-path "$PWD/.build/ModuleCache" \
  -import-objc-header Native/Terminal.h Native/*.swift "$stage/Terminal.o" \
  -o "$out/Contents/MacOS/AgentWatch"
plutil -lint "$out/Contents/Info.plist"
xattr -cr "$out"
codesign --verbose=4 --force --sign - "$out"
codesign --verify --deep --strict "$out"
# Package before Finder or the Desktop sync provider can attach FinderInfo.
ditto -c -k --norsrc --keepParent "$out" "$stage/Agent-Watch-macOS.zip"
if [[ -e 'Agent Watch.app' ]]; then
  if [[ "$(plutil -extract CFBundleIdentifier raw 'Agent Watch.app/Contents/Info.plist')" != "local.agentwatch.terminal" ]]; then
    echo 'A different app already exists at Agent Watch.app' >&2
    exit 1
  fi
  mv 'Agent Watch.app' "$stage/old.app"
fi
mv "$out" .
mv "$stage/Agent-Watch-macOS.zip" .
codesign --verify --deep "Agent Watch.app"
echo "Built $PWD/Agent Watch.app"
