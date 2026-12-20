import Foundation
import CryptoKit

// The installed "codex app-server proxy" transports bytes to the existing
// per-user Unix socket. It expects plain WebSocket text frames, unlike --stdio.
// No service is exposed, no socket path is guessed and no token is read here.
final class ControlChannel {
    enum Event {
        case connected
        case message(String)
        case pong(Data)
        case closed
    }
    private let key: String
    private var received = Data()
    private var partial: Data?
    private var upgraded = false
    private let maximum = 64 * 1024 * 1024

    init() {
        key = Data((0..<16).map { _ in UInt8.random(in: 0...255) }).base64EncodedString()
    }

    var handshake: Data {
        Data(["GET / HTTP/1.1","Host: localhost","Upgrade: websocket",
              "Connection: Upgrade","Sec-WebSocket-Key: " + key,
              "Sec-WebSocket-Version: 13","",""].joined(separator:"\r\n").utf8)
    }

    private func validate(_ header: Data) throws {
        let lines = String(decoding:header,as:UTF8.self).components(separatedBy:"\r\n")
        var fields = [String:String]()
        for line in lines.dropFirst() {
            guard let split = line.firstIndex(of:":") else { continue }
            fields[line[..<split].lowercased()] = line[line.index(after:split)...].trimmingCharacters(in:.whitespaces)
        }
        // RFC 6455 requires this particular digest for Sec-WebSocket-Accept.
        let joined = Data((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8)
        let expected = Data(Insecure.SHA1.hash(data:joined)).base64EncodedString()
        guard lines.first?.hasPrefix("HTTP/1.1 101 ") == true,
              fields["upgrade"]?.lowercased() == "websocket",
              fields["connection"]?.lowercased().split(separator:",").contains(where: { $0.trimmingCharacters(in:.whitespaces) == "upgrade" }) == true,
              fields["sec-websocket-accept"] == expected else {
            throw ServiceError.failed("The Codex control channel did not accept a connection.")
        }
    }

    static func encode(_ payload: Data, opcode: UInt8 = 1) -> Data {
        var frame = Data([0x80 | opcode])
        switch payload.count {
        case 0...125: frame.append(0x80 | UInt8(payload.count))
        case 126...65535:
            frame.append(0xfe)
            withUnsafeBytes(of:UInt16(payload.count).bigEndian) { frame.append(contentsOf:$0) }
        default:
            frame.append(0xff)
            withUnsafeBytes(of:UInt64(payload.count).bigEndian) { frame.append(contentsOf:$0) }
        }
        let mask = (0..<4).map { _ in UInt8.random(in:0...255) }
        frame.append(contentsOf:mask)
        var bytes = payload
        bytes.withUnsafeMutableBytes { (buffer:UnsafeMutableRawBufferPointer) in
            for i in 0..<buffer.count { buffer[i] ^= mask[i % 4] }
        }
        frame.append(bytes)
        return frame
    }

    // Only called on the serial read queue. A pipe can split anywhere, including
    // inside a UTF-8 scalar, a frame header or the initial HTTP upgrade.
    func consume(_ chunk: Data, emit: (Event)->Void) throws {
        received.append(chunk)
        let invalid = ServiceError.failed("Unexpected response from the Codex control channel.")
        if !upgraded {
            guard let split = received.range(of:Data([13,10,13,10])) else {
                if received.count>16384 { throw invalid }
                return
            }
            try validate(received[..<split.lowerBound])
            received.removeSubrange(..<split.upperBound)
            upgraded = true
            emit(.connected)
        }
        while received.count>=2 {
            let i=received.startIndex, flags=received[i], size=received[i+1]
            let final=flags & 0x80 != 0, opcode=flags & 15
            guard flags & 0x70 == 0, size < 128 else { throw invalid }
            let extra = size == 126 ? 2 : size == 127 ? 8 : 0
            let start = i+2+extra
            guard received.endIndex >= start else { return }
            let length = extra == 0 ? UInt64(size) : received[(i+2)..<start].reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
            guard length <= UInt64(maximum), opcode < 8 || (final && length<=125) else { throw invalid }
            let end = start + Int(length)
            guard received.endIndex >= end else { return }
            let content=received[start..<end]
            received.removeSubrange(..<end)
            switch opcode {
            case 8: emit(.closed);return
            case 9: emit(.pong(Self.encode(content, opcode:10)));continue
            case 10: continue
            case 1:
                guard partial == nil else { throw invalid }
                partial=content
            case 0:
                guard let count=partial?.count, count+content.count<=maximum else { throw invalid }
                partial?.append(content)
            default: throw invalid
            }
            if final {
                guard let data=partial, let value=String(data:data, encoding:.utf8) else { throw invalid }
                partial=nil
                emit(.message(value))
            }
        }
    }
}
