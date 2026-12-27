import Foundation

// Runs the app's Claude host outside the window. Each input line is a packet
// from the UI, and each output line is a packet to it.
@main
enum ClaudePeer {
    static var trust = false

    static func main() {
        Environment.prepare()
        func real(_ path: String) -> String { URL(fileURLWithPath:path).resolvingSymlinksInPath().path }
        precondition(real(Environment.home) == real(ProcessInfo.processInfo.environment["HOME"] ?? ""),
                     "Tests must not use the real home folder")
        let output = DispatchQueue(label:"peer.output")
        func post(_ packet: [String:Any]) {
            guard let data = try? JSONSerialization.data(withJSONObject:packet) else { fatalError("Invalid packet") }
            output.sync { FileHandle.standardOutput.write(data + Data([10])) }
        }
        let host = ClaudeHost(confirm:{ folder, done in
            post(["type":"confirm","folder":folder])
            done(trust)
        },post:post)
        DispatchQueue.global().async {
            while let line = readLine() {
                guard let packet = try? JSONSerialization.jsonObject(with:Data(line.utf8)) as? [String:Any] else { continue }
                DispatchQueue.main.async {
                    if packet["type"] as? String == "trust" { trust = packet["value"] as? Bool == true }
                    else { host.receive(packet) }
                }
            }
            DispatchQueue.main.async {
                host.stop()
                exit(0)
            }
        }
        dispatchMain()
    }
}
