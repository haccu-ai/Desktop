import AppKit
import CryptoKit
import UniformTypeIdentifiers
import Darwin

extension NSSavePanel {
    func approvedURL(_ fd:Int32) -> URL? {
        let timer = Timer(timeInterval:0.25,repeats:true) { [weak self] _ in
            var check = pollfd(fd:fd,events:Int16(POLLIN),revents:0)
            if poll(&check,1,0) > 0 {self?.cancel(nil)}
        }
        RunLoop.main.add(timer,forMode:.modalPanel)
        defer {timer.invalidate()}
        NSApp.activate(ignoringOtherApps:true)
        return runModal() == .OK ? url : nil
    }
}

extension ModelFiles {
    private func choose(folder:Bool,fd:Int32) -> URL? {
        DispatchQueue.main.sync {
            let panel = NSOpenPanel()
            panel.canChooseFiles = !folder
            panel.canChooseDirectories = folder
            panel.resolvesAliases = false
            if !folder, let type = UTType(filenameExtension:"gguf") {panel.allowedContentTypes = [type]}
            return panel.approvedURL(fd)
        }
    }

    func pick(folder:Bool,fd:Int32,current:String?) throws -> String {
        guard let source = choose(folder:folder,fd:fd) else {return ""}
        return try folder ? nominate(source,current:current) : importSet(source)
    }

    // Materialise just the selected GGUF, its shards and companion candidates.
    // Reusing the identical set avoids repeated copies after reselection.
    func importSet(_ source:URL) throws -> String {
        let fm = FileManager.default
        let parent = source.deletingLastPathComponent()
        let needle = source.lastPathComponent.lowercased()
        func family(_ name:String) -> String {
            name.replacingOccurrences(of:"-[0-9]{5}-of-[0-9]{5}\\.gguf$",with:".gguf",options:.regularExpression)
        }
        let files = try fm.contentsOfDirectory(at:parent,includingPropertiesForKeys:nil,options:[.skipsHiddenFiles])
            .filter { url in
                let name = url.lastPathComponent.lowercased()
                return name.hasSuffix(".gguf") && (family(name) == family(needle) || name.contains("mmproj"))
            }.sorted { $0.path < $1.path }
        guard files.contains(where:{$0.lastPathComponent == source.lastPathComponent}) else {throw POSIXError(.ENOENT)}
        func identity(_ url:URL) throws -> String {
            var s = stat()
            guard !url.lastPathComponent.contains(where:{$0.isNewline}), lstat(url.path,&s) == 0,
                  s.st_mode & S_IFMT == S_IFREG else {throw POSIXError(.EINVAL)}
            return "\(url.path):\(s.st_dev):\(s.st_ino):\(s.st_size):\(s.st_mtimespec.tv_sec):\(s.st_mtimespec.tv_nsec)"
        }
        let original = try files.map(identity)
        let digest = SHA256.hash(data:try JSONEncoder().encode(original))
        let id = UUID(uuid:digest.withUnsafeBytes {$0.loadUnaligned(as:uuid_t.self)}).uuidString
        let dest = directory.appendingPathComponent(id,isDirectory:true)
        if !fm.fileExists(atPath:dest.path) {
            let staging = directory.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
            try fm.createDirectory(at:staging,withIntermediateDirectories:false)
            defer {try? fm.removeItem(at:staging)}
            for file in files {
                let target = staging.appendingPathComponent(file.lastPathComponent)
                guard copyfile(file.path,target.path,nil,copyfile_flags_t(COPYFILE_DATA|COPYFILE_CLONE|COPYFILE_EXCL|COPYFILE_NOFOLLOW)) == 0,
                      chmod(target.path,0o444) == 0 else {throw POSIXError(.EIO)}
            }
            guard try files.map(identity) == original, chmod(staging.path,0o755) == 0,
                  renamex_np(staging.path,dest.path,UInt32(RENAME_EXCL)) == 0 else {throw POSIXError(.EIO)}
        }
        for file in files { _ = try resolve(Self.mount+id+"/"+file.lastPathComponent) }
        return Self.mount + id + "/"+source.lastPathComponent
    }
}
