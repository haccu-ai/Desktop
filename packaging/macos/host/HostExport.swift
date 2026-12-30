import AppKit
import CryptoKit
import Darwin

// The picker grants one write to one host destination. Neither the absolute
// path nor directory access crosses the VM boundary.
enum HostExport {
    static func receive(_ args:[String],_ socket:Int32,profile:URL) -> UInt8 {
        let retry = args.count == 3 && args[2] == "protected"
        guard args.count == 2 || retry, valid(args[1]) else {return 4}
        let target:URL? = DispatchQueue.main.sync {
            let panel = NSSavePanel()
            panel.nameFieldStringValue = args[1]
            // Never display arbitrary guest-supplied instructions on a native panel.
            if retry { panel.message = "This folder is reserved for HACCU. Please choose another folder." }
            return panel.approvedURL(socket)
        }
        guard let target else {return 0}
        do { return try transfer(target,socket,profile:profile) }
        catch { return 4 }
    }

    static func valid(_ name:String) -> Bool {
        !name.isEmpty && name.utf8.count <= 255 && !name.hasPrefix(".") &&
            !name.contains(where: { $0.isNewline || $0 == "\0" || $0 == "/" || $0 == ":" })
    }

    private static func readExact(_ fd:Int32,_ size:Int) throws -> Data {
        var data = Data(count:size)
        try data.withUnsafeMutableBytes { raw in
            var offset = 0
            while offset < size {
                var watch = pollfd(fd:fd,events:Int16(POLLIN),revents:0)
                guard poll(&watch,1,60000) > 0 else {throw POSIXError(.ETIMEDOUT)}
                let count = read(fd,raw.baseAddress!.advanced(by:offset),size-offset)
                if count < 0 && errno == EINTR {continue}
                guard count > 0 else {throw POSIXError(.EIO)}
                offset += count
            }
        }
        return data
    }

    private static func existing(_ parent:Int32,_ name:String) throws -> String? {
        var st = stat()
        guard fstatat(parent,name,&st,AT_SYMLINK_NOFOLLOW) == 0 else {
            if errno == ENOENT {return nil}
            throw POSIXError(.EACCES)
        }
        guard st.st_mode & S_IFMT == S_IFREG, st.st_nlink == 1, st.st_uid == getuid()
        else {throw POSIXError(.EACCES)}
        return "\(st.st_dev):\(st.st_ino):\(st.st_ctimespec.tv_sec):\(st.st_ctimespec.tv_nsec)"
    }

    static func transfer(_ target:URL,_ socket:Int32,profile:URL,outbox:URL? = nil) throws -> UInt8 {
        let directory = target.deletingLastPathComponent().resolvingSymlinksInPath()
        let name = target.lastPathComponent
        guard target.isFileURL, valid(name) else {throw POSIXError(.EINVAL)}
        if let outbox {
            guard outbox.deletingLastPathComponent().path == profile.appendingPathComponent("outbox").path,
                  directory.path == outbox.path else {throw POSIXError(.EPERM)}
        }
        for root in outbox == nil ? [profile,Bundle.main.bundleURL] : [Bundle.main.bundleURL] {
            let path = root.resolvingSymlinksInPath().path.lowercased()
            let parent = directory.path.lowercased()
            guard parent != path && !parent.hasPrefix(path+"/") else {
                if outbox == nil {return 5} // Protected destination, before any write grant.
                throw POSIXError(.EPERM)
            }
        }
        let parent = open(directory.path,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW)
        guard parent >= 0 else {throw POSIXError(.EACCES)}
        defer {close(parent)}
        let prior = try existing(parent,name)
        let scratch = ".haccu-"+UUID().uuidString
        let file = openat(parent,scratch,O_CREAT|O_EXCL|O_WRONLY|O_CLOEXEC|O_NOFOLLOW,0o600)
        guard file >= 0 else {throw POSIXError(.EACCES)}
        var committed = false
        defer {
            var owned = stat(), found = stat()
            if !committed, fstat(file,&owned) == 0,
               fstatat(parent,scratch,&found,AT_SYMLINK_NOFOLLOW) == 0,
               owned.st_dev == found.st_dev, owned.st_ino == found.st_ino {unlinkat(parent,scratch,0)}
            close(file)
        }
        var ready:UInt8 = 1
        guard write(socket,&ready,1) == 1 else {throw POSIXError(.EIO)}
        let header = try readExact(socket,40)
        let length = header.prefix(8).reduce(UInt64(0)) {($0 << 8) | UInt64($1)}
        var left = length
        guard left <= 8 * 1024 * 1024 * 1024 else {throw POSIXError(.EFBIG)}
        var digest = SHA256()
        let output = FileHandle(fileDescriptor:file,closeOnDealloc:false)
        while left > 0 {
            let chunk = try readExact(socket,Int(min(left,65536)))
            digest.update(data:chunk)
            try output.write(contentsOf:chunk)
            left -= UInt64(chunk.count)
        }
        var openFile = stat(), named = stat(), opened = stat(), current = stat()
        guard Data(digest.finalize()) == header.suffix(32), try readExact(socket,1).first == 1,
              fsync(file) == 0, fstat(file,&openFile) == 0,
              fstatat(parent,scratch,&named,AT_SYMLINK_NOFOLLOW) == 0,
              openFile.st_dev == named.st_dev, openFile.st_ino == named.st_ino, named.st_nlink == 1,
              fstat(parent,&opened) == 0, lstat(directory.path,&current) == 0,
              opened.st_dev == current.st_dev, opened.st_ino == current.st_ino,
              try existing(parent,name) == prior else {throw POSIXError(.EIO)}
        guard renameatx_np(parent,scratch,parent,name,prior == nil ? UInt32(RENAME_EXCL) : 0) == 0
        else {throw POSIXError(.EIO)}
        committed = true
        // A committed-but-unconfirmed write must not be reported as saved.
        let final = openat(parent,name,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK)
        guard final >= 0 else {return 3}
        defer { close(final) }
        guard fstat(final,&named) == 0, named.st_dev == openFile.st_dev,
              named.st_ino == openFile.st_ino, named.st_nlink == 1,
              named.st_size == Int64(length), fsync(final) == 0, fsync(parent) == 0,
              fstatat(parent,name,&current,AT_SYMLINK_NOFOLLOW) == 0,
              current.st_dev == named.st_dev, current.st_ino == named.st_ino,
              current.st_size == named.st_size, current.st_nlink == 1 else {return 3}
        return 2
    }
}
