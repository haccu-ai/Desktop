import Foundation
import Darwin

// Never expose a user's home or an arbitrary selected parent to the guest.
// Only imported model sets are visible, read-only, below this mount.
struct ModelFiles {
    let directory: URL
    static let mount = "/mnt/haccu-models/"

    init(_ profile: URL) throws {
        directory = profile.appendingPathComponent("models",isDirectory:true)
        try FileManager.default.createDirectory(at:directory,withIntermediateDirectories:true,
                                                attributes:[.posixPermissions:0o755])
        var st = stat()
        guard lstat(directory.path,&st) == 0, st.st_uid == getuid(),
              st.st_mode & S_IFMT == S_IFDIR, st.st_mode & 0o022 == 0 else {throw POSIXError(.EACCES)}
        // Only the VM and owner can traverse this private profile.
        guard chmod(directory.path,0o755) == 0 else {throw POSIXError(.EACCES)}
    }
    func resolve(_ path: String) throws -> String {
        guard path.hasPrefix(Self.mount), path.lowercased().hasSuffix(".gguf"),
              !path.contains(where: { $0.isNewline || $0 == "\0" }) else {throw POSIXError(.EINVAL)}
        let parts = path.dropFirst(Self.mount.count).split(separator:"/",omittingEmptySubsequences:false)
        guard (2...3).contains(parts.count), parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }), UUID(uuidString:String(parts[0])) != nil else { throw POSIXError(.EINVAL) }
        var result = directory
        for (index,name) in parts.enumerated() {
            result.appendPathComponent(String(name))
            var st = stat()
            guard lstat(result.path,&st) == 0, st.st_uid == getuid(), st.st_mode & 0o022 == 0,
                  st.st_mode & S_IFMT == (index < parts.count-1 ? S_IFDIR : S_IFREG),
                  index < parts.count-1 || st.st_nlink == 1 else {throw POSIXError(.EACCES)}
        }
        return result.path
    }
}
