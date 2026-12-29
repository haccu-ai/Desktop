import Foundation
import Darwin

// Guest pathnames and options are never forwarded verbatim to the host.
// Only the pinned CLI subset used by context-native and selection-router is allowed.
extension HostBroker {
    func option(_ key:String,_ value:String) throws -> String {
        let valid:Bool
        switch key {
        case "model","mmproj": return try models.resolve(value)
        case "device": valid = value == "none" || value.range(of:"^MTL[0-9]{1,3}$",options:.regularExpression) != nil
        case "cache-type-k","cache-type-v": valid = value == "q8_0"
        case "rope-scaling": valid = value == "yarn"
        case "rope-scale": valid = value == "2" || value == "4"
        case "yarn-orig-ctx": valid = value == "32768"
        case "flash-attn": valid = value == "auto"
        case "split-mode": valid = value == "layer"
        case "spec-type": valid = ["none","ngram-simple"].contains(value)
        case "fit-print": valid = value == "on"
        case "ctx-size","fit-ctx","fit-target","n-gpu-layers","main-gpu","tensor-split",
             "parallel","batch-size","ubatch-size","spec-ngram-simple-size-n",
             "spec-ngram-simple-size-m","spec-ngram-simple-min-hits":
            valid = UInt32(value) != nil || (key == "n-gpu-layers" && value == "-1")
        default: valid = false
        }
        guard valid, !value.contains(where:{$0.isNewline}) else {throw POSIXError(.EINVAL)}
        return value
    }
    func fitArguments(_ input:[String]) throws -> [String] {
        var keys = Set<String>()
        var output = ["--offline"]
        var args = input.makeIterator()
        while let flag = args.next() {
            guard flag.hasPrefix("--"), keys.insert(flag).inserted else {throw POSIXError(.EINVAL)}
            if flag == "--offline" {continue}
            guard let value = args.next() else {throw POSIXError(.EINVAL)}
            if flag == "--fit" && value == "on" {output += [flag,value]; continue}
            output += [flag,try option(String(flag.dropFirst(2)),value)]
        }
        guard keys.isSuperset(of:["--model","--device","--ctx-size","--fit","--fit-ctx"]) else {
            throw POSIXError(.EINVAL)
        }
        return output
    }
    func helper(_ args:[String],_ fd:Int32) throws -> [String:Any] {
        let child = Process()
        let tool:String
        switch args.first {
        case "qualify","devices":
            guard args.count == 1 else {throw POSIXError(.EINVAL)}
            tool = "mira-cycle-a-facts"
            child.arguments = args
        case "projector":
            guard args.count == 4 else {throw POSIXError(.EINVAL)}
            tool = "mira-cycle-a-facts"
            child.arguments = ["projector",try models.resolve(args[1]),try option("device",args[2]),try models.resolve(args[3])]
        case "fit":
            tool = "llama-fit-params"
            child.arguments = try fitArguments(Array(args.dropFirst()))
        default: throw POSIXError(.EINVAL)
        }
        child.executableURL = bin.appendingPathComponent(tool)
        child.currentDirectoryURL = bin
        child.environment = ["PATH":"/usr/bin:/bin"]
        let output = Pipe()
        child.standardInput = FileHandle.nullDevice
        child.standardOutput = output
        child.standardError = FileHandle.nullDevice
        try workers.startProbe(child)
        defer { workers.finishProbe(child) }
        let end = DispatchTime.now().uptimeNanoseconds + 55_000_000_000
        var bytes = Data()
        let reader = output.fileHandleForReading.fileDescriptor
        var buffer = [UInt8](repeating:0,count:8192)
        while bytes.count < 262144 && DispatchTime.now().uptimeNanoseconds < end {
            var pollers = [pollfd(fd:reader,events:Int16(POLLIN),revents:0),pollfd(fd:fd,events:Int16(POLLIN),revents:0)]
            if poll(&pollers,2,250) < 0 {if errno == EINTR {continue};break}
            if pollers[1].revents != 0 {break}
            if pollers[0].revents == 0 {continue}
            let n = read(reader,&buffer,buffer.count)
            if n < 0 {break}
            if n == 0 {
                while child.isRunning && DispatchTime.now().uptimeNanoseconds < end { usleep(20000) }
                guard !child.isRunning else {throw POSIXError(.ETIMEDOUT)}
                child.waitUntilExit()
                return ["status":child.terminationStatus,"stdout":String(decoding:bytes,as:UTF8.self)]
            }
            bytes.append(contentsOf:buffer.prefix(n))
        }
        throw POSIXError(.EIO)
    }
}
