import Foundation
import Darwin

// The browser lives on the host, not in the guest. Share the launcher's
// fixed symptom vocabulary; no URL, profile data or raw text goes to disk.
final class BrowserDiagnostics: @unchecked Sendable {
    private let pipe = Pipe()
    private let lock = NSLock()
    private let patterns: [String:[String]]
    private var suffix = Data()
    private var seen = Set<String>()
    private let destination: URL

    init(_ child: Process, directory: URL, resources: URL) {
        destination = directory.appendingPathComponent("last-launch-failure.json")
        patterns = (try? JSONDecoder().decode([String:[String]].self,
                    from:Data(contentsOf:resources.appendingPathComponent("browser-failures.json")))) ?? [:]
        let fd = pipe.fileHandleForReading.fileDescriptor
        let flags = fcntl(fd,F_GETFL)
        guard flags >= 0, fcntl(fd,F_SETFL,flags | O_NONBLOCK) == 0 else { return }
        child.standardError = pipe
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            if self?.drain() != true { handle.readabilityHandler = nil }
        }
    }
    // Serialize handler and final drain. A descendant may hold stderr open.
    @discardableResult private func drain() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        var buffer = [UInt8](repeating:0,count:4096)
        for _ in 0..<32 {
            let n = read(pipe.fileHandleForReading.fileDescriptor,&buffer,4096)
            if n < 0 && errno == EINTR { continue }
            guard n > 0 else { return n < 0 && errno == EAGAIN }
            suffix.append(contentsOf:buffer.prefix(n))
            let text = String(decoding:suffix,as:UTF8.self)
            for (key,fragments) in patterns where fragments.contains(where:{text.contains($0)}) {
                seen.insert(key)
            }
            suffix = Data(suffix.suffix(96))
        }
        return true
    }
    func finish(_ child: Process) {
        guard child.terminationStatus != 0 else { return }
        if child.standardError as? Pipe === pipe {
            pipe.fileHandleForReading.readabilityHandler = nil
            drain()
        }
        let kind = child.terminationReason == .exit ? "exit" : "signal"
        record(kind,child.terminationStatus)
    }
    func record(_ kind: String,_ status: Int32) {
        lock.lock()
        let symptoms = seen.sorted()
        lock.unlock()
        let detail = (["browser \(kind) \(status)"] + symptoms.map{$0.lowercased().replacingOccurrences(of:"_",with:" ")}).joined(separator:"; ")
        let report: [String:Any] = ["utc":ISO8601DateFormatter().string(from:Date()),
            "stage":"browser",kind:status,"codes":symptoms,"detail":detail]
        try? JSONSerialization.data(withJSONObject:report).write(to:destination,options:.atomic)
    }
}
