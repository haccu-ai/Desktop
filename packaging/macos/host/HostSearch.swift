import Foundation
import Darwin

// Own a single helper bound to the bundled Chromium search profile.
// The socket carries search jobs, never browser commands or credentials.
final class HostSearch {
    private let lock = NSLock()
    private let pending = DispatchGroup()
    private var active: Process?
    private var retiring = false
    private let resources, directory: URL

    init(_ resources:URL,_ directory:URL) {
        self.resources = resources
        self.directory = directory
    }

    func serve(_ kind:String,_ fd:Int32) throws {
        guard ["search","search-login"].contains(kind) else {throw POSIXError(.EINVAL)}
        let contents = resources.deletingLastPathComponent()
        let browser = contents.appendingPathComponent("Frameworks/Chromium.app")
        let profile = directory.appendingPathComponent("search-profile")
        try FileManager.default.createDirectory(at:profile,withIntermediateDirectories:true,
            attributes:[.posixPermissions:0o700])
        var st = stat()
        guard lstat(profile.path,&st) == 0, st.st_uid == getuid(), st.st_mode & S_IFMT == S_IFDIR,
              st.st_mode & 0o077 == 0, let executable = Bundle(url:browser)?.executableURL
        else {throw POSIXError(.EACCES)}
        let child = Process()
        child.executableURL = contents.appendingPathComponent("Helpers/node")
        child.arguments = [resources.appendingPathComponent("search/session.mjs").path,
                           kind,executable.path,profile.path]
        child.currentDirectoryURL = directory
        // Never inherit competing Node loaders, logging options or proxy settings.
        child.environment = ["PATH":"/usr/bin:/bin","HOME":NSHomeDirectory(),
                             "TMPDIR":NSTemporaryDirectory()]
        let input = Pipe(), output = Pipe()
        child.standardInput = input
        child.standardOutput = output
        child.standardError = FileHandle.nullDevice
        // The guest may return on the final reply before the old helper
        // has reaped Chromium and released its profile. Wait off the UI queue.
        guard pending.wait(timeout:.now()+5) == .success else {throw POSIXError(.EBUSY)}
        lock.lock()
        guard !retiring && active == nil else {lock.unlock();throw POSIXError(.EBUSY)}
        do {try child.run()} catch {lock.unlock();throw error}
        active = child
        pending.enter()
        lock.unlock()
        let group = DispatchGroup()
        DispatchQueue.global(qos:.utility).async(group:group) {
            Transport.pump(fd,input.fileHandleForWriting.fileDescriptor)
            try? input.fileHandleForWriting.close()
        }
        Transport.pump(output.fileHandleForReading.fileDescriptor,fd)
        shutdown(fd,SHUT_RDWR)
        group.wait()
        child.waitUntilExit()
        lock.lock()
        active = nil
        pending.leave()
        lock.unlock()
    }

    func stop(_ done:@escaping ()->Void) {
        lock.lock()
        retiring = true
        active?.stopOwned()
        lock.unlock()
        pending.notify(queue:.main,execute:done)
    }
}
