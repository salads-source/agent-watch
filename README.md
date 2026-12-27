# Agent Watch

A standalone macOS terminal for Codex and Claude Code. Switch conversations on the left, work in the agent terminal in the center, and compare parallel agent runs on the timeline. Open a real zsh shell below the conversation whenever you need one.

![Agent Watch with sample sessions, a conversation, and three subagents on a shared timeline](docs/workspace.png)

## Quick start

Use macOS 13 or later with the Xcode Command Line Tools and at least one agent: the [Codex CLI](https://developers.openai.com/codex/cli/) or [Claude Code](https://code.claude.com/docs/en/overview). From the root of a fresh checkout, run

```sh
./build.sh
open "Agent Watch.app"
```

The script builds for your Mac and creates **Agent Watch.app** and **Agent-Watch-macOS.zip**. Both are local build products excluded from Git. The app is ad hoc signed and has no Apple notarization. After the first build, double-click the app to reopen it.

Agent Watch uses the Codex CLI already installed on your Mac. It looks in `~/.local/bin`, Homebrew locations, then PATH. For a custom installation set `AGENT_WATCH_CODEX` to the full executable path when launching the binary. Use the same Codex home and account as your other client. If sign-in is required, press **⌘J**, run `codex login`, then press **⌘R**. If the running server still reports you as signed out, quit and reopen the app.

### Claude Code

Agent Watch also finds `claude` in `~/.local/bin`, Homebrew locations or PATH. Set `AGENT_WATCH_CLAUDE` to use a different executable. The app has no Claude sign-in of its own. It runs your installed CLI, with the account, settings and permission rules you already use. If sign-in is required, press **⌘J**, run `claude auth login`, then press **⌘R**.

When both agents are installed, the session list shows their chats together with the agent’s name on each row. Pick the agent for a new chat with the button beside the model name, or with `/agent`. The app remembers your last choice. A chat stays with the agent that started it.

![Codex and Claude sample chats in one session list, with a Claude chat and its subagent open](docs/claude.png)

## First run

1. Choose an existing local session, or press **⌘O** to pick a folder for a new conversation. **⌘N** starts a draft in the current project. The agent creates the chat when you send the first message.
2. Type in the agent prompt and press **Return**. **Shift Return** inserts a line break. During a running turn you can send a follow-up or press **Stop**.
3. To try the timeline, try “Use two subagents to review the project structure and the test coverage separately. Report back without editing files.” This starts real work and can consume usage.
4. Select an agent to see its task, reply, actions and changed files. Press **⌘3** to expand the panel.
5. Press **⌘J** for an interactive shell. Shell processes, unsent drafts and their selected references stay with their session while the window stays open.

| Shortcut | Action |
| --- | --- |
| ⌘K | Find sessions by title, project or Git branch |
| ⌘N / ⌘O | New session / choose a project |
| ⌘B / ⇧⌘O | Toggle sessions / agents |
| ⌘1 / ⌘2 / ⌘3 | Focus / workspace / expanded agents |
| ⌘J | Show or hide the current session’s shells |
| ⌘D / ⇧⌘D | Split shell right / below |
| ⇧⌘W | Close the focused shell |
| ⌘F | Search loaded messages or focused shell scrollback |
| ⌘R | Refresh sessions, history and usage |
| ⌘= / ⌘− / ⌘0 | Adjust or reset text size |

Drag pane boundaries to resize them. You can open four shells per conversation, up to 20 total. Hiding the shell drawer keeps the shell running. Closing a live shell asks for confirmation. Quitting closes your terminals and the app’s connection to Codex, and stops its Claude processes. A standalone server exits with the app. The shared Codex daemon stays running. Save work first.

## Agent timeline

The Agents panel compares the latest run of the lead agent and each direct subagent in this session. Each bar shows elapsed time on the same scale, including time waiting for input. The ruler starts at the earliest displayed run. Agents without usable timing data still show their status. The panel uses the history and live events available to this client.

- Move across the timeline or focus a row and use **← / →** to count overlapping runs. **Esc** clears the cursor.
- Use **↑ / ↓** or **Home / End** to move between agents. Press **Return** to inspect one. The list scrolls as the team grows.
- **Activity** lists the most recent actions first. **Files** lists unique paths from recorded file changes. The expanded layout places the inspector beside the timeline when there is room.

## Prompt commands and mentions

Type **/** at the start of your prompt to open the command menu. Use **↑ ↓** to navigate, **Tab** to complete a command without running it, **Return** to run it, and **Esc** to dismiss the menu. You can also click the small **/**, **$** and **@** buttons under the prompt. Try `/status` first. It shows the session and remaining usage without starting a model turn.

- Type **$** within a prompt to search enabled skills, callable apps and installed plugins. Choose a result to bind its exact identity, then keep writing. For example, choose a skill and type “review this function.” The selection travels with the prompt as a Codex skill or mention input.
- Type **@** for the project root or **@** followed by part of a filename to search nested paths. Choose a result with Tab, Return or a click. Tab on a folder without spaces searches inside it. A file mention inserts a relative path. Selecting a PNG, JPEG, WebP or GIF attaches a local image for the next submission. Remove a reference using its **×** button or by editing the marker.
- Type **!** followed by a shell command to request a local run. Review the native confirmation first. This uses Codex’s user shell with your full macOS permissions outside the agent sandbox. Cancel restores your draft. The interactive shell remains available with **⌘J**.

| Task | Commands |
| --- | --- |
| Inspect the session | `/help`, `/status`, `/usage`, `/pwd`, `/mcp`, `/mcp verbose` |
| Select tools and files | `/skills`, `/apps`, `/plugins`, `/mention` |
| Choose settings | `/model`, `/fast`, `/plan`, `/default` |
| Manage conversations | `/new [name]`, `/clear [name]`, `/resume [search]`, `/rename [name]`, `/fork`, `/compact` |
| Inspect agents | `/agents` opens session search and `/subagents` opens the agent picker |
| Work with a project | `/cd` opens the project chooser, `/diff` shows staged and unstaged patches and lists untracked names, `/init` prepares an editable prompt, `/review [instructions]` starts or configures an inline review |
| Manage goals | `/goal` shows the objective. Use `/goal <objective>`, `/goal edit`, `/goal pause`, `/goal resume` or `/goal clear` |
| Navigate | `/copy`, `/find [text]`, `/shell`, `/refresh` |

Model, effort, speed and mode selections apply on the next new turn in that chat. Fast mode can consume more usage. Send `/plan <prompt>` to start a planning turn directly. Use `/default` or the Plan badge to leave plan mode. Reviews, goal work and compaction may use model quota.

These commands are implemented by Agent Watch using the [Codex app server](https://developers.openai.com/codex/app-server/) and local controls. The available subset differs from the [Codex CLI](https://developers.openai.com/codex/cli/slash-commands/). In a Claude chat, `/fast`, `/apps`, `/plugins`, `/goal` and `!command` are not available. Any other command that Agent Watch does not have itself, such as `/init` or one of your skills, goes to Claude Code if it has a command with that name. Unknown command names stay in the draft. Start a message with `//` to send a literal leading slash, for example `//status` to discuss the command itself.

## Sending in existing chats

Look at the connection label in the top bar.

- **Codex · Shared** means Agent Watch has connected to the existing Codex daemon through the CLI’s local control channel. When the daemon owns a conversation, you can resume the same thread. A follow-up to an active turn uses its exact ID.
- **Codex · Standalone** means no shared connection was established at launch, so Agent Watch started its own local server. It can still open new chats and resume released sessions.

Two windows can use the same chat when they share the Codex server that owns it. A separate server can read a saved conversation while the original server still holds its writer, even after the task says **Done**.

- In standalone mode, **Connect to shared Codex** checks for a daemon that started after Agent Watch opened. Finish active turns and pending requests first. If the connection fails during the handshake, the standalone server stays open. Connecting never sends your draft.
- **Retry in this chat** sends the draft to the original thread. If a separate server still owns it, close the chat in that client and allow time for Codex to release it. Agent Watch unsubscribes when you leave an idle chat, or when its background turn finishes. Codex controls the [unload delay after the last subscriber leaves](https://learn.chatgpt.com/docs/app-server).
- **Continue in a branch** is optional. It creates an independent thread with the saved history and copies your draft for review. Press Send to submit there.

If the history page is unavailable because the thread is unloaded, Agent Watch tries a read-only lookup before showing **Chat unavailable**. A newly opened chat may have no saved transcript until its first message. **Retry loading** checks again. **New chat here** opens a draft in the same project with your unsent text and references. It does not restore missing history or send anything.

## How Claude chats work

Claude Code has no shared server. Each open Claude chat is one `claude` process, started when you send a message and closed when you leave the chat with no work running. Selecting a chat only reads its saved transcript.

- **Folder trust.** Claude Code skips its trust question when another app starts it, so Agent Watch asks before the first message in a folder you have not trusted. Until then, the folder’s own settings, hooks and MCP servers stay off. Folders you trusted in Claude Code are not asked about again.
- **Open elsewhere.** Claude Code lets two processes write to the same chat, which splits its history. Agent Watch checks Claude’s list of running sessions before each new turn and does not send if the chat is open in another process. Exit it there and choose **Retry in this chat**, or choose **Continue in a branch**. The check cannot see a session on another Mac, or stop one that opens the chat later.
- **Branches** are saved when you send their first message. An unsent branch is gone after you quit.
- **Approvals** cover commands, file changes, other tools, questions and plans. Your existing Claude permission rules still apply first. Agent Watch never starts Claude with approvals turned off.
- **In the terminal.** Chats started here do not appear in Claude Code’s `/resume` list. Open one with `claude --resume <session-id>`. The ID is the file name under `~/.claude/projects`.
- **Usage** shows the plan limits that Claude Code reports. API key accounts have none.

## Sessions, approvals and usage

The sidebar opens in recent activity order. Use the folder icon beside **Recent sessions** to group chats by project. Agent Watch remembers this choice and shows the Git branch when Codex provides it.

Select **Worked for** or an action count to expand a run of completed tools. Searching the conversation with **⌘F** opens matching groups. Live activity, unsuccessful commands and file changes stay individually visible.

- The app uses the local [Codex app server](https://developers.openai.com/codex/app-server/) via `codex app-server proxy` with WebSocket framing over the CLI’s Unix socket, with a standalone stdio fallback at startup. Session history, access to tools and model availability depend on that CLI and its configuration. Opening a transcript reads history. A conversation resumes on the first send. Standard input requests, per-command and per-file approvals, and turn-scoped permission requests are handled in the app. Connector-specific sign-in/forms may require the original client.
- The session list covers local CLI, VS Code and app-server conversations returned by Codex. Load earlier sessions and messages on demand. Remote-only conversations and other clients’ unsaved views may be absent. Active sessions in another app are best effort. An active turn with no confirmed matching ID stays read-only until it finishes.
- For recent listed sessions, the native bridge checks up to the final 512 KiB of the corresponding local rollout under `CODEX_HOME/sessions` for lifecycle and token counts. The bridge returns only numeric metadata and state from this check. The session transcript comes separately from Codex. Missing records, stale logs and background clients can delay activity updates.
- Account usage displays **percentage remaining** for each window and local reset times supplied by Codex. A second usage bucket appears in a selector if available. A failed refresh marks older values as cached. A missing value is unavailable, never fabricated. **Context** is an estimate of the current conversation’s percentage used, based on reported token counts. It is separate from account usage.
- The shells run as your macOS user and have their usual access. The Codex process uses its own configured permissions. There is no local web server. The UI uses bundled assets, renders supported Markdown without loading remote images, and asks before opening external HTTP links. It keeps pane preferences in macOS defaults. Codex and your shell manage their own session files and history.

## Build and verify

The macOS build uses Swift, AppKit, WebKit and a small C pseudo-terminal bridge. Run `./build.sh` with Xcode command line tools installed to rebuild for the current Mac. No npm, network access or package installation is needed for the app or the build. The script signs in a temporary directory and creates a ZIP before Desktop synchronization can add Finder metadata. If strict signature checking complains about FinderInfo in a synced folder, verify the extracted ZIP in a non-synced folder.

To run the full non-graphical suite, use Python 3, Node.js 24.15 or later in the 24.x series (or Node.js 26+) and npm. Tests use the installed Codex CLI (tested with 0.179.0), the installed Claude Code (tested with 2.1.358, skipped if missing), isolated temporary homes and synthetic local providers. They do not send a prompt to a paid model.

```sh
npm ci
npm test
```

- `Tests/native.sh` exercises Swift ↔ Codex stdio, local Git diff handling, a real PTY and a pipe-only test peer for the shared transport.
- `node --test Tests/*.test.cjs`, `node Tests/live.cjs`, `node Tests/paginated.cjs` and `node Tests/writer.cjs` check completion ranges, protocol requests, both history formats, conflicting writers and branch recovery.
- `node Tests/claude-live.cjs` drives the installed Claude Code through the app’s native host and UI bridge. `Tests/claude.test.cjs` and `Tests/claude-ui.cjs` cover the bridge and the window with both agents.
- `npm test` runs these checks and the DOM-based UI integration suite.
- `Tests/window.sh` is a separate native smoke test for a logged-in Mac graphical session. It loads the WebKit interface without starting Codex. It requires access to the graphical desktop.

## Contributing

Keep each commit focused on one change and follow [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/). For example, a fix to draft handling could use `fix(composer): preserve drafts when switching sessions`. Run the tests and build locally before submitting a change. Keep session logs, credentials and generated app bundles out of Git.

## Bundled dependencies

The third-party browser libraries are MIT licensed. Their license files are included in `UI/vendor` and copied into the app. Runtime bundles omit external source map references.

| Library | Version | Purpose |
| --- | --- | --- |
| @xterm/xterm | 6.1.0-beta.304 | Interactive terminal emulation |
| @xterm/addon-search | 0.17.0-beta.301 | Shell scrollback search |
| marked | 17.0.5 | Markdown tokenization |

## Earlier experiments

The old **Agent Watch.command** still opens the read-only Python timeline. It can also be run with `python3 watch.py --once`, `python3 watch.py --replay` or `python3 watch.py --parent ID_PREFIX --days 14`. It reads local JSONL session files, and shows the most recent group of overlapping runs. Stop it with Control-C.

The [original office prototype](office-prototype.html) and its [concept illustration](office-concept.png) are archived design experiments.
