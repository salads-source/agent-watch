import Foundation
import Darwin

// No model calls or existing account data are needed here.
@main
enum NativeSmoke {
    static func wait(_ name: String, _ condition: () -> Bool) {
        let until = Date().addingTimeInterval(8)
        while !condition() && Date() < until {
            RunLoop.current.run(until: Date().addingTimeInterval(0.02))
        }
        guard condition() else { fatalError("Timed out: " + name) }
        print("ok • " + name)
    }

    static func main() throws {
        Environment.prepare()
        let folder = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let repo = folder.appendingPathComponent("Demo project")
        try FileManager.default.createDirectory(at:repo,withIntermediateDirectories:true)
        let outside = try? ProjectDiff.read(cwd:repo.path)
        precondition(outside == nil)
        func git(_ args: [String]) throws {
            let child = Process()
            child.executableURL = URL(fileURLWithPath:"/usr/bin/git")
            child.currentDirectoryURL = repo
            child.environment = ["HOME":folder.path,"GIT_CONFIG_NOSYSTEM":"1","GIT_CONFIG_GLOBAL":"/dev/null"]
            child.arguments = args
            try child.run()
            child.waitUntilExit()
            precondition(child.terminationStatus==0)
        }
        try git(["init","-q"])
        let empty = try ProjectDiff.read(cwd:repo.path)
        precondition(empty.contains("No changes"))
        let filename = repo.appendingPathComponent("test file.txt")
        try Data("staged\n".utf8).write(to:filename)
        try git(["add","test file.txt"])
        try Data("updated\n".utf8).write(to:filename)
        try Data("private contents".utf8).write(to:repo.appendingPathComponent("untracked.txt"))
        let diff = try ProjectDiff.read(cwd:repo.path)
        precondition(diff.contains("untracked.txt") && !diff.contains("private contents"))
        precondition(diff.contains("+staged") && diff.contains("+updated"))
        print("ok • local /diff on clean, staged, unstaged and untracked files")
        let reader = ActivityReader(home:folder)
        let sessions = folder.appendingPathComponent("sessions")
        try FileManager.default.createDirectory(at:sessions,withIntermediateDirectories:true)
        let uuid = UUID().uuidString
        let file = sessions.appendingPathComponent("rollout-unit-\(uuid).jsonl")
        let started = #"{"timestamp":"2026-12-20T01:00:00.000Z","type":"event_msg","payload":{"type":"task_started"}}"#
        let usage = #"{"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"total_tokens":42},"model_context_window":120}}}"#
        let finished = started.replacingOccurrences(of:"task_started",with:"task_complete")
        try Data((started+"\n"+usage+"\n"+String(finished.prefix(28))).utf8).write(to:file)
        let snapshot = reader.snapshot(id:uuid,path:file.path)
        precondition(snapshot?["state"] as? String == "working" && snapshot?["context"] != nil)
        try Data((started+"\n"+finished+"\n").utf8).write(to:file)
        precondition(reader.snapshot(id:uuid,path:file.path)?["state"] as? String == "done")
        precondition(reader.snapshot(id:uuid,path:folder.appendingPathComponent(file.lastPathComponent).path)==nil)
        try FileManager.default.removeItem(at:file)
        print("ok • metadata-only lifecycle, partial lines, path bounds")
        var env = ProcessInfo.processInfo.environment
        env["CODEX_HOME"] = folder.path
        var replies = [Int: [String:Any]]()
        let service = CodexProcess(message: { line in
            guard let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String:Any], let id = object["id"] as? Int else { return }
            replies[id] = object
        }, ended: { message in fatalError(message) })
        try service.start(environment: env)
        defer { service.stop() }
        func rpc(_ id: Int, _ method: String, _ params: [String:Any]) -> [String:Any] {
            service.send(["id":id, "method":method, "params":params])
            wait(method) { replies[id] != nil }
            guard let result = replies[id]?["result"] as? [String:Any] else { fatalError("RPC error: \(String(describing: replies[id]))") }
            return result
        }
        _ = rpc(1, "initialize", ["clientInfo":["name":"agent_watch","version":"1.0.0","title":"Agent Watch"],"capabilities":["experimentalApi":false,"requestAttestation":false]])
        service.send(["method":"initialized","params":[:]])
        _ = rpc(2, "thread/list", ["sourceKinds":["cli","vscode","appServer"],"sortKey":"updated_at","limit":60])
        let thread = rpc(3, "thread/start", ["cwd":folder.path,"sandbox":"workspace-write","ephemeral":true])["thread"] as! [String:Any]
        let read = rpc(4,"thread/read",["threadId":thread["id"]!])
        precondition((read["thread"] as? [String:Any])?["id"] as? String == thread["id"] as? String)
        service.stop()
        // Redirect zsh initialization to the empty test directory.
        setenv("ZDOTDIR", folder.path, 1)
        var output = Data()
        var ended = false
        let shell = try ShellSession(cwd: folder.path, cols: 81, rows: 29,
                                     output:{ output.append($0) }, ended:{ended=true})
        defer { shell.stop() }
        func has(_ text: String) -> Bool { String(decoding:output,as:UTF8.self).contains(text) }
        shell.send(Data("stty size; pwd\r".utf8))
        wait("real PTY and working directory") { has("29 81") && has(folder.lastPathComponent) }
        shell.resize(cols:112,rows:36)
        shell.send(Data("stty size; printf '\\360\\237\\220\\210\\n'\r".utf8))
        wait("window size and UTF-8") { has("36 112") && has("🐈") }
        shell.send(Data("exit\r".utf8))
        wait("shell exit") { ended }
    }
}
