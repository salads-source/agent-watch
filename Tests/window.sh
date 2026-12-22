#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
stage=$(mktemp -d /private/tmp/agent-watch-test.XXXXXX)
trap 'rm -rf "$stage"' EXIT
mkdir -p .build/ModuleCache "$stage/Test.app/Contents/Resources" "$stage/Test.app/Contents/MacOS"
cp -RX UI "$stage/Test.app/Contents/Resources/"
cp -X Native/Info.plist "$stage/Test.app/Contents/"
clang -c Native/Terminal.c -o "$stage/Terminal.o"
swiftc -D WINDOW_TEST -swift-version 5 -module-cache-path "$PWD/.build/ModuleCache" -import-objc-header Native/Terminal.h Native/*.swift "$stage/Terminal.o" -o "$stage/Test.app/Contents/MacOS/AgentWatch"
"$stage/Test.app/Contents/MacOS/AgentWatch"
echo 'ok • WebKit agent panel and native bridge'
