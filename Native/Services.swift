import Foundation
import Darwin

enum ServiceError: LocalizedError {
    case failed(String)
    var errorDescription: String? {
        switch self { case let .failed(message): return message }
    }
}

enum Environment {
    static var home: String { FileManager.default.homeDirectoryForCurrentUser.path }
    static var codex: String? { tool("codex", override:"AGENT_WATCH_CODEX") }
    static var claude: String? { tool("claude", override:"AGENT_WATCH_CLAUDE") }

    private static func tool(_ name: String, override: String) -> String? {
        let values = ProcessInfo.processInfo.environment
        let paths = (values["PATH"] ?? "").split(separator: ":").map { String($0) + "/" + name }
        return ([values[override], home + "/.local/bin/" + name,
                 "/opt/homebrew/bin/" + name, "/usr/local/bin/" + name].compactMap { $0 } + paths)
            .first { $0.hasPrefix("/") && FileManager.default.isExecutableFile(atPath: $0) }
    }

    static func prepare() {
        signal(SIGPIPE, SIG_IGN)
        let old = ProcessInfo.processInfo.environment["PATH"] ?? "/usr/bin:/bin"
        setenv("PATH", "\(home)/.local/bin:/opt/homebrew/bin:/usr/local/bin:\(old)", 1)
        setenv("TERM", "xterm-256color", 1)
        setenv("COLORTERM", "truecolor", 1)
        setenv("TERM_PROGRAM", "AgentWatch", 1)
        if getenv("LANG") == nil { setenv("LANG", "en_US.UTF-8", 1) }
    }
}

// First try the Codex daemon's local transport. Without a daemon the native
// host starts a standalone stdio process. Only child processes are managed here.
final class CodexProcess {
    private let process = Process()
    private let input = Pipe()
    private let output = Pipe()
    private let writes = DispatchQueue(label: "watch.codex.write")
    private let reads = DispatchQueue(label: "watch.codex.read")
    private let message: (String) -> Void
    private let ended: (String) -> Void
    private var stopping = false
    private var channel: ControlChannel?
    private var ready = false

    init(message: @escaping (String) -> Void, ended: @escaping (String) -> Void) {
        self.message = message
        self.ended = ended
    }

    func start(environment: [String:String] = ProcessInfo.processInfo.environment, shared: Bool = false,
               connected: @escaping () -> Void = {}) throws {
        guard let path = Environment.codex else {
            throw ServiceError.failed("Codex CLI could not be found. Install Codex or set AGENT_WATCH_CODEX to its full path.")
        }
        process.executableURL = URL(fileURLWithPath: path)
        process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        process.environment = environment
        let transport = shared ? ControlChannel() : nil
        channel = transport
        process.arguments = shared ? ["app-server", "proxy"] : ["app-server", "--stdio"]
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        if let transport = transport {
            write(transport.handshake)
            DispatchQueue.main.asyncAfter(deadline:.now()+4) { [weak self] in
                guard let self = self, !self.ready, !self.stopping else { return }
                self.stop()
                self.ended("Codex shared connection timed out.")
            }
        } else {
            ready=true
            connected()
        }
        reads.async { [self] in
            let stream = output.fileHandleForReading
            var pending = Data()
            while true {
                let chunk = stream.availableData
                if chunk.isEmpty { break }
                if let transport = transport {
                    do {
                        try transport.consume(chunk) { event in
                            switch event {
                            case .connected:
                                DispatchQueue.main.async {
                                    guard !self.stopping else { return }
                                    self.ready=true
                                    connected()
                                }
                            case .message(let line):
                                DispatchQueue.main.async { if !self.stopping { self.message(line) } }
                            case .pong(let reply): self.write(reply)
                            case .closed: self.closeChannel()
                            }
                        }
                    } catch { closeChannel() }
                    continue
                }
                var start = chunk.startIndex
                while start < chunk.endIndex, let split = chunk[start...].firstIndex(of: 10) {
                    pending.append(chunk[start..<split])
                    if let line = String(data: pending, encoding: .utf8), !line.isEmpty {
                        DispatchQueue.main.async { self.message(line) }
                    }
                    pending.removeAll(keepingCapacity: pending.count < 1024 * 1024)
                    start = split + 1
                }
                pending.append(chunk[start...])
            }
            process.waitUntilExit()
            DispatchQueue.main.async {
                if !self.stopping { self.ended("Codex exited (\(self.process.terminationStatus)). Reconnect to restore the session list.") }
            }
        }
    }

    private func closeChannel() {
        DispatchQueue.main.async { [self] in
            guard !stopping else { return }
            stop()
            ended("The shared Codex connection closed. Reconnect to continue.")
        }
    }

    func send(_ packet: [String:Any]) {
        guard !stopping, ready, let data = try? JSONSerialization.data(withJSONObject: packet) else { return }
        write(channel == nil ? data + Data([10]) : ControlChannel.encode(data))
    }

    private func write(_ data: Data) {
        writes.async { [self] in
            do { try input.fileHandleForWriting.write(contentsOf:data) }
            catch { DispatchQueue.main.async { if !self.stopping { self.ended("Codex stopped accepting messages.") } } }
        }
    }

    func stop() {
        guard !stopping else { return }
        stopping = true
        if channel != nil && ready { write(ControlChannel.encode(Data(),opcode:8)) }
        writes.async { [self] in try? input.fileHandleForWriting.close() }
        DispatchQueue.global().asyncAfter(deadline: .now() + 2) { [process] in
            if process.isRunning { process.terminate() }
        }
    }
}

// All callbacks run on the main queue. Never replay requests across servers.
// A probe for a late-starting daemon leaves the standalone process alive until
// the shared transport completes its handshake.
final class CodexConnection {
    private let post: ([String:Any]) -> Void
    private var current: CodexProcess?
    private var pending: CodexProcess?
    private var shared = false
    private(set) var generation = 0

    init(post: @escaping ([String:Any]) -> Void) { self.post = post }

    func connect() {
        stop()
        start(shared:true)
    }

    func tryShared() {
        guard current != nil, !shared, pending == nil else {
            post(["type":"sharedUnavailable"])
            return
        }
        start(shared:true)
    }

    func send(_ packet: [String:Any]) { current?.send(packet) }

    func stop() {
        generation += 1
        pending?.stop()
        pending = nil
        current?.stop()
        current = nil
    }

    private func start(shared: Bool) {
        weak var source: CodexProcess?
        let next = CodexProcess(message: { [weak self] line in
            guard let self, let source, self.current === source else { return }
            self.post(["type":"rpc","line":line])
        }, ended: { [weak self] reason in
            guard let self, let source else { return }
            self.ended(source,shared:shared,reason:reason)
        })
        source = next
        pending = next
        do {
            try next.start(shared:shared) { [weak self, weak next] in
                guard let self, let next, self.pending === next else { return }
                self.generation += 1
                self.current?.stop()
                self.current = next
                self.shared = shared
                self.pending = nil
                self.post(["type":"connected","home":Environment.home,"shared":shared])
            }
        } catch { ended(next,shared:shared,reason:error.localizedDescription) }
    }

    private func ended(_ source: CodexProcess, shared: Bool, reason: String) {
        if source === pending {
            pending = nil
            source.stop()
            if current != nil {
                post(["type":"sharedUnavailable"])
                return
            }
            if shared {
                start(shared:false)
                return
            }
        } else if source !== current { return }
        stop()
        post(["type":"offline","error":reason])
    }
}

// Raw bytes are passed through unchanged, including partial UTF-8 and terminal controls.
final class ShellSession {
    private let queue = DispatchQueue(label: "watch.pty")
    private var reader: DispatchSourceRead?
    private var buffer = Data()
    private var closed = false
    private let fd: Int32
    private let pid: pid_t
    private let output: (Data) -> Void
    private let ended: () -> Void

    init(cwd: String, cols: UInt16, rows: UInt16, shell: String = "/bin/zsh",
         output: @escaping (Data) -> Void, ended: @escaping () -> Void) throws {
        var master: Int32 = -1
        let child = aw_start(cwd, shell, cols, rows, &master)
        guard child > 0 else { throw ServiceError.failed("Unable to allocate a terminal: " + String(cString: strerror(errno))) }
        self.pid = child
        self.fd = master
        self.output = output
        self.ended = ended
        let source = DispatchSource.makeReadSource(fileDescriptor: master, queue: queue)
        self.reader = source
        source.setEventHandler { [weak self] in self?.readBytes() }
        source.setCancelHandler { [fd] in Darwin.close(fd) }
        source.resume()
        DispatchQueue.global(qos: .utility).async { [self] in
            var status: Int32 = 0
            while waitpid(child, &status, 0) == -1 && errno == EINTR {}
            queue.async { self.readBytes(); self.finish() }
        }
    }

    private func readBytes() {
        if closed { return }
        var bytes = [UInt8](repeating: 0, count: 32768)
        for _ in 0..<12 {
            let n = read(fd, &bytes, bytes.count)
            if n > 0 {
                let chunk = Data(bytes.prefix(n))
                DispatchQueue.main.async { self.output(chunk) }
            } else if n == 0 || (errno != EINTR && errno != EAGAIN) {
                finish()
                return
            } else { return }
        }
    }

    func send(_ bytes: Data) {
        queue.async { [self] in
            guard !closed else { return }
            let shouldWrite = buffer.isEmpty
            buffer.append(bytes)
            if shouldWrite { flush() }
        }
    }

    private func flush() {
        while !closed && !buffer.isEmpty {
            let n = buffer.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, $0.count) }
            if n > 0 { buffer.removeFirst(n) }
            else if errno == EAGAIN || errno == EINTR {
                queue.asyncAfter(deadline: .now() + .milliseconds(10)) { self.flush() }
                return
            } else { finish(); return }
        }
    }

    func resize(cols: UInt16, rows: UInt16) {
        queue.async { if !self.closed { _ = aw_resize(self.fd, cols, rows) } }
    }

    func stop() {
        queue.async {
            guard !self.closed else { return }
            kill(self.pid, SIGHUP)
            self.finish()
        }
    }

    private func finish() {
        guard !closed else { return }
        closed = true
        reader?.cancel()
        reader = nil
        DispatchQueue.main.async { self.ended() }
    }
}
