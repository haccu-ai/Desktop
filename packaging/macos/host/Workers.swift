import Foundation
import Darwin

// Workers have no external listener. One random private Unix socket is owned
// by each live vendor child, and is removed on child exit.
final class Workers {
    private let lock = NSLock()
    private var children: [String:(Process,String)] = [:]
    private var stopped = false
    private var probes: [ObjectIdentifier:Process] = [:]

    func startProbe(_ child:Process) throws {
        lock.lock(); defer {lock.unlock()}
        guard !stopped, probes.count < 8 else {throw POSIXError(.EBUSY)}
        try child.run()
        probes[ObjectIdentifier(child)] = child
        pending.enter()
    }
    func finishProbe(_ child:Process) {
        if child.isRunning {kill(child.processIdentifier,SIGKILL)}
        child.waitUntilExit()
        lock.lock()
        probes.removeValue(forKey:ObjectIdentifier(child))
        lock.unlock()
        pending.leave()
    }
    private var clean = true
    private let pending = DispatchGroup()

    func run(_ child:Process, id:String, path:String, control:Int32, input:Pipe) throws {
        lock.lock()
        guard !stopped, children[id] == nil, children.count < 4 else {
            lock.unlock(); throw POSIXError(.EBUSY)
        }
        do {try child.run()} catch {lock.unlock();throw error}
        pending.enter()
        children[id] = (child,path)
        lock.unlock()
        // The vendor child treats stdin EOF as a forced exit, not a clean
        // unload. Keep its pipe alive and use the normal exit command even
        // if the VM or the guest router disappears mid-turn.
        while child.isRunning {
            var watch = pollfd(fd:control,events:Int16(POLLIN),revents:0)
            let n = poll(&watch,1,200)
            if n < 0 && errno == EINTR { continue }
            lock.lock()
            let retiring = stopped
            lock.unlock()
            if n != 0 || retiring {
                try? input.fileHandleForWriting.write(contentsOf:Data("cmd_router_to_child:exit\n".utf8))
                for i in 0..<100 where child.isRunning {
                    if i == 80 {child.terminate()}
                    usleep(100000)
                }
                if child.isRunning {kill(child.processIdentifier,SIGKILL)}
                break
            }
        }
        child.waitUntilExit()
        #if QA
        print("Worker exit", child.terminationStatus); fflush(stdout)
        #endif
        lock.lock()
        children.removeValue(forKey:id)
        clean = clean && child.terminationReason == .exit && child.terminationStatus == 0
        lock.unlock()
        pending.leave()
    }
    func stop(_ done:@escaping (Bool)->Void) {
        lock.lock()
        stopped = true
        for probe in probes.values { probe.stopOwned() }
        lock.unlock()
        pending.notify(queue:.main) {
            self.lock.lock()
            let success = self.clean
            self.lock.unlock()
            done(success)
        }
    }
    func relay(_ args:[String],_ control:Int32) throws {
        guard args.count == 2 else {throw POSIXError(.EINVAL)}
        lock.lock()
        let entry = children[args[1]]
        lock.unlock()
        guard let (child,path) = entry, child.isRunning else {throw POSIXError(.ENOENT)}
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        let name = Array(path.utf8) + [UInt8(0)]
        guard name.count <= MemoryLayout.size(ofValue:addr.sun_path) else {throw POSIXError(.ENAMETOOLONG)}
        withUnsafeMutableBytes(of:&addr.sun_path) { $0.copyBytes(from:name) }
        let fd = socket(AF_UNIX,SOCK_STREAM,0)
        guard fd >= 0 else {throw POSIXError(.EMFILE)}
        defer {close(fd)}
        let status = withUnsafePointer(to:&addr) {
            $0.withMemoryRebound(to:sockaddr.self,capacity:1) {connect(fd,$0,socklen_t(MemoryLayout<sockaddr_un>.size))}
        }
        var ack:UInt8 = 1
        guard status == 0, write(control,&ack,1) == 1 else {throw POSIXError(.EIO)}
        let group = DispatchGroup()
        DispatchQueue.global(qos:.userInitiated).async(group:group) { Transport.pump(control,fd) }
        Transport.pump(fd,control)
        group.wait()
    }
}

extension HostBroker {
    func launchWorker(_ args:[String],_ fd:Int32) throws {
        guard args.count >= 4, UUID(uuidString:args[1]) != nil else {throw POSIXError(.EINVAL)}
        let directory = URL(fileURLWithPath:"/tmp").appendingPathComponent("haccu-"+UUID().uuidString)
        guard mkdir(directory.path,0o700) == 0 else {throw POSIXError(.EACCES)}
        defer {rmdir(directory.path)}
        let path = directory.appendingPathComponent("worker.sock").path
        defer {unlink(path)}
        var flags = ["--host",path,"--offline","--no-agent","--no-ui-mcp-proxy"]
        var device = ""
        var seen = Set<String>()
        var iterator = args.dropFirst(2).makeIterator()
        while let flag = iterator.next() {
            guard flag.hasPrefix("--"), seen.insert(flag).inserted else {throw POSIXError(.EINVAL)}
            #if QA
            print("Worker option",flag.prefix(36));fflush(stdout)
            #endif
            if ["--no-agent","--no-ui-mcp-proxy","--no-webui-mcp-proxy","--offline"].contains(flag) {continue}
            if ["--jinja","--no-fit","--no-mmproj"].contains(flag) {flags.append(flag); continue}
            guard let value = iterator.next() else {throw POSIXError(.EINVAL)}
            switch flag {
            case "--host": guard value == "127.0.0.1" else {throw POSIXError(.EINVAL)}
            case "--port": guard UInt16(value) != nil else {throw POSIXError(.EINVAL)}
            case "--log-colors","--cors-origins": continue
            case "--device":
                device = try option("device",value)
                flags += [flag,device]
            case "--alias":
                guard value.range(of:"^mira-local-[a-f0-9]{24}$",options:.regularExpression) != nil else {throw POSIXError(.EINVAL)}
                flags += [flag,value]
            case "--fit":
                guard ["off","false"].contains(value) else {throw POSIXError(.EINVAL)}
                flags += [flag,"off"]
            default: flags += [flag,try option(String(flag.dropFirst(2)),value)]
            }
        }
        guard seen.isSuperset(of:["--model","--alias","--device","--ctx-size"]) else {throw POSIXError(.EINVAL)}
        let child = Process()
        child.executableURL = bin.appendingPathComponent("llama-server")
        child.currentDirectoryURL = bin
        child.arguments = flags
        child.environment = workerEnvironment(device:device,memory:hostMemory)
        guard fcntl(fd,F_SETFL,fcntl(fd,F_GETFL) & ~O_NONBLOCK) == 0 else {throw POSIXError(.EIO)}
        let channel = FileHandle(fileDescriptor:fd,closeOnDealloc:false)
        let input = Pipe()
        child.standardInput = input
        child.standardOutput = channel
        #if !QA
        child.standardError = FileHandle.nullDevice
        #endif
        try workers.run(child,id:args[1],path:path,control:fd,input:input)
    }
}

// Only escalate a child we launched, and only while Foundation still owns it.
extension Process {
    func stopOwned() {
        guard isRunning else { return }
        terminate()
        DispatchQueue.global().asyncAfter(deadline:.now()+4) { [self] in
            if isRunning { kill(processIdentifier,SIGKILL) }
        }
    }
}
