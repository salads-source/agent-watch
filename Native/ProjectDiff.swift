import Foundation

// /diff is a read-only, fixed set of Git operations. Keep new files as names
// only and avoid loading an arbitrarily large patch into the web view.
enum ProjectDiff {
    static func read(cwd: String) throws -> String {
        guard cwd.hasPrefix("/"), !cwd.contains("\0") else {
            throw ServiceError.failed("Choose a local project folder first.")
        }
        let folder = URL(fileURLWithPath:cwd,isDirectory:true)
        func git(_ args: [String]) throws -> String {
            let child = Process(), output = Pipe()
            child.executableURL = URL(fileURLWithPath:"/usr/bin/git")
            child.currentDirectoryURL = folder
            child.environment = ["PATH":"/usr/bin:/bin","GIT_TERMINAL_PROMPT":"0",
                                 "GIT_CONFIG_NOSYSTEM":"1","GIT_CONFIG_GLOBAL":"/dev/null"]
            child.arguments = ["--no-pager","--no-optional-locks","-c","core.fsmonitor=false",
                               "-c","core.hooksPath=/dev/null","-c","color.ui=false"] + args
            child.standardInput = FileHandle.nullDevice
            child.standardOutput = output
            child.standardError = FileHandle.nullDevice
            try child.run()
            DispatchQueue.global().asyncAfter(deadline:.now()+8) {
                if child.isRunning { child.terminate() }
            }
            let handle = output.fileHandleForReading
            let limit = 180 * 1024
            var data = Data()
            while data.count <= limit {
                guard let chunk = try handle.read(upToCount:16384), !chunk.isEmpty else { break }
                data.append(chunk)
            }
            try? handle.close()
            child.waitUntilExit()
            let message = String(decoding:data.prefix(limit),as:UTF8.self)
            if data.count > limit { return message + "\n… Output truncated. Open the shell for the full diff." }
            guard child.terminationStatus == 0 else {
                throw ServiceError.failed("Git could not read this project. Check that it is inside a working tree.")
            }
            return message.trimmingCharacters(in:.newlines)
        }
        let diff = ["--no-ext-diff", "--no-textconv", "--ignore-submodules", "--", "."]
        let parts = [
            ("Untracked files", try git(["ls-files","--others","--exclude-standard","--","."])),
            ("Staged", try git(["diff","--cached"] + diff)),
            ("Unstaged", try git(["diff"] + diff))
        ].filter { !$0.1.isEmpty }
        return parts.isEmpty ? "No changes in this project." : parts.map { $0.0 + "\n" + $0.1 }.joined(separator:"\n\n")
    }
}
