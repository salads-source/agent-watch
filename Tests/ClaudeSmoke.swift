import Foundation

// Launch arguments, the outgoing frame allowlist and the transcript reader.
@main
enum ClaudeSmoke {
    static func main() throws {
        let id = UUID().uuidString.lowercased(), other = UUID().uuidString.lowercased()
        let launches: [ClaudeCode.Launch] = [.fresh(id),.resume(id),.fork(from:other,to:id),
            .lookup(servers:false,trusted:true),.lookup(servers:false,trusted:false),.lookup(servers:true,trusted:false)]
        for launch in launches {
            let args = ClaudeCode.arguments(launch,model:"--dangerously-skip-permissions",effort:"--settings")
            precondition(!args.joined(separator:" ").contains("dangerously"))
            precondition(!args.contains("--model") && !args.contains("--effort"))
            precondition(args.contains("--permission-prompt-tool"))
        }
        precondition(ClaudeCode.arguments(.fresh(id),model:"opus[1m]",effort:"high").suffix(4) == ["--model","opus[1m]","--effort","high"])
        let untrusted = ClaudeCode.arguments(.lookup(servers:false,trusted:false))
        precondition(untrusted.contains(#"{"disableAllHooks":true}"#) && untrusted.contains("--strict-mcp-config"))
        precondition(untrusted.suffix(2) == ["--setting-sources","user"])
        precondition(ClaudeCode.session("../../etc/passwd") == nil && ClaudeCode.session(id) == id)

        func request(_ subtype: String, _ value: Any? = nil) -> [String:Any]? {
            var packet: [String:Any] = ["type":"request","id":"1","subtype":subtype,"hooks":["x"]]
            packet["value"] = value
            return ClaudeCode.frame(packet)?["request"] as? [String:Any]
        }
        precondition(request("set_permission_mode","bypassPermissions") == nil)
        precondition(request("mcp_set_servers",[:]) == nil && request("apply_flag_settings",[:]) == nil)
        precondition(request("effort","ultra") == nil && request("set_model","a b") == nil)
        precondition(request("set_permission_mode","plan")?["mode"] as? String == "plan")
        let initialize = request("initialize") ?? [:]
        precondition(initialize.count == 1,"Hooks cannot be registered from the web view")
        precondition(ClaudeCode.frame(["type":"control_request","request":["subtype":"initialize"]]) == nil)
        precondition(ClaudeCode.frame(["type":"user","uuid":"x","text":"hi"]) == nil)
        let denied = ClaudeCode.frame(["type":"answer","id":"1","message":"No"])?["response"] as? [String:Any]
        precondition((denied?["response"] as? [String:Any])?["behavior"] as? String == "deny")
        let vague = ClaudeCode.frame(["type":"answer","id":"1","allow":true])?["response"] as? [String:Any]
        precondition(vague?["subtype"] as? String == "error","An incomplete answer never approves anything")
        print("ok • Claude launch arguments and outgoing frame allowlist")

        let home = URL(fileURLWithPath:NSTemporaryDirectory()).appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at:home) }
        let store = ClaudeStore(environment:[:],home:home.path)
        precondition((store.list()["sessions"] as? [Any])?.isEmpty == true)
        let project = home.appendingPathComponent(".claude/projects/-demo")
        try FileManager.default.createDirectory(at:project,withIntermediateDirectories:true)
        func json(_ row: [String:Any]) -> String {
            String(decoding:try! JSONSerialization.data(withJSONObject:row),as:UTF8.self)
        }
        func prompt(_ n: Int) -> [String] {
            let parent: Any = n == 0 ? NSNull() : "a\(n-1)"
            return [json(["type":"user","uuid":"p\(n)","parentUuid":parent,"timestamp":"2026-12-20T01:00:00Z","cwd":"/demo","gitBranch":"main",
                          "message":["role":"user","content":"Question \(n)"]]),
                    json(["type":"api-request","body":String(repeating:"x",count:40_000)]),
                    json(["type":"assistant","uuid":"a\(n)","parentUuid":"p\(n)","timestamp":"2026-12-20T01:00:01Z",
                          "message":["id":"m\(n)","content":[["type":"thinking","thinking":"private reasoning"],["type":"text","text":"Answer \(n) 🐈"]]]])]
        }
        // About 5 MB, so the reader has to widen its window and page back.
        var lines = (0..<120).flatMap(prompt)
        lines.append(json(["type":"custom-title","customTitle":"My title","sessionId":id]))
        lines.append(#"{"type":"user","uuid":"cut"#)
        let file = project.appendingPathComponent(id + ".jsonl")
        try Data(lines.joined(separator:"\n").utf8).write(to:file)
        try Data("notes".utf8).write(to:project.appendingPathComponent("notes.jsonl"))
        let sessions = store.list()["sessions"] as? [[String:Any]] ?? []
        precondition(sessions.count == 1 && sessions[0]["title"] as? String == "My title")
        precondition(sessions[0]["preview"] as? String == "Question 0" && sessions[0]["cwd"] as? String == "/demo")
        precondition((store.list(query:"nothing like this")["sessions"] as? [Any])?.isEmpty == true)
        precondition((store.list(query:"my TITLE")["sessions"] as? [Any])?.count == 1)
        var seen: [String] = [], before: Int?, pages = 0
        repeat {
            let page = try store.read(session:id,before:before,limit:7)
            let rows = page["rows"] as? [[String:Any]] ?? []
            precondition(!String(describing:rows).contains("private reasoning"))
            seen = rows.compactMap { $0["type"] as? String == "user" ? $0["uuid"] as? String : nil } + seen
            before = page["cursor"] as? Int
            pages += 1
        } while before != nil && pages < 40
        precondition(seen == (0..<120).map { "p\($0)" },"Every prompt is read exactly once, in order")
        for bad in [other,"../notes"] { precondition((try? store.read(session:bad)) == nil) }
        precondition((try? store.read(session:id,agent:"../../../x")) == nil)
        print("ok • Claude transcripts: listing, search, paging, cut lines and hidden reasoning")

        let sessionsFolder = home.appendingPathComponent(".claude/sessions")
        try FileManager.default.createDirectory(at:sessionsFolder,withIntermediateDirectories:true)
        let pid = ProcessInfo.processInfo.processIdentifier
        func register(_ pid: Int32, _ started: Double) throws {
            try Data(json(["pid":pid,"sessionId":id,"status":"busy","startedAt":started]).utf8)
                .write(to:sessionsFolder.appendingPathComponent("1.json"))
        }
        let now = Date().timeIntervalSince1970*1000
        try register(pid,now)
        precondition(store.active()[id] == "busy" && store.active(excluding:[pid]).isEmpty)
        precondition(store.active(excluding:[getppid()]).isEmpty,"A child of our own process is ours")
        try register(pid,now-3_600_000)
        precondition(store.active().isEmpty,"A reused process ID is not the recorded session")
        try register(2_000_000_000,now)
        precondition(store.active().isEmpty)
        precondition(!store.trusted("/demo/app"))
        try Data(json(["projects":["/demo":["hasTrustDialogAccepted":true],"/other":["hasTrustDialogAccepted":false]]]).utf8)
            .write(to:home.appendingPathComponent(".claude.json"))
        precondition(store.trusted("/demo/app") && !store.trusted("/other") && !store.trusted("/demolition"))
        print("ok • Claude sessions open elsewhere and folder trust")
    }
}
