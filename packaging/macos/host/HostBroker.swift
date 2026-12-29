import Foundation
import Virtualization
import Darwin

// A private host capability, not a shell or a general-purpose network proxy.
final class HostBroker: NSObject, VZVirtioSocketListenerDelegate {
    let models: ModelFiles
    let workers = Workers()
    let folders: SharedFolders
    let search: HostSearch
    let bin: URL
    private let listener = VZVirtioSocketListener()
    private let login = LoginReturn()
    private var issued = false
    private let key = (UUID().uuidString + UUID().uuidString).replacingOccurrences(of:"-",with:"")
    private var count = 0

    init(resources:URL,profile:Profile) throws {
        models = try ModelFiles(profile.directory)
        folders = SharedFolders(profile.directory)
        search = HostSearch(resources,profile.directory)
        bin = resources.deletingLastPathComponent().appendingPathComponent("Helpers/Inference")
        super.init()
    }
    func attach(_ device:VZVirtioSocketDevice) {
        login.device = device
        listener.delegate = self
        device.setSocketListener(listener,forPort:7152)
    }
    func authenticate(_ handle:FileHandle) throws {
        guard !issued else {throw POSIXError(.EACCES)}
        issued = true
        try handle.write(contentsOf:Data((key+"\n").utf8))
    }
    func listener(_ listener:VZVirtioSocketListener, shouldAcceptNewConnection link:VZVirtioSocketConnection,
                  from device:VZVirtioSocketDevice) -> Bool {
        guard issued, count < 16 else {return false}
        count += 1
        let fd = link.fileDescriptor
        DispatchQueue.global(qos:.userInitiated).async {
            defer { DispatchQueue.main.async { link.close(); self.count -= 1 } }
            do {
                let args = try self.request(fd)
                if args == ["search"] || args == ["search-login"] {
                    try self.search.serve(args[0],fd)
                    return
                }
                if args.first == "handoff" {
                    var byte = (try? HostHandoff.receive(args,fd,profile:self.models.directory.deletingLastPathComponent())) ?? 4
                    _ = write(fd,&byte,1)
                    return
                }
                if args.first == "save" {
                    let status = HostExport.receive(args,fd,profile:self.models.directory.deletingLastPathComponent())
                    var byte = status
                    _ = write(fd,&byte,1)
                    return
                }
                if args.count == 2 && args.first == "login" {self.login.serve(args[1],fd);return}
                if args.first == "worker" {try self.launchWorker(args,fd);return}
                if args.first == "stream" {try self.workers.relay(args,fd);return}
                let result = try self.handle(args,fd)
                try self.send(fd,result)
            } catch { try? self.send(fd,["status":1]) }
        }
        return true
    }
    private func request(_ fd:Int32) throws -> [String] {
        var packet = Data()
        let deadline = DispatchTime.now().uptimeNanoseconds + 5_000_000_000
        var buffer = [UInt8](repeating:0,count:4096)
        while packet.count <= 16384 && DispatchTime.now().uptimeNanoseconds < deadline {
            var watch = pollfd(fd:fd,events:Int16(POLLIN),revents:0)
            guard poll(&watch,1,5000) > 0 else { break }
            let size = read(fd,&buffer,buffer.count)
            if size <= 0 {break}
            packet.append(contentsOf:buffer.prefix(size))
            if packet.last == 10 {
                guard packet.count <= 16384,
                      let fields = try JSONSerialization.jsonObject(with:packet) as? [String],
                      fields.count >= 2, fields.first == key else {break}
                return Array(fields.dropFirst())
            }
        }
        throw POSIXError(.EINVAL)
    }
    private func send(_ fd:Int32,_ object:[String:Any]) throws {
        var bytes = try JSONSerialization.data(withJSONObject:object)
        bytes.append(10)
        try bytes.withUnsafeBytes { data in
            var written = 0
            while written < data.count {
                var watch = pollfd(fd:fd,events:Int16(POLLOUT),revents:0)
                guard poll(&watch,1,5000) > 0 else {throw POSIXError(.ETIMEDOUT)}
                let n = write(fd,data.baseAddress!.advanced(by:written),data.count-written)
                guard n > 0 else { throw POSIXError(.EIO) }
                written += n
            }
        }
    }
    private func handle(_ args:[String],_ fd:Int32) throws -> [String:Any] {
        if args.count == 2, UUID(uuidString:args[1])?.uuidString == args[1] {
            if args[0] == "permit-downloads" {
                return try DispatchQueue.main.sync {try self.folders.permitDownloads(args[1],fd)}
            }
            if args[0] == "end-downloads" {
                DispatchQueue.main.sync {self.folders.endDownloads(args[1])}
                return ["status":0]
            }
        }
        if args == ["import-directory"] || args == ["directory"] {
            let key = try DispatchQueue.main.sync {try self.folders.pick(readOnly:args[0] == "import-directory",fd:fd)}
            return ["status":0,"key":key]
        }
        if args.first == "retain-directories" {
            let labels = try DispatchQueue.main.sync {try self.folders.retain(Set(args.dropFirst()))}
            return ["status":0,"labels":labels]
        }
        if args.count == 2 && args[0] == "refresh-models" {
            try models.refresh(args[1])
            return ["status":0]
        }
        if args == ["model-file"] || args == ["model-folder"] ||
           (args.count == 2 && args[0] == "model-folder" && UUID(uuidString:args[1])?.uuidString == args[1]) {
            let current = args.count == 2 ? args[1] : nil
            return ["status":0,"path":try models.pick(folder:args[0] == "model-folder",fd:fd,current:current)]
        }
        if args == ["destinations"] {return ["status":0,"targets":HostHandoff.destinations()]}
        if args.count == 2 && args[0] == "open-url" {
            return ["status":HostHandoff.openURL(args[1]) ? 0 : 1]
        }
        if args.count == 1, let result = try HostImport.handle(args[0],models.directory.deletingLastPathComponent()) {
            return result
        }
        if args == ["memory"] {
            let memory = try hostMemory()
            return ["status":0,"totalBytes":memory.total,"freeBytes":memory.free]
        }
        return try helper(args,fd)
    }

    func hostMemory() throws -> (total:UInt64,free:UInt64) {
        // XNU vm_pressure_response: available pages as a percentage of
        // physical pages. Not swap, not an additional Metal memory pool.
        let total = ProcessInfo.processInfo.physicalMemory
        #if QA
        defer { print("Memory status checked");fflush(stdout) }
        #endif
        var available:UInt32 = 0
        var length = MemoryLayout<UInt32>.size
        if sysctlbyname("kern.memorystatus_level",&available,&length,nil,0) == 0,
           length == MemoryLayout<UInt32>.size, available <= 100 {
            #if QA
            print("Host available percent",available);fflush(stdout)
            #endif
            return (total,total*UInt64(available)/100)
        }
        var info = vm_statistics64()
        var size = mach_msg_type_number_t(MemoryLayout<vm_statistics64>.size/MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to:&info) { ptr in
            ptr.withMemoryRebound(to:integer_t.self,capacity:Int(size)) {
                host_statistics64(mach_host_self(),HOST_VM_INFO64,$0,&size)
            }
        }
        guard result == KERN_SUCCESS else {throw POSIXError(.EIO)}
        let free = (UInt64(info.free_count)+UInt64(info.inactive_count))*UInt64(vm_page_size)
        return (total,min(free,total))
    }
}
