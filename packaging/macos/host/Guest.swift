import Foundation
import Virtualization

final class Guest: NSObject, VZVirtualMachineDelegate {
    private var machine: VZVirtualMachine!
    private let input = Pipe()
    private let output = Pipe()
    private let broker: HostBroker
    private var buffer = Data()
    private var stopping = false
    private var ended = false
    private var ready = false
    private var clean = false
    let profile: Profile
    let onReady: (URL) -> Void
    let onExit: (Bool) -> Void

    init(resources: URL, profile: Profile, onReady: @escaping (URL)->Void,
         onExit: @escaping (Bool)->Void) throws {
        broker = try HostBroker(resources:resources,profile:profile)
        self.profile = profile
        self.onReady = onReady
        self.onExit = onExit
        super.init()
        let cfg = VZVirtualMachineConfiguration()
        cfg.cpuCount = 2
        cfg.memorySize = 2048 * 1024 * 1024
        let loader = VZLinuxBootLoader(kernelURL:resources.appendingPathComponent("Image"))
        loader.initialRamdiskURL = resources.appendingPathComponent("session.initrd")
        loader.commandLine = "console=hvc0 panic=-1 quiet HACCU_TIME=\(Int(Date().timeIntervalSince1970)) HACCU_PORT=\(profile.tunnel.port) HACCU_INIT=\(profile.fresh ? 1 : 0)"
        cfg.bootLoader = loader
        let console = VZVirtioConsoleDeviceSerialPortConfiguration()
        console.attachment = VZFileHandleSerialPortAttachment(fileHandleForReading:input.fileHandleForReading,
                                                              fileHandleForWriting:output.fileHandleForWriting)
        cfg.serialPorts = [console]
        cfg.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
        let app = try VZDiskImageStorageDeviceAttachment(url:resources.appendingPathComponent("runtime.sq"),readOnly:true)
        let data = try VZDiskImageStorageDeviceAttachment(url:profile.disk,readOnly:false)
        cfg.storageDevices = [app,data].map { VZVirtioBlockDeviceConfiguration(attachment:$0) }
        let share = VZVirtioFileSystemDeviceConfiguration(tag:"haccu-models")
        share.share = VZSingleDirectoryShare(directory:VZSharedDirectory(url:broker.models.directory,readOnly:true))
        let folders = VZVirtioFileSystemDeviceConfiguration(tag:SharedFolders.tag)
        folders.share = VZMultipleDirectoryShare(directories:[:])
        let imports = VZVirtioFileSystemDeviceConfiguration(tag:SharedFolders.importTag)
        imports.share = broker.folders.share(readOnly:true)
        cfg.directorySharingDevices = [share,folders,imports]
        cfg.socketDevices = [VZVirtioSocketDeviceConfiguration()]
        let net = VZVirtioNetworkDeviceConfiguration()
        net.attachment = VZNATNetworkDeviceAttachment()
        cfg.networkDevices = [net]
        try cfg.validate()
        machine = VZVirtualMachine(configuration:cfg)
        broker.folders.attach(machine.directorySharingDevices)
        machine.delegate = self
    }
    func start() {
        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let bytes = handle.availableData
            if bytes.isEmpty {handle.readabilityHandler = nil;return}
            DispatchQueue.main.async { self?.process(bytes) }
        }
        machine.start { result in
            #if QA
            print(result)
            #endif
            guard case .success = result, let device = self.machine.socketDevices.first as? VZVirtioSocketDevice else {
                self.finish(false);return
            }
            self.broker.attach(device)
            self.profile.tunnel.start(device)
        }
        DispatchQueue.main.asyncAfter(deadline:.now()+90) { if !self.ready {self.stop()} }
    }
    private func process(_ bytes: Data) {
        #if QA
        print(String(decoding:bytes,as:UTF8.self));fflush(stdout)
        #endif
        buffer.append(bytes)
        while let end = buffer.firstIndex(of:10) {
            let line = String(decoding:buffer[..<end],as:UTF8.self).trimmingCharacters(in:.whitespacesAndNewlines)
            buffer.removeSubrange(...end)
            if line == "HACCU_BRIDGE_READY" && !stopping {
                do { try broker.authenticate(input.fileHandleForWriting) } catch {stop()}
            }
            if line == "HACCU_DISK_READY" {
                do { try profile.commitDisk() } catch { stop() }
            }
            if line == "HACCU_RUNTIME_EXIT=0" {clean = true}
            guard !ready, !stopping, line.hasPrefix("{"),
                  let obj = try? JSONSerialization.jsonObject(with:Data(line.utf8)) as? [String:Any],
                  obj["event"] as? String == "MIRA_READY",
                  let url = URL(string:"http://127.0.0.1:\(profile.tunnel.port)"),
                  obj["uiUrl"] as? String == url.absoluteString else {continue}
            ready = true
            onReady(url)
        }
        if buffer.count > 65536 {stop()}
    }
    func stop() {
        if stopping {return}
        stopping = true
        try? input.fileHandleForWriting.write(contentsOf:Data("STOP\n".utf8))
        DispatchQueue.main.asyncAfter(deadline:.now()+30) {
            guard !self.ended else { return }
            if self.machine.canStop {self.machine.stop { _ in self.finish(false) }}
            else {self.finish(false)}
        }
    }
    private func finish(_ success:Bool) {
        guard !ended else {return}
        ended = true
        var settled = false
        func complete(_ clean:Bool) {
            guard !settled else {return}
            settled = true
            onExit(success && clean)
        }
        broker.workers.stop { clean in self.broker.search.stop { complete(clean) } }
        DispatchQueue.main.asyncAfter(deadline:.now()+18) {complete(false)}
    }
    func guestDidStop(_ virtualMachine:VZVirtualMachine) {finish(clean && ready)}
    func virtualMachine(_ virtualMachine:VZVirtualMachine,didStopWithError error:Error) {finish(false)}
}
