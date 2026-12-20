import Foundation
import Darwin

// A separate app-server may see another client's active turn as interrupted.
// Consult a bounded tail for lifecycle and numeric context metadata only. The
// app-server still owns history, prompts, account usage and every mutation.
final class ActivityReader {
    private let root: URL
    private struct Snapshot {
        let bytes: UInt64
        let modified: Date
        var state: [String:Any]
    }
    private var cache: [String:Snapshot] = [:]
    private let queue = DispatchQueue(label: "watch.recent.activity", qos: .utility)

    init(home: URL? = nil) {
        let dir = home ?? URL(fileURLWithPath: ProcessInfo.processInfo.environment["CODEX_HOME"] ?? Environment.home + "/.codex")
        root = dir.appendingPathComponent("sessions").resolvingSymlinksInPath()
    }
    func collect(_ rows: [[String:String]], done: @escaping ([[String:Any]]) -> Void) {
        queue.async { [self] in
            if cache.count > 256 { cache.removeAll() }
            let changes = rows.prefix(40).compactMap { row -> [String:Any]? in
                guard let id = row["id"], let file = row["path"] else { return nil }
                return snapshot(id:id, path:file)
            }
            DispatchQueue.main.async { done(changes) }
        }
    }

    func snapshot(id:String, path:String) -> [String:Any]? {
        guard UUID(uuidString:id) != nil, !path.contains("\0"),
              path.hasSuffix("-" + id + ".jsonl") else { return nil }
        let url = URL(fileURLWithPath:path).resolvingSymlinksInPath()
        guard url.path.hasPrefix(root.path + "/"), url.lastPathComponent.hasPrefix("rollout-"),
              url.path.hasSuffix("-" + id + ".jsonl"),
              let attrs = try? url.resourceValues(forKeys:[.isRegularFileKey,.fileSizeKey,.contentModificationDateKey]),
              attrs.isRegularFile == true, let size = attrs.fileSize, size > 0, let modified = attrs.contentModificationDate else { return nil }
        let bytes = UInt64(size)
        if let prev = cache[id], prev.bytes == bytes, prev.modified == modified { return prev.state }
        let fd = open(url.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { return nil }
        let file = FileHandle(fileDescriptor:fd,closeOnDealloc:true)
        defer { try? file.close() }
        let count = min(size, 512 * 1024)
        guard (try? file.seek(toOffset:bytes-UInt64(count))) != nil,
              let data = try? file.read(upToCount:count) else { return nil }
        var result:[String:Any] = ["id":id, "bytes":size, "modified":modified.timeIntervalSince1970]
        var end = data.lastIndex(of:10) ?? 0
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime,.withFractionalSeconds]
        while end > 0 {
            let start = (data[..<end].lastIndex(of:10) ?? -1) + 1
            let line = data[start..<end]
            end = max(0,start-1)
            guard line.count <= 16384, let event = try? JSONSerialization.jsonObject(with:line) as? [String:Any],
                  event["type"] as? String == "event_msg", let payload = event["payload"] as? [String:Any],
                  let type = payload["type"] as? String else { continue }
            if type == "token_count", result["context"] == nil,
               let info = payload["info"] as? [String:Any],
               let usage = info["last_token_usage"] as? [String:Any],
               let total = usage["total_tokens"] as? Int, let window = info["model_context_window"] as? Int,
               window > 0, total >= 0 {
                result["context"] = ["last":["totalTokens":total],"modelContextWindow":window]
            }
            if let state = ["task_started":"working","turn_aborted":"stopped","task_complete":"done"][type],
               result["state"] == nil, let stamp = event["timestamp"] as? String, let date = parser.date(from:stamp) {
                result["state"] = state
                result["at"] = date.timeIntervalSince1970
            }
            if result["state"] != nil && result["context"] != nil { break }
        }
        cache[id] = Snapshot(bytes:bytes,modified:modified,state:result)
        return result
    }
}
