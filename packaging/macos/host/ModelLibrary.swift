import Foundation
import Darwin

// The host alone knows the selected source. The guest can ask to refresh its
// opaque ID, never name a host path. Publish changed GGUFs by rename so that
// already mapped weights stay on the old inode.
private struct LibraryGrant: Codable {
    let id: String, path: String, identity: String
    var entries: [String:String]
}
private let libraryLock = NSLock()

extension ModelFiles {
    private var grantFile: URL {
        directory.deletingLastPathComponent().appendingPathComponent("model-library.json")
    }
    // Native selection precedes the guest's lease and router transaction.
    // Do not displace the accepted grant until the persisted ID is observed.
    private var proposal: URL { grantFile.appendingPathExtension("pending") }
    private func identity(_ s: stat) -> String {
        "\(s.st_dev):\(s.st_ino):\(s.st_birthtimespec.tv_sec):\(s.st_birthtimespec.tv_nsec)"
    }
    private func stamp(_ s: stat) -> String {
        "\(identity(s)):\(s.st_size):\(s.st_mtimespec.tv_sec):\(s.st_mtimespec.tv_nsec):\(s.st_ctimespec.tv_sec):\(s.st_ctimespec.tv_nsec)"
    }
    private func openRoot(_ path: String) throws -> (Int32,String) {
        let fd = open(path, O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC)
        var s = stat()
        guard fd >= 0, fstat(fd,&s) == 0 else {
            if fd >= 0 { close(fd) }
            throw POSIXError(.ENOENT)
        }
        return (fd,identity(s))
    }
    func nominate(_ selected: URL,current:String? = nil) throws -> String {
        libraryLock.lock(); defer {libraryLock.unlock()}
        // A restart can leave an accepted external drive offline before its
        // first refresh. Preserve that receipt across a second, failed switch.
        if let current, (try? savedGrant(proposal))?.id == current {
            guard rename(proposal.path,grantFile.path) == 0 else {throw POSIXError(.EIO)}
        }
        let path = selected.resolvingSymlinksInPath().path
        let (fd, key) = try openRoot(path)
        defer {close(fd)}
        var grant = LibraryGrant(id:UUID().uuidString,path:path,identity:key,entries:[:])
        let old = try? savedGrant(grantFile)
        if let old, old.identity == key && old.path == path { grant = old }
        let receipt = old?.id == grant.id ? grantFile : proposal
        if receipt == proposal, let pending = try? savedGrant(proposal),
           pending.identity == key && pending.path == path {grant = pending}
        try update(fd,&grant,initial:true,receipt:receipt)
        return Self.mount + grant.id
    }
    private func savedGrant(_ receipt:URL) throws -> LibraryGrant {
        try JSONDecoder().decode(LibraryGrant.self,from:Data(contentsOf:receipt))
    }
    func refresh(_ id: String) throws {
        libraryLock.lock(); defer {libraryLock.unlock()}
        guard UUID(uuidString:id)?.uuidString == id else {return}
        let receipt = (try? savedGrant(proposal))?.id == id ? proposal : grantFile
        guard var grant = try? savedGrant(receipt), grant.id == id else {return}
        let (fd, key) = try openRoot(grant.path)
        defer {close(fd)}
        guard key == grant.identity else {throw POSIXError(.ESTALE)}
        try update(fd,&grant,initial:false,receipt:receipt)
        if receipt == proposal && rename(proposal.path,grantFile.path) != 0 {
            throw POSIXError(.EIO)
        }
    }
    private func update(_ source: Int32,_ grant: inout LibraryGrant,initial: Bool,receipt: URL) throws {
        let root = directory.appendingPathComponent(grant.id)
        let fm = FileManager.default
        func ensure(_ dir:URL) throws {
            var s = stat()
            guard (mkdir(dir.path,0o755) == 0 || errno == EEXIST), lstat(dir.path,&s) == 0,
                  s.st_mode & S_IFMT == S_IFDIR, s.st_uid == getuid(), chmod(dir.path,0o755) == 0
            else {throw POSIXError(.EACCES)}
        }
        try ensure(root)
        var next = [String:String]()
        func scan(_ parent:Int32,_ prefix:String) throws {
            let copy = dup(parent)
            guard copy >= 0, let stream = fdopendir(copy) else {
                if copy >= 0 {close(copy)}
                throw POSIXError(.EIO)
            }
            defer {closedir(stream)}
            while true {
                errno = 0
                guard let entry = readdir(stream) else {
                    if errno != 0 {throw POSIXError(.EIO)}
                    break
                }
                let name = withUnsafeBytes(of:&entry.pointee.d_name) { String(decoding:$0.prefix(Int(entry.pointee.d_namlen)),as:UTF8.self) }
                guard !name.hasPrefix("."), !name.contains(where:{$0.isNewline || $0 == "/"}) else {continue}
                var s = stat()
                guard fstatat(parent,name,&s,AT_SYMLINK_NOFOLLOW) == 0 else {throw POSIXError(.ESTALE)}
                if s.st_mode & S_IFMT == S_IFDIR {
                    let child = openat(parent,name,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC)
                    guard child >= 0 else {
                        if errno == EACCES || errno == EPERM {continue}
                        throw POSIXError(.EIO)
                    }
                    defer {close(child)}
                    try scan(child,prefix+name+"/")
                    continue
                }
                guard name.lowercased().hasSuffix(".gguf"), s.st_mode & S_IFMT == S_IFREG, s.st_nlink == 1 else {continue}
                let relative = prefix+name
                let target = root.appendingPathComponent(relative)
                var parentDir = root
                for part in prefix.split(separator:"/") {
                    parentDir.appendPathComponent(String(part))
                    try ensure(parentDir)
                }
                let mark = stamp(s)
                if grant.entries[relative] == mark && fm.fileExists(atPath:target.path) {
                    next[relative] = mark
                    continue
                }
                if !initial && Date().timeIntervalSince1970 - Double(s.st_mtimespec.tv_sec) < 3 {
                    next[relative] = grant.entries[relative]
                    continue
                }
                let fd = openat(parent,name,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK)
                guard fd >= 0 else {throw POSIXError(.ESTALE)}
                defer {close(fd)}
                try publish(fd,mark,target)
                next[relative] = mark
            }
        }
        try scan(source,"")
        // A crash between an atomic publish and the receipt write may
        // leave a mirror file absent from the receipt. Reconcile the actual
        // private directory, only after the source enumeration succeeded.
        func prune(_ folder:URL,_ prefix:String) throws {
            for old in try fm.contentsOfDirectory(at:folder,includingPropertiesForKeys:nil) {
                let name = old.lastPathComponent
                var s = stat()
                guard lstat(old.path,&s) == 0 else {throw POSIXError(.ESTALE)}
                if s.st_mode & S_IFMT == S_IFDIR {
                    try prune(old,prefix+name+"/")
                } else if s.st_mode & S_IFMT == S_IFREG && name.lowercased().hasSuffix(".gguf")
                            && next[prefix+name] == nil {
                    guard unlink(old.path) == 0 || errno == ENOENT else {throw POSIXError(.EIO)}
                }
            }
        }
        try prune(root,"")
        if initial || grant.entries != next {
            grant.entries = next
            try JSONEncoder().encode(grant).write(to:receipt, options:.atomic)
        }
    }
    private func publish(_ fd:Int32,_ mark:String,_ target:URL) throws {
        var s = stat()
        guard fstat(fd,&s) == 0, s.st_mode & S_IFMT == S_IFREG, stamp(s)==mark else {throw POSIXError(.ESTALE)}
        let temp = grantFile.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
        defer {unlink(temp.path)}
        if fclonefileat(fd,AT_FDCWD,temp.path,0) != 0 {
            let out = open(temp.path,O_CREAT|O_EXCL|O_WRONLY|O_CLOEXEC,0o600)
            guard out >= 0 else {throw POSIXError(.EIO)}
            defer {close(out)}
            guard fcopyfile(fd,out,nil,copyfile_flags_t(COPYFILE_DATA)) == 0 else {throw POSIXError(.EIO)}
        }
        guard fstat(fd,&s) == 0, stamp(s)==mark, chmod(temp.path,0o444)==0,
              rename(temp.path,target.path)==0 else {throw POSIXError(.ESTALE)}
    }
}
