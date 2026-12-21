import Foundation
import Darwin

@main
enum ControlSmoke {
    static func main() throws {
        Environment.prepare()
        var connected=false
        var messages=[Int:String]()
        var finished=false
        var failed=false
        let channel=CodexProcess(message: { line in
            let entry=try! JSONSerialization.jsonObject(with:Data(line.utf8)) as! [String:Any]
            if let id=entry["id"] as? Int, let data=entry["result"] as? [String:String] { messages[id]=data["text"] }
            if entry["method"] as? String == "done" { finished=true }
        },ended: { _ in failed=true })
        try channel.start(shared:true) { connected=true }
        NativeWait.until { connected || failed }
        precondition(connected && !failed)
        let sizes = [1,370,85000]
        for (i,size) in sizes.enumerated() {
            channel.send(["id":i,"method":"echo","params":["text":String(repeating:"x",count:size)]])
            if i==0 { NativeWait.until { messages[0] != nil || failed } }
        }
        NativeWait.until { finished || failed }
        precondition(finished && !failed)
        for (i,size) in sizes.enumerated() {
            precondition(messages[i] == "🐈"+String(repeating:"y",count:size))
        }
        channel.stop()
        print("ok • shared transport, split UTF-8, ping/pong, long and adjacent frames")

        // The daemon starts later. A failed probe must leave stdio usable.
        setenv("WATCH_TEST_TRANSPORT","unavailable",1)
        var events = [[String:Any]]()
        let connection = CodexConnection { events.append($0) }
        func expect(_ type: String) -> [String:Any] {
            NativeWait.until { !events.isEmpty }
            let packet=events.removeFirst()
            precondition(packet["type"] as? String == type)
            return packet
        }
        connection.connect()
        precondition(expect("connected")["shared"] as? Bool == false)
        let first = connection.generation
        connection.tryShared()
        _ = expect("sharedUnavailable")
        precondition(connection.generation == first)
        connection.send(["id":1])
        precondition(expect("rpc")["line"] as? String == #"{"id":1}"#)
        setenv("WATCH_TEST_TRANSPORT","available",1)
        connection.tryShared()
        precondition(expect("connected")["shared"] as? Bool == true)
        precondition(connection.generation != first)
        connection.send(["id":2])
        precondition(expect("rpc")["line"] as? String == #"{"id":2}"#)
        connection.stop()
        print("ok • late shared connection, standalone preserved on failed probe")
    }
}

enum NativeWait {
    static func until(_ condition:()->Bool) {
        let limit=Date().addingTimeInterval(8)
        while !condition() && Date()<limit { RunLoop.current.run(until:Date().addingTimeInterval(0.01)) }
        precondition(condition())
    }
}
