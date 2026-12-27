#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
mkdir -p .build/ModuleCache
clang -Wall -Wextra -c Native/Terminal.c -o .build/Terminal.o
swiftc -swift-version 5 -module-cache-path .build/ModuleCache -import-objc-header Native/Terminal.h Native/Services.swift Native/Activity.swift Native/ControlChannel.swift Native/ProjectDiff.swift Tests/NativeSmoke.swift .build/Terminal.o -o .build/native-smoke
.build/native-smoke
swiftc -swift-version 5 -module-cache-path .build/ModuleCache -import-objc-header Native/Terminal.h Native/Services.swift Native/ControlChannel.swift Tests/ControlSmoke.swift .build/Terminal.o -o .build/control-smoke
AGENT_WATCH_CODEX="$PWD/Tests/control-peer.py" .build/control-smoke
swiftc -swift-version 5 -module-cache-path .build/ModuleCache -import-objc-header Native/Terminal.h Native/Services.swift Native/ControlChannel.swift Native/Claude.swift Tests/ClaudeSmoke.swift .build/Terminal.o -o .build/claude-smoke
.build/claude-smoke
