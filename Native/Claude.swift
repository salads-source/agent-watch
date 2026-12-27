import Foundation
import Darwin

// Claude Code has no shared server. Each open conversation is one "claude -p"
// process that speaks newline-delimited JSON, and saved history is read from
// its transcript files. UI/claude.js turns both into the app-server protocol.
enum ClaudeCode {
    private static let efforts: Set<String> = ["low", "medium", "high", "xhigh", "max"]
    // bypassPermissions is deliberately absent. This app never turns approvals off.
    private static let modes: Set<String> = ["default", "plan", "acceptEdits", "auto", "dontAsk"]
    private static let noHooks = #"{"disableAllHooks":true}"#

    static func session(_ value: Any?) -> String? {
        guard let id = value as? String, UUID(uuidString:id) != nil else { return nil }
        return id
    }

    static func model(_ value: Any?) -> String? {
        guard let name = value as? String,
              name.range(of:#"^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,199}$"#,options:.regularExpression) != nil else { return nil }
        return name
    }

    enum Launch {
        case fresh(String)
        case resume(String)
        case fork(from: String, to: String)
        // Lookups answer questions about models, usage, skills and files. They
        // never save a session. Hooks stay off because merely selecting a
        // folder must not run anything that its settings file asks for.
        case lookup(servers: Bool, trusted: Bool)
    }

    static func arguments(_ launch: Launch, model: Any? = nil, effort: Any? = nil) -> [String] {
        var args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
                    "--permission-prompt-tool", "stdio"]
        let live = ["--include-partial-messages", "--replay-user-messages", "--forward-subagent-text"]
        switch launch {
        case .fresh(let id): args += live + ["--session-id", id]
        case .resume(let id): args += live + ["--resume", id]
        case .fork(let source, let id): args += live + ["--resume", source, "--fork-session", "--session-id", id]
        case .lookup(let servers, let trusted):
            args += ["--no-session-persistence", "--settings", noHooks]
            if !servers { args.append("--strict-mcp-config") }
            if !trusted { args += ["--setting-sources", "user"] }
            return args
        }
        if let name = self.model(model) { args += ["--model", name] }
        if let level = effort as? String, efforts.contains(level) { args += ["--effort", level] }
        return args
    }

    // Rebuild every outgoing frame from the fields this app uses, so the web
    // view cannot register hooks, add servers, change rules or skip approvals.
    static func frame(_ packet: [String:Any]) -> [String:Any]? {
        switch packet["type"] as? String {
        case "user":
            guard let id = session(packet["uuid"]), let text = packet["text"] as? String, !text.isEmpty else { return nil }
            return ["type":"user", "uuid":id, "parent_tool_use_id":NSNull(),
                    "message":["role":"user", "content":text]]
        case "request":
            guard let id = packet["id"] as? String, let request = request(packet) else { return nil }
            return ["type":"control_request", "request_id":id, "request":request]
        case "answer":
            guard let id = packet["id"] as? String else { return nil }
            var response: [String:Any] = ["request_id":id]
            if packet["allow"] as? Bool == true, let input = packet["input"] as? [String:Any] {
                response["subtype"] = "success"
                response["response"] = ["behavior":"allow", "updatedInput":input]
            } else if let message = packet["message"] as? String {
                response["subtype"] = "success"
                response["response"] = ["behavior":"deny", "message":message]
            } else {
                response["subtype"] = "error"
                response["error"] = "Unsupported by Agent Watch"
            }
            return ["type":"control_response", "response":response]
        default: return nil
        }
    }

    private static func request(_ packet: [String:Any]) -> [String:Any]? {
        let value = packet["value"]
        guard let subtype = packet["subtype"] as? String else { return nil }
        switch subtype {
        case "initialize", "interrupt", "mcp_status", "get_usage": return ["subtype":subtype]
        case "file_suggestions": return (value as? String).map { ["subtype":subtype, "query":$0] }
        case "set_model": return model(value).map { ["subtype":subtype, "model":$0] }
        case "rename_session": return (value as? String).map { ["subtype":subtype, "title":$0, "source":"host"] }
        case "set_permission_mode":
            guard let mode = value as? String, modes.contains(mode) else { return nil }
            return ["subtype":subtype, "mode":mode]
        case "effort":
            guard let level = value as? String, efforts.contains(level) else { return nil }
            return ["subtype":"apply_flag_settings", "settings":["effortLevel":level]]
        default: return nil
        }
    }
}

final class ClaudeProcess {
    private let process = Process()
    private let input = Pipe()
    private let output = Pipe()
    private let errors = Pipe()
    private let writes = DispatchQueue(label: "watch.claude.write")
    private let line: (String) -> Void
    private let ended: (String?) -> Void
    private var stopping = false
    var pid: pid_t { process.processIdentifier }

    init(line: @escaping (String) -> Void, ended: @escaping (String?) -> Void) {
        self.line = line
        self.ended = ended
    }

    func start(path: String, arguments: [String], cwd: String,
               environment: [String:String] = ProcessInfo.processInfo.environment) throws {
        process.executableURL = URL(fileURLWithPath:path)
        process.arguments = arguments
        process.currentDirectoryURL = URL(fileURLWithPath:cwd)
        // Launching the binary from a Claude Code shell would otherwise make
        // each child believe it is nested inside that session.
        process.environment = environment.filter { key, _ in
            key != "CLAUDECODE" && key != "CLAUDE_CODE_ENTRYPOINT" && key != "CLAUDE_CODE_SESSION_ID"
        }
        process.standardInput = input
        process.standardOutput = output
        process.standardError = errors
        try process.run()
        let done = DispatchGroup()
        var notes = Data()
        DispatchQueue(label:"watch.claude.errors").async(group:done) { [errors] in
            while true {
                let chunk = errors.fileHandleForReading.availableData
                if chunk.isEmpty { break }
                notes = Data((notes + chunk).suffix(4096))
            }
        }
        DispatchQueue(label:"watch.claude.read").async { [self] in
            let stream = output.fileHandleForReading
            var pending = Data()
            while true {
                let chunk = stream.availableData
                if chunk.isEmpty { break }
                var start = chunk.startIndex
                while start < chunk.endIndex, let split = chunk[start...].firstIndex(of:10) {
                    pending.append(chunk[start..<split])
                    if let text = String(data:pending,encoding:.utf8), !text.isEmpty {
                        DispatchQueue.main.async { self.line(text) }
                    }
                    pending.removeAll(keepingCapacity:pending.count < 1024 * 1024)
                    start = split + 1
                }
                pending.append(chunk[start...])
            }
            process.waitUntilExit()
            done.wait()
            let failed = process.terminationStatus != 0
            let note = String(decoding:notes,as:UTF8.self).trimmingCharacters(in:.whitespacesAndNewlines)
            DispatchQueue.main.async {
                self.ended(self.stopping || !failed ? nil :
                    note.isEmpty ? "Claude Code exited (\(self.process.terminationStatus))." : note)
            }
        }
    }

    func send(_ frame: [String:Any]) {
        guard !stopping, let data = try? JSONSerialization.data(withJSONObject:frame) else { return }
        // A failed write means the process is gone. Its exit reports the reason.
        writes.async { [input] in try? input.fileHandleForWriting.write(contentsOf:data + Data([10])) }
    }

    // Closing standard input lets Claude Code finish saving the transcript.
    func stop(now: Bool = false) {
        if now { if process.isRunning { process.terminate() } }
        guard !stopping else { return }
        stopping = true
        writes.async { [input] in try? input.fileHandleForWriting.close() }
        DispatchQueue.global().asyncAfter(deadline:.now()+10) { [process] in
            if process.isRunning { process.terminate() }
        }
    }
}

// Read-only access to saved sessions. Nothing here writes to Claude's files.
final class ClaudeStore {
    private struct Summary {
        let bytes: Int
        let modified: Date
        let row: [String:Any]?
    }
    let root: URL
    private let config: URL
    private var cache: [String:Summary] = [:]
    private static let textLimit = 50_000

    init(environment: [String:String] = ProcessInfo.processInfo.environment, home: String = Environment.home) {
        let custom = environment["CLAUDE_CONFIG_DIR"].flatMap { $0.isEmpty ? nil : URL(fileURLWithPath:$0) }
        let user = URL(fileURLWithPath:home)
        root = custom ?? user.appendingPathComponent(".claude")
        config = (custom ?? user).appendingPathComponent(".claude.json")
    }

    // The CLI records folders whose trust prompt was accepted, and a trusted
    // folder covers everything inside it.
    func trusted(_ folder: String) -> Bool {
        guard let data = try? Data(contentsOf:config),
              let saved = try? JSONSerialization.jsonObject(with:data) as? [String:Any],
              let projects = saved["projects"] as? [String:[String:Any]] else { return false }
        return Self.within(folder) { projects[$0]?["hasTrustDialogAccepted"] as? Bool == true }
    }

    static func within(_ folder: String, _ matches: (String) -> Bool) -> Bool {
        for start in Set([folder, URL(fileURLWithPath:folder).resolvingSymlinksInPath().path]) {
            var path = URL(fileURLWithPath:start).standardizedFileURL.path
            while true {
                if matches(path) { return true }
                if path == "/" || path.isEmpty { break }
                path = (path as NSString).deletingLastPathComponent
            }
        }
        return false
    }

    // Claude Code lets two processes append to one transcript, which splits the
    // conversation. Its registry of running sessions is the only warning.
    func active(excluding own: Set<pid_t> = []) -> [String:String] {
        let folder = root.appendingPathComponent("sessions")
        let files = (try? FileManager.default.contentsOfDirectory(at:folder,includingPropertiesForKeys:nil)) ?? []
        var found: [String:String] = [:]
        for file in files where file.pathExtension == "json" {
            guard let data = try? Data(contentsOf:file),
                  let entry = try? JSONSerialization.jsonObject(with:data) as? [String:Any],
                  let pid = entry["pid"] as? Int32,
                  let id = ClaudeCode.session(entry["sessionId"]),
                  let (began,parent) = Self.info(pid),
                  // The installed command may be a script that starts the CLI.
                  !own.contains(pid), !own.contains(parent) else { continue }
            // A recycled process ID belongs to something that began later.
            if let recorded = entry["startedAt"] as? Double, began > recorded/1000 + 2 { continue }
            found[id] = entry["status"] as? String ?? "idle"
        }
        return found
    }

    private static func info(_ pid: pid_t) -> (Double,pid_t)? {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var query = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
        guard sysctl(&query,4,&info,&size,nil,0) == 0, size > 0 else { return nil }
        return (Double(info.kp_proc.p_starttime.tv_sec),info.kp_eproc.e_ppid)
    }

    private struct File {
        let url: URL
        let bytes: Int
        let modified: Date
    }

    private func files() -> [File] {
        let keys: Set<URLResourceKey> = [.isRegularFileKey,.fileSizeKey,.contentModificationDateKey]
        let manager = FileManager.default
        let projects = root.appendingPathComponent("projects")
        let folders = (try? manager.contentsOfDirectory(at:projects,includingPropertiesForKeys:nil)) ?? []
        return folders.flatMap { folder in
            (try? manager.contentsOfDirectory(at:folder,includingPropertiesForKeys:Array(keys))) ?? []
        }.compactMap { url in
            guard url.pathExtension == "jsonl", UUID(uuidString:url.deletingPathExtension().lastPathComponent) != nil,
                  let values = try? url.resourceValues(forKeys:keys), values.isRegularFile == true,
                  let bytes = values.fileSize, bytes > 0, let modified = values.contentModificationDate else { return nil }
            return File(url:url,bytes:bytes,modified:modified)
        }.sorted { $0.modified > $1.modified }
    }

    func transcript(_ session: String) -> URL? {
        files().first { $0.url.deletingPathExtension().lastPathComponent.lowercased() == session.lowercased() }?.url
    }

    func list(query: String = "", offset: Int = 0, limit: Int = 60, own: Set<pid_t> = []) -> [String:Any] {
        let all = files()
        let states = active(excluding:own)
        let words = query.lowercased()
        let range = words.isEmpty ? all.dropFirst(max(0,offset)).prefix(limit) : all.prefix(400)
        var rows: [[String:Any]] = []
        for file in range {
            guard var row = summary(file) else { continue }
            if !words.isEmpty {
                let text = ["title","preview","cwd","branch"].compactMap { row[$0] as? String }.joined(separator:" ")
                guard text.lowercased().contains(words), rows.count < limit else { continue }
            }
            row["status"] = states[row["id"] as? String ?? ""]
            rows.append(row)
        }
        var result: [String:Any] = ["sessions":rows]
        if words.isEmpty && offset + limit < all.count { result["next"] = offset + limit }
        return result
    }

    private func summary(_ file: File) -> [String:Any]? {
        let path = file.url.path
        if let hit = cache[path], hit.bytes == file.bytes, hit.modified == file.modified { return hit.row }
        if cache.count > 2000 { cache.removeAll() }
        let row = describe(file)
        cache[path] = Summary(bytes:file.bytes,modified:file.modified,row:row)
        return row
    }

    private func describe(_ file: File) -> [String:Any]? {
        guard let handle = try? FileHandle(forReadingFrom:file.url) else { return nil }
        defer { try? handle.close() }
        let window = 128 * 1024
        let head = Self.lines(Self.read(handle,0,min(window,file.bytes)))
        let from = max(0,file.bytes-window)
        // The first line of a mid-file read is usually cut and fails to parse.
        let tail = from == 0 ? head : Self.lines(Self.read(handle,from,file.bytes-from))
        var row: [String:Any] = ["id":file.url.deletingPathExtension().lastPathComponent,
                                 "updatedAt":file.modified.timeIntervalSince1970]
        var command: String?
        for entry in head {
            if row["cwd"] == nil, let cwd = entry["cwd"] as? String { row["cwd"] = cwd }
            if row["created"] == nil, let time = entry["timestamp"] as? String { row["created"] = time }
            guard row["preview"] == nil, Self.isPrompt(entry), let text = Self.text(entry) else { continue }
            if text.hasPrefix("<command-") { command = command ?? text }
            else if !text.hasPrefix("<") { row["preview"] = String(text.prefix(400)) }
        }
        var generated: String?
        for entry in tail {
            if let value = entry["customTitle"] as? String { row["title"] = value }
            if let value = entry["aiTitle"] as? String { generated = value }
            if let value = entry["gitBranch"] as? String { row["branch"] = value == "HEAD" ? nil : value }
            if row["preview"] == nil, let value = entry["lastPrompt"] as? String { row["preview"] = String(value.prefix(400)) }
        }
        row["title"] = row["title"] ?? generated
        row["preview"] = row["preview"] ?? command.map { String($0.prefix(400)) }
        // Opening and closing the CLI without a message leaves an empty record.
        guard row["cwd"] != nil, row["preview"] != nil || row["title"] != nil else { return nil }
        return row
    }

    private static func read(_ handle: FileHandle, _ offset: Int, _ count: Int) -> Data {
        guard (try? handle.seek(toOffset:UInt64(offset))) != nil else { return Data() }
        return (try? handle.read(upToCount:count)) ?? Data()
    }

    private static func spans(_ data: Data) -> [Range<Int>] {
        data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return [] }
            var result: [Range<Int>] = [], start = 0
            while start < raw.count {
                let end = memchr(base+start,10,raw.count-start).map { base.distance(to:UnsafeRawPointer($0)) } ?? raw.count
                if end > start { result.append(start..<end) }
                start = end + 1
            }
            return result
        }
    }

    private static func parse(_ data: Data, _ span: Range<Int>) -> [String:Any]? {
        let start = data.startIndex
        return try? JSONSerialization.jsonObject(with:data[start+span.lowerBound..<start+span.upperBound]) as? [String:Any]
    }

    private static func lines(_ data: Data) -> [[String:Any]] { spans(data).compactMap { parse(data,$0) } }

    private static func isPrompt(_ row: [String:Any]) -> Bool {
        guard row["type"] as? String == "user", row["isMeta"] as? Bool != true, row["isSidechain"] as? Bool != true,
              row["isCompactSummary"] as? Bool != true, let message = row["message"] as? [String:Any] else { return false }
        guard let blocks = message["content"] as? [[String:Any]] else { return message["content"] is String }
        return !blocks.contains { $0["type"] as? String == "tool_result" }
    }

    private static func text(_ row: [String:Any]) -> String? {
        let content = (row["message"] as? [String:Any])?["content"]
        let value = content as? String ?? (content as? [[String:Any]])?.compactMap { $0["text"] as? String }.joined(separator:"\n")
        let clean = value?.trimmingCharacters(in:.whitespacesAndNewlines)
        return clean?.isEmpty == false ? clean : nil
    }

    // Read backwards from the end until enough prompts are found. Transcripts
    // can reach tens of megabytes, mostly request records the UI never needs.
    func read(session: String, agent: String? = nil, before: Int? = nil, limit: Int = 8,
              own: Set<pid_t> = []) throws -> [String:Any] {
        guard let main = transcript(session) else { throw ServiceError.failed("thread not found: " + session) }
        let folder = main.deletingPathExtension().appendingPathComponent("subagents")
        var url = main
        if let agent {
            guard agent.range(of:#"^[A-Za-z0-9_-]{1,80}$"#,options:.regularExpression) != nil else {
                throw ServiceError.failed("thread not found: " + session)
            }
            url = folder.appendingPathComponent("agent-" + agent + ".jsonl")
        }
        // Resolve both now. The folder may not have existed when the app began.
        guard url.resolvingSymlinksInPath().path.hasPrefix(root.resolvingSymlinksInPath().path + "/"),
              let handle = try? FileHandle(forReadingFrom:url) else {
            throw ServiceError.failed("thread not found: " + session)
        }
        defer { try? handle.close() }
        let size = Int((try? handle.seekToEnd()) ?? 0)
        let end = min(size,max(0,before ?? size))
        var window = 2 << 20
        var rows: [[String:Any]] = [], cursor: Int?
        while true {
            let from = max(0,end-window)
            let data = Self.read(handle,from,end-from)
            var spans = Self.spans(data)
            // Skip a line cut in half, unless the read began exactly on one.
            if from > 0 && !spans.isEmpty { spans.removeFirst() }
            rows = []
            var prompts = 0, first = spans.first?.lowerBound ?? 0
            for span in spans.reversed() {
                guard let row = Self.row(data,span,sidechain:agent != nil) else { continue }
                rows.append(row)
                if Self.isPrompt(row) {
                    prompts += 1
                    if prompts == limit { first = span.lowerBound; break }
                }
            }
            cursor = from + first > 0 && (from > 0 || prompts == limit) ? from + first : nil
            if prompts == limit || from == 0 || window >= 64 << 20 { break }
            window *= 4
        }
        var result: [String:Any] = ["rows":Array(rows.reversed())]
        if let cursor { result["cursor"] = cursor }
        if let status = active(excluding:own)[session] { result["status"] = status }
        if agent == nil && before == nil { result["agents"] = agents(folder) }
        return result
    }

    private static let link = Data("\"parentUuid\"".utf8)

    private static func row(_ data: Data, _ span: Range<Int>, sidechain: Bool) -> [String:Any]? {
        let wanted = data.withUnsafeBytes { raw in
            link.withUnsafeBytes { memmem(raw.baseAddress!+span.lowerBound,span.count,$0.baseAddress!,$0.count) != nil }
        }
        // Subagent transcripts mark every row as a sidechain.
        guard wanted, let row = parse(data,span), let type = row["type"] as? String,
              sidechain || row["isSidechain"] as? Bool != true else { return nil }
        // Every linked row is kept, so the UI can follow the current branch.
        var kept = row.filter { ["type","subtype","uuid","parentUuid","logicalParentUuid","timestamp","isMeta",
                                 "isCompactSummary","isApiErrorMessage","toolDenialKind"].contains($0.key) }
        switch type {
        case "user", "assistant":
            kept["message"] = trim(row["message"] ?? [:])
            if let result = row["toolUseResult"] { kept["result"] = trim(result) }
            if let origin = row["origin"] as? [String:Any] { kept["origin"] = origin["kind"] }
        case "attachment":
            // A follow-up that joined a running turn is saved as an attachment.
            if let note = row["attachment"] as? [String:Any], note["type"] as? String == "queued_command",
               note["commandMode"] as? String == "prompt" {
                kept["queued"] = trim(note["prompt"] ?? "")
                kept["uuidSource"] = note["source_uuid"]
            }
        default: break
        }
        return kept
    }

    // Drop hidden reasoning, image data and whole-file copies before they
    // cross into the web view, and cap long output.
    static func trim(_ value: Any) -> Any {
        if let text = value as? String {
            return text.utf8.count > textLimit ? String(text.prefix(textLimit)) + "\n…" : text
        }
        if let list = value as? [Any] {
            return list.compactMap { item -> Any? in
                let type = (item as? [String:Any])?["type"] as? String
                if type == "thinking" || type == "redacted_thinking" { return nil }
                if type == "image" { return ["type":"image"] }
                return trim(item)
            }
        }
        if let fields = value as? [String:Any] {
            return fields.filter { !["originalFile","originalFileContents","base64","signature"].contains($0.key) }.mapValues(trim)
        }
        return value
    }

    private func agents(_ folder: URL) -> [[String:Any]] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath:folder.path)) ?? []
        return names.filter { $0.hasPrefix("agent-") && $0.hasSuffix(".meta.json") }.compactMap { name in
            let id = String(name.dropFirst(6).dropLast(10))
            guard let data = try? Data(contentsOf:folder.appendingPathComponent(name)),
                  let meta = try? JSONSerialization.jsonObject(with:data) as? [String:Any],
                  let call = meta["toolUseId"] as? String, meta["spawnDepth"] as? Int ?? 1 <= 1 else { return nil }
            var row: [String:Any] = ["id":id,"call":call]
            row["role"] = meta["agentType"]
            row["name"] = meta["description"]
            let log = folder.appendingPathComponent("agent-" + id + ".jsonl")
            let dates = try? log.resourceValues(forKeys:[.creationDateKey,.contentModificationDateKey])
            row["created"] = dates?.creationDate?.timeIntervalSince1970
            row["updated"] = dates?.contentModificationDate?.timeIntervalSince1970
            return row
        }.sorted { ($0["created"] as? Double ?? 0) > ($1["created"] as? Double ?? 0) }.prefix(200).map { $0 }
    }
}

// Owns every Claude process the app starts. All callbacks use the main queue.
final class ClaudeHost {
    private let post: ([String:Any]) -> Void
    private let confirm: (String, @escaping (Bool) -> Void) -> Void
    private let store: ClaudeStore
    private let approved: (String) -> Bool
    private var processes: [String:ClaudeProcess] = [:]
    private let queue = DispatchQueue(label:"watch.claude.store",qos:.userInitiated)

    init(store: ClaudeStore = ClaudeStore(), approved: @escaping (String) -> Bool = { _ in false },
         confirm: @escaping (String, @escaping (Bool) -> Void) -> Void, post: @escaping ([String:Any]) -> Void) {
        self.store = store
        self.approved = approved
        self.confirm = confirm
        self.post = post
    }

    private var own: Set<pid_t> { Set(processes.values.map(\.pid)) }

    private func reply(_ id: Any?, _ result: Result<[String:Any],Error>) {
        var packet: [String:Any] = ["type":"claude","event":"reply","id":id ?? 0]
        switch result {
        case .success(let value): packet["result"] = value
        case .failure(let error): packet["error"] = error.localizedDescription
        }
        post(packet)
    }

    func receive(_ packet: [String:Any]) {
        let id = packet["id"], own = self.own, store = self.store
        func background(_ work: @escaping () throws -> [String:Any]) {
            queue.async {
                let result = Result(catching:work)
                DispatchQueue.main.async { [weak self] in self?.reply(id,result) }
            }
        }
        switch packet["op"] as? String {
        case "check":
            guard Environment.claude != nil else {
                reply(id,.failure(ServiceError.failed("Claude Code could not be found. Install it or set AGENT_WATCH_CLAUDE to its full path.")))
                return
            }
            let session = ClaudeCode.session(packet["session"])
            background { ["elsewhere":session.map { store.active(excluding:own)[$0] != nil } ?? false] }
        case "list":
            let query = packet["query"] as? String ?? "", offset = packet["offset"] as? Int ?? 0
            background { store.list(query:query,offset:offset,own:own) }
        case "read":
            guard let session = ClaudeCode.session(packet["session"]) else { return }
            let agent = packet["agent"] as? String, before = packet["before"] as? Int
            let limit = min(50,max(1,packet["limit"] as? Int ?? 8))
            background { try store.read(session:session,agent:agent,before:before,limit:limit,own:own) }
        case "start": start(packet)
        case "send":
            if let key = packet["key"] as? String, let value = packet["frame"] as? [String:Any],
               let frame = ClaudeCode.frame(value) { processes[key]?.send(frame) }
        case "stop": if let key = packet["key"] as? String { processes[key]?.stop() }
        default: break
        }
    }

    private func start(_ packet: [String:Any]) {
        let id = packet["id"]
        func fail(_ message: String) { reply(id,.failure(ServiceError.failed(message))) }
        guard let path = Environment.claude else { return fail("Claude Code could not be found.") }
        guard let key = packet["key"] as? String, processes[key] == nil else { return fail("Claude is already starting this chat.") }
        let cwd = packet["cwd"] as? String ?? Environment.home
        var isFolder: ObjCBool = false
        guard cwd.hasPrefix("/"), !cwd.contains("\0"), FileManager.default.fileExists(atPath:cwd,isDirectory:&isFolder),
              isFolder.boolValue else { return fail("The project folder is unavailable: " + cwd) }
        let trusted = store.trusted(cwd) || approved(cwd)
        let mode = packet["mode"] as? String
        if mode == "lookup" || mode == "servers" {
            run(key,path,ClaudeCode.arguments(.lookup(servers:mode == "servers",trusted:trusted)),cwd,id)
            return
        }
        guard let session = ClaudeCode.session(packet["session"]) else { return fail("Invalid Claude session.") }
        guard store.active(excluding:own)[session] == nil else { return fail("thread \(session) already has an active writer") }
        let launch: ClaudeCode.Launch
        if store.transcript(session) != nil { launch = .resume(session) }
        else if packet["existing"] as? Bool == true { return fail("thread not found: " + session) }
        else if let source = ClaudeCode.session(packet["source"]) { launch = .fork(from:source,to:session) }
        else { launch = .fresh(session) }
        let args = ClaudeCode.arguments(launch,model:packet["model"],effort:packet["effort"])
        if trusted { run(key,path,args,cwd,id); return }
        confirm(cwd) { [weak self] allowed in
            guard let self else { return }
            if allowed && self.processes[key] == nil { self.run(key,path,args,cwd,id) }
            else { self.reply(id,.failure(ServiceError.failed("Claude was not started in this folder. Your draft is still here."))) }
        }
    }

    private func run(_ key: String, _ path: String, _ args: [String], _ cwd: String, _ id: Any?) {
        weak var source: ClaudeProcess?
        let child = ClaudeProcess(line:{ [weak self] line in
            self?.post(["type":"claude","event":"line","key":key,"line":line])
        },ended:{ [weak self] error in
            guard let self, self.processes[key] === source else { return }
            self.processes[key] = nil
            var event: [String:Any] = ["type":"claude","event":"exit","key":key]
            event["error"] = error
            self.post(event)
        })
        source = child
        do {
            try child.start(path:path,arguments:args,cwd:cwd)
            processes[key] = child
            reply(id,.success([:]))
        } catch { reply(id,.failure(error)) }
    }

    func stop() { for child in processes.values { child.stop(now:true) } }
}
