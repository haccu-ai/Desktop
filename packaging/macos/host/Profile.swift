import Foundation
import Darwin

// Private to the Mac user. No writable state belongs in the signed bundle.
final class Profile {
    let directory: URL
    private final class Exclusive {
        let fd: Int32
        init(_ directory:URL) throws {
            let opened = open(directory.path,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC)
            guard opened >= 0 else { throw POSIXError(.EACCES) }
            guard flock(opened,LOCK_EX|LOCK_NB) == 0 else {
                close(opened)
                throw POSIXError(.EBUSY)
            }
            fd = opened
        }
        deinit { close(fd) }
    }
    private let lock: Exclusive
    let disk: URL
    let fresh: Bool
    private let destination: URL
    let tunnel: Transport
    private var committed = false

    init(directory: URL) throws {
        self.directory = directory
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                                attributes:[.posixPermissions:0o700])
        var info = stat()
        guard lstat(directory.path,&info) == 0, info.st_uid == getuid(),
              info.st_mode & S_IFMT == S_IFDIR, info.st_mode & 0o077 == 0 else { throw POSIXError(.EACCES) }
        lock = try Exclusive(directory)
        // Only an uncommitted first boot can leave one of these behind.
        // Hold the profile lock and never follow an alias or remove user data.
        for name in try FileManager.default.contentsOfDirectory(atPath:directory.path) {
            guard name.hasPrefix(".initial-"), UUID(uuidString:String(name.dropFirst(9))) != nil,
                  fstatat(lock.fd,name,&info,AT_SYMLINK_NOFOLLOW) == 0,
                  info.st_mode & S_IFMT == S_IFREG, info.st_uid == getuid(), info.st_nlink == 1,
                  info.st_mode & 0o777 == 0o600, info.st_size == 32 * 1024 * 1024 * 1024
            else {continue}
            if unlinkat(lock.fd,name,0) != 0 {throw POSIXError(.EIO)}
        }
        let port = directory.appendingPathComponent("origin")
        if lstat(port.path,&info) == 0 {
            guard info.st_mode & S_IFMT == S_IFREG, info.st_uid == getuid(), info.st_size <= 5,
                  let n = UInt16(try String(contentsOf:port,encoding:.utf8)), n >= 1024 else { throw POSIXError(.EINVAL) }
            tunnel = try Transport(preferredPort:n)
        } else {
            guard errno == ENOENT else { throw POSIXError(.EACCES) }
            tunnel = try Transport(preferredPort:0)
            try String(tunnel.port).write(to:port,atomically:true,encoding:.utf8)
        }
        destination = directory.appendingPathComponent("runtime.img")
        if lstat(destination.path,&info) == 0 {
            guard info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1,
                  info.st_mode & 0o077 == 0 else { throw POSIXError(.EACCES) }
            fresh = false
            disk = destination
        } else {
            guard errno == ENOENT else { throw POSIXError(.EACCES) }
            fresh = true
            disk = directory.appendingPathComponent(".initial-"+UUID().uuidString)
            let fd = open(disk.path,O_CREAT|O_EXCL|O_NOFOLLOW|O_RDWR|O_CLOEXEC,0o600)
            guard fd >= 0 else { throw POSIXError(.EIO) }
            defer { close(fd) }
            // Sparse APFS file, not a reservation of physical disk space.
            guard ftruncate(fd, 32 * 1024 * 1024 * 1024) == 0 else {
                unlink(disk.path)
                throw POSIXError(.ENOSPC)
            }
        }
    }
    func commitDisk() throws {
        if fresh && !committed {
            guard renamex_np(disk.path,destination.path,UInt32(RENAME_EXCL)) == 0 else {throw POSIXError(.EIO)}
            committed = true
        }
    }
    func discardPending() {
        if fresh && !committed { unlink(disk.path) }
    }
    deinit {
        discardPending()
    }
}
