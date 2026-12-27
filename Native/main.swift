import Cocoa
import WebKit

// Handle dragging synchronously in AppKit. The originating mouse event may
// already be gone by the time a JavaScript message reaches the app.
final class WorkspaceWindow: NSWindow {
    override func sendEvent(_ event: NSEvent) {
        let point = event.locationInWindow
        if event.type == .leftMouseDown, point.x > 82, point.x < frame.width-410,
           point.y > frame.height-50 {
            if event.clickCount == 2 { performZoom(nil) }
            else { performDrag(with: event) }
            return
        }
        super.sendEvent(event)
    }
}

// A local-only window. Commands cross this boundary as structured messages, never
// by evaluating terminal output, transcript text or an interpolated JS string.
final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private var window: NSWindow!
    private var view: WKWebView!
    private lazy var server = CodexConnection { [weak self] packet in self?.post(packet) }
    private lazy var claude = ClaudeHost(approved: { folder in
        let saved = Set(UserDefaults.standard.stringArray(forKey:"claudeFolders") ?? [])
        return ClaudeStore.within(folder) { saved.contains($0) }
    }, confirm: { [weak self] folder, done in self?.confirmFolder(folder,done) },
       post: { [weak self] packet in self?.post(packet) })
    private let activity = ActivityReader()
    private var generation: Int { server.generation }
    private var terminals: [String: ShellSession] = [:]
    private var runningTurns = 0
    private var quitting = false
    private var loaded = false
    private let entry = Bundle.main.resourceURL!.appendingPathComponent("UI/index.html")
    private let methods: Set<String> = [
        "initialize", "initialized", "thread/list", "thread/read", "thread/start",
        "thread/fork", "thread/resume", "thread/unsubscribe", "thread/turns/list", "thread/items/list", "turn/start",
        "turn/steer", "turn/interrupt", "account/rateLimits/read", "account/read",
        "fs/readDirectory", "fuzzyFileSearch", "skills/list", "app/installed", "app/read",
        "plugin/installed", "model/list", "thread/name/set", "thread/compact/start",
        "review/start", "mcpServerStatus/list", "thread/goal/get", "thread/goal/set",
        "thread/goal/clear"
    ]

    func applicationDidFinishLaunching(_ note: Notification) {
        Environment.prepare()
        setupMenu()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(self, name: "agentWatch")
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = self
        view.underPageBackgroundColor = NSColor(calibratedWhite: 0.039, alpha: 1)
        let available = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1440, height: 900)
        window = WorkspaceWindow(contentRect: NSRect(x: 0, y: 0, width: min(1500, available.width - 32),
                                               height: min(960, available.height - 32)),
                          styleMask: [.titled, .resizable, .closable, .miniaturizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "Agent Watch"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = view.underPageBackgroundColor
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 820, height: 520)
        window.contentView = view
        window.delegate = self
        window.center()
        window.setFrameAutosaveName("AgentWatch.workspace")
        #if WINDOW_TEST
        DispatchQueue.main.asyncAfter(deadline: .now()+10) { exit(10) }
        #else
        window.makeKeyAndOrderFront(nil)
        #endif
        view.loadFileURL(entry, allowingReadAccessTo: entry.deletingLastPathComponent())
        #if !WINDOW_TEST
        NSApp.activate(ignoringOtherApps: true)
        #endif
    }

    private func setupMenu() {
        let main = NSMenu()
        func menu(_ name: String) -> NSMenu {
            let item = NSMenuItem()
            let submenu = NSMenu(title: name)
            item.submenu = submenu
            main.addItem(item)
            return submenu
        }
        func shortcut(_ target: NSMenu, _ name: String, _ key: String, _ command: String, _ shift: Bool = false) {
            let i = target.addItem(withTitle: name, action: #selector(dispatchCommand(_:)), keyEquivalent: key)
            i.representedObject = command
            i.target = self
            if shift { i.keyEquivalentModifierMask = [.command, .shift] }
        }
        let app = menu("Agent Watch")
        app.addItem(withTitle:"About Agent Watch", action:#selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent:"")
        app.addItem(.separator())
        app.addItem(withTitle:"Hide Agent Watch", action:#selector(NSApplication.hide(_:)), keyEquivalent:"h")
        app.addItem(withTitle:"Quit Agent Watch", action:#selector(NSApplication.terminate(_:)), keyEquivalent:"q")
        let session = menu("Session")
        shortcut(session, "New Session", "n", "new")
        shortcut(session, "Choose Project…", "o", "choose")
        shortcut(session, "Find a Session", "k", "search")
        shortcut(session, "Refresh Sessions and Usage", "r", "refresh")
        session.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = menu("Edit")
        for (name, key, action) in [("Undo","z","undo:"),("Redo","Z","redo:"),("Cut","x","cut:"),("Copy","c","copy:"),("Paste","v","paste:"),("Select All","a","selectAll:")] {
            edit.addItem(withTitle:name,action:Selector(action),keyEquivalent:key)
        }
        shortcut(edit,"Find in Terminal", "f", "find")
        let layout = menu("View")
        shortcut(layout, "Toggle Sessions", "b", "sessions")
        shortcut(layout, "Toggle Agents", "o", "office", true)
        shortcut(layout, "Focus Agent", "1", "focus")
        shortcut(layout, "Show Workspace", "2", "workspace")
        shortcut(layout, "Expand Agents", "3", "expand")
        shortcut(layout, "Increase Text Size", "=", "larger")
        shortcut(layout, "Decrease Text Size", "-", "smaller")
        shortcut(layout, "Actual Text Size", "0", "resetFont")
        let terminals = menu("Terminal")
        shortcut(terminals, "Toggle Shell", "j", "shell")
        shortcut(terminals, "Split Right", "d", "splitRight")
        shortcut(terminals, "Split Below", "d", "splitBelow", true)
        shortcut(terminals, "Close Current Shell", "w", "closeShell", true)
        let win = menu("Window")
        win.addItem(withTitle:"Minimize",action:#selector(NSWindow.performMiniaturize(_:)),keyEquivalent:"m")
        win.addItem(withTitle:"Zoom",action:#selector(NSWindow.performZoom(_:)),keyEquivalent:"")
        NSApp.windowsMenu = win
        NSApp.mainMenu = main
    }

    @objc private func dispatchCommand(_ sender: NSMenuItem) {
        if let command = sender.representedObject as? String { post(["type":"key","command":command]) }
    }

    private func post(_ event: [String:Any]) {
        guard !quitting else { return }
        view.callAsyncJavaScript("window.agentWatchReceive(packet)", arguments: ["packet":event],
                                 in: nil, in: .page, completionHandler: nil)
    }

    private func chooseDirectory() {
        let dialog = NSOpenPanel()
        dialog.canChooseFiles = false
        dialog.canChooseDirectories = true
        dialog.canCreateDirectories = true
        dialog.allowsMultipleSelection = false
        dialog.prompt = "Use Project"
        dialog.beginSheetModal(for: window) { [weak self] response in
            if response == .OK, let dir = dialog.url { self?.post(["type":"project","cwd":dir.path]) }
        }
    }

    private func localReply(_ id: Int, _ version: Int, result: [String:Any] = [:], error: String? = nil) {
        guard generation == version else { return }
        var response: [String:Any] = ["id":id]
        if let error = error { response["error"] = ["code":-32000, "message":error] }
        else { response["result"] = result }
        if let data = try? JSONSerialization.data(withJSONObject:response) {
            post(["type":"rpc","line":String(decoding:data,as:UTF8.self)])
        }
    }

    // Explicit ! commands use Codex's user-shell method. The native prompt
    // gates this one method, which executes outside the agent sandbox.
    private func confirmShell(_ request: [String:Any], id: Int, params: [String:Any]) {
        let version = generation
        guard window.attachedSheet == nil, let command = params["command"] as? String,
              !command.isEmpty, command.utf8.count <= 65536, !command.contains("\0") else {
            localReply(id,version,error:"Cannot review this command. Use the shell instead.")
            return
        }
        let alert = NSAlert()
        alert.messageText = "Run this command on your Mac?"
        alert.informativeText = "Codex will run this in the session’s shell with your full user access, outside the agent sandbox."
        let scroll = NSScrollView(frame:NSRect(x:0,y:0,width:416,height:118))
        scroll.hasVerticalScroller = true
        let preview = NSTextView(frame:scroll.bounds)
        preview.font = .monospacedSystemFont(ofSize:12,weight:.regular)
        preview.isEditable = false
        preview.isVerticallyResizable = true
        preview.textContainer?.widthTracksTextView = true
        preview.string = command
        scroll.documentView = preview
        alert.accessoryView = scroll
        alert.addButton(withTitle:"Cancel")
        alert.addButton(withTitle:"Run Command")
        alert.beginSheetModal(for:window) { [weak self] response in
            guard let self = self, self.generation == version, !self.quitting else { return }
            guard response == .alertSecondButtonReturn else {
                self.localReply(id,version,error:"Shell command cancelled. Your draft is still here.")
                return
            }
            self.post(["type":"dispatched","id":id])
            self.server.send(request)
        }
    }

    // The CLI skips its own trust prompt when another program starts it, so
    // this app has to ask before a folder's settings can run anything.
    private func confirmFolder(_ folder: String, _ done: @escaping (Bool) -> Void) {
        guard window.attachedSheet == nil else { done(false); return }
        let alert = NSAlert()
        alert.messageText = "Do you trust the files in this folder?"
        alert.informativeText = "\(folder)\n\nClaude can read files here. Settings, hooks and MCP servers saved in this folder can run commands on your Mac."
        alert.addButton(withTitle:"Cancel")
        alert.addButton(withTitle:"Trust Folder")
        alert.beginSheetModal(for:window) { [weak self] response in
            guard let self, !self.quitting else { return }
            let allowed = response == .alertSecondButtonReturn
            if allowed {
                let saved = UserDefaults.standard.stringArray(forKey:"claudeFolders") ?? []
                UserDefaults.standard.set(Array(Set(saved + [folder])).sorted(),forKey:"claudeFolders")
            }
            done(allowed)
        }
    }

    private func shell(_ packet: [String:Any]) {
        guard let id = packet["id"] as? String else { return }
        let cols = UInt16(clamping:min(1200,max(10,packet["cols"] as? Int ?? 80)))
        let rows = UInt16(clamping:min(600,max(2,packet["rows"] as? Int ?? 24)))
        switch packet["type"] as? String {
        case "spawn":
            guard terminals[id] == nil else { return }
            let dir = packet["cwd"] as? String ?? Environment.home
            do {
                guard terminals.count < 20 else { throw ServiceError.failed("Close another shell first (20 open).") }
                var isDir: ObjCBool = false
                guard dir.hasPrefix("/"), !dir.contains("\0"), FileManager.default.fileExists(atPath:dir,isDirectory:&isDir),
                      isDir.boolValue else { throw ServiceError.failed("The project directory is unavailable.") }
                terminals[id] = try ShellSession(cwd:dir,cols:cols,rows:rows,output:{ [weak self] bytes in
                    self?.post(["type":"bytes","id":id,"data":bytes.base64EncodedString()])
                },ended:{ [weak self] in
                    self?.terminals[id] = nil
                    self?.post(["type":"exit","id":id])
                })
            } catch { post(["type":"exit","id":id,"error":error.localizedDescription]) }
        case "input":
            if let text = packet["text"] as? String { terminals[id]?.send(Data(text.utf8)) }
        case "resize": terminals[id]?.resize(cols:cols,rows:rows)
        case "close": terminals[id]?.stop()
        default: break
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.webView === view, view.url?.standardizedFileURL == entry.standardizedFileURL,
              let packet = message.body as? [String:Any] else { return }
        switch packet["type"] as? String {
        case "ready":
            loaded = true
            #if WINDOW_TEST
            let hasClaude = false
            #else
            let hasClaude = Environment.claude != nil
            #endif
            post(["type":"config","home":Environment.home,"claude":hasClaude,
                  "layout":UserDefaults.standard.dictionary(forKey:"layout") ?? [:]])
            #if WINDOW_TEST
            DispatchQueue.main.asyncAfter(deadline: .now()+0.5) {
                self.view.evaluateJavaScript("document.querySelectorAll('#agents .agent[aria-pressed=true]').length") { value, _ in
                    exit(value as? Int == 1 ? 0 : 4)
                }
            }
            #else
            server.connect()
            #endif
        case "reconnect": server.connect()
        case "tryShared":
            guard runningTurns == 0 else { post(["type":"sharedUnavailable"]); return }
            server.tryShared()
        case "rpc":
            guard let request = packet["request"] as? [String:Any] else { return }
            if let method = request["method"] as? String {
                if let id = request["id"] as? Int, let params = request["params"] as? [String:Any] {
                    if method == "watch/diff", let cwd = params["cwd"] as? String {
                        let version = generation
                        DispatchQueue.global(qos:.userInitiated).async {
                            let result = Result { try ProjectDiff.read(cwd:cwd) }
                            DispatchQueue.main.async { [weak self] in
                                switch result {
                                case .success(let text): self?.localReply(id,version,result:["text":text])
                                case .failure(let error): self?.localReply(id,version,error:error.localizedDescription)
                                }
                            }
                        }
                        return
                    }
                    if method == "thread/shellCommand" {
                        confirmShell(request,id:id,params:params)
                        return
                    }
                }
                guard methods.contains(method) else {
                    if let id = request["id"] as? Int { localReply(id,generation,error:"Unsupported request in this build.") }
                    return
                }
            } else if request["id"] == nil || (request["result"] == nil && request["error"] == nil) { return }
            server.send(request)
        case "claude": claude.receive(packet)
        case "spawn","input","resize","close": shell(packet)
        case "activity":
            if let rows = packet["rows"] as? [[String:String]] {
                activity.collect(rows) { [weak self] samples in self?.post(["type":"activity","samples":samples]) }
            }
        case "project": chooseDirectory()
        case "running": runningTurns = packet["count"] as? Int ?? 0
        case "layout":
            if let layout = packet["value"] as? [String:NSNumber] {
                UserDefaults.standard.set(layout, forKey:"layout")
            }
        case "copy":
            if let text = packet["text"] as? String {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType:.string)
            }
        case "link":
            guard let value = packet["url"] as? String, let url = URL(string:value),
                  let scheme = url.scheme?.lowercased(), ["https","http"].contains(scheme), url.host != nil else { return }
            let prompt = NSAlert()
            prompt.messageText = "Open link in your browser?"
            prompt.informativeText = url.absoluteString
            prompt.addButton(withTitle:"Open")
            prompt.addButton(withTitle:"Cancel")
            prompt.beginSheetModal(for:window) { if $0 == .alertFirstButtonReturn { NSWorkspace.shared.open(url) } }
        default: break
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let isEntry = navigationAction.request.url?.standardizedFileURL == entry.standardizedFileURL
        decisionHandler(isEntry && navigationAction.targetFrame?.isMainFrame == true ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        DispatchQueue.main.asyncAfter(deadline: .now()+2) { [weak self] in
            guard let self = self, !self.loaded, !self.quitting else { return }
            let alert = NSAlert()
            alert.messageText = "The workspace did not finish loading."
            alert.informativeText = "Reload the bundled interface. If this continues, rebuild Agent Watch from the project folder."
            alert.addButton(withTitle:"Reload")
            alert.addButton(withTitle:"Quit")
            alert.beginSheetModal(for:self.window) { choice in
                if choice == .alertFirstButtonReturn { webView.reload() }
                else { NSApp.terminate(nil) }
            }
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        loaded = false
        server.stop()
        claude.stop()
        for terminal in terminals.values { terminal.stop() }
        runningTurns = 0
        webView.reload()
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool { NSApp.terminate(nil); return false }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if !terminals.isEmpty || runningTurns > 0 {
            let alert = NSAlert()
            alert.messageText = "Quit Agent Watch?"
            alert.informativeText = "This closes \(terminals.count) shell(s) and can interrupt \(runningTurns) running turn(s)."
            alert.addButton(withTitle:"Keep Working")
            alert.addButton(withTitle:"Quit")
            if alert.runModal() != .alertSecondButtonReturn { return .terminateCancel }
        }
        quitting = true
        server.stop()
        claude.stop()
        for terminal in terminals.values { terminal.stop() }
        return .terminateNow
    }
}

let application = NSApplication.shared
let delegate = App()
application.setActivationPolicy(.regular)
application.delegate = delegate
application.run()
