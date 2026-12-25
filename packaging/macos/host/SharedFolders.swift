import AppKit
import Virtualization
import Darwin

// A panel selection grants one physical folder. The guest uses opaque mount
// names and can retire, but never nominate, a host path. Import grants are
// read-only and are never restored. Shield owns all agent permissions.
final class SharedFolders {
    static let tag = "haccu-folders"
    static let importTag = "haccu-imports"
    private weak var importDevice:VZVirtioFileSystemDevice?
    private let profile:URL
    private let manifest:URL
    private weak var device:VZVirtioFileSystemDevice?
    private struct Identity: Codable, Equatable {
        let path:String
        let volume:dev_t
        let inode:ino_t
        let birth:time_t
    }
    private var persistent = [String:Identity]()
    private var imports = [String:Identity]()
    private var downloads = Set<String>()
    private var presenting = false
    private var pending = false
    private var reconciled = false

    init(_ directory:URL) {
        profile = directory.resolvingSymlinksInPath()
        manifest = profile.appendingPathComponent("folders.json")
        var st = stat()
        guard lstat(manifest.path,&st) == 0, st.st_uid == getuid(),
              st.st_mode & S_IFMT == S_IFREG, st.st_mode & 0o077 == 0, st.st_nlink == 1,
              st.st_size <= 1048576, let data = try? Data(contentsOf:manifest),
              let rows = try? JSONDecoder().decode([String:Identity].self,from:data)
        else {return}
        persistent = rows.filter { UUID(uuidString:$0.key) != nil }
    }

    private func identify(_ url:URL) -> Identity? {
        let resolved = url.resolvingSymlinksInPath()
        let path = resolved.path
        let home = FileManager.default.homeDirectoryForCurrentUser.resolvingSymlinksInPath()
        // No root, whole home, credentials, app state or program directory.
        let inside = path.hasPrefix(home.path+"/") || path.hasPrefix("/Volumes/")
        let roots = [profile,Bundle.main.bundleURL,home.appendingPathComponent("Library")]
        guard inside, !resolved.pathComponents.contains(where: {$0.hasPrefix(".")}),
              !roots.contains(where: {base in
                  let a = base.resolvingSymlinksInPath().path.lowercased(), b = path.lowercased()
                  return a == b || a.hasPrefix(b+"/") || b.hasPrefix(a+"/")
              }) else {return nil}
        var st = stat(), parent = stat()
        guard lstat(path,&st) == 0, st.st_mode & S_IFMT == S_IFDIR,
              lstat(resolved.deletingLastPathComponent().path,&parent) == 0,
              st.st_dev == parent.st_dev else {return nil}
        return Identity(path:path,volume:st.st_dev,inode:st.st_ino,birth:st.st_birthtimespec.tv_sec)
    }

    func share(readOnly:Bool = false) -> VZMultipleDirectoryShare {
        var folders = [String:VZSharedDirectory]()
        for (id,identity) in (readOnly ? imports : persistent) {
            let url = URL(fileURLWithPath:identity.path)
            if identify(url) == identity {
                folders[id] = VZSharedDirectory(url:url,readOnly:readOnly)
            }
        }
        return VZMultipleDirectoryShare(directories:folders)
    }
    func attach(_ devices:[VZDirectorySharingDevice]) {
        let shares = devices.compactMap {$0 as? VZVirtioFileSystemDevice}
        device = shares.first {$0.tag == Self.tag}
        importDevice = shares.first {$0.tag == Self.importTag}
    }
    private func save(_ rows:[String:Identity]) throws {
        let data = try JSONEncoder().encode(rows)
        guard data.count <= 1048576 else {throw POSIXError(.ENOSPC)}
        // Foundation's atomic replacement can inherit a previous file's
        // mode. Publish only a newly created, private regular file.
        let tmp = profile.appendingPathComponent(".folders-"+UUID().uuidString)
        let fd = open(tmp.path,O_CREAT|O_EXCL|O_WRONLY|O_NOFOLLOW|O_CLOEXEC,0o600)
        guard fd >= 0 else {throw POSIXError(.EACCES)}
        defer {unlink(tmp.path)}
        let handle = FileHandle(fileDescriptor:fd,closeOnDealloc:true)
        try handle.write(contentsOf:data)
        try handle.synchronize()
        try handle.close()
        guard rename(tmp.path,manifest.path) == 0 else {throw POSIXError(.EIO)}
        persistent = rows
    }
    func retain(_ ids:Set<String>) throws -> [String:String] {
        let next = persistent.filter {ids.contains($0.key)}
        if pending || !reconciled || next.count != persistent.count {
            // Revoke before disk I/O. On failure no persisted entry can
            // remount at next boot without the guest registry agreeing.
            let changed = pending || next.count != persistent.count
            let publish = !reconciled || next.count != persistent.count
            persistent = next
            reconciled = true
            // grant() already published additions. Replacing a live VirtioFS
            // share again while committing its manifest invalidates lookups.
            if publish {device?.share = share()}
            if changed {
                pending = true
                try save(next)
                pending = false
            }
        }
        return persistent.mapValues { $0.path }
    }
    func permitDownloads(_ key:String,_ fd:Int32) throws -> [String:Any] {
        guard !presenting, let importDevice, imports[key] == nil else {throw POSIXError(.EBUSY)}
        presenting = true
        defer {presenting = false}
        let url = try FileManager.default.url(for:.downloadsDirectory,in:.userDomainMask,
                                              appropriateFor:nil,create:false)
        let panel = NSOpenPanel()
        panel.directoryURL = url
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.resolvesAliases = false
        guard let choice = panel.approvedURL(fd), let identity = identify(choice),
              identity == identify(url) else {return ["status":0,"key":""]}
        imports[key] = identity
        downloads.insert(key)
        importDevice.share = share(readOnly:true)
        return ["status":0,"key":key,"display":url.path]
    }
    func endDownloads(_ key:String) {
        if downloads.remove(key) != nil {
            imports.removeValue(forKey:key)
            importDevice?.share = share(readOnly:true)
        }
    }
    func pick(readOnly:Bool,fd:Int32) throws -> String {
        guard !presenting, let device else {throw POSIXError(.EBUSY)}
        presenting = true
        defer {presenting = false}
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.resolvesAliases = false
        guard let url = panel.approvedURL(fd) else {return ""}
        return try grant(url,readOnly:readOnly,device:device)
    }
    func grant(_ url:URL,readOnly:Bool,device:VZVirtioFileSystemDevice) throws -> String {
        guard let selected = identify(url) else {throw POSIXError(.EACCES)}
        let grants = readOnly ? imports : persistent
        if let entry = grants.first(where:{$0.value == selected && !downloads.contains($0.key)}) {return entry.key}
        let id = UUID().uuidString
        if readOnly {
            guard let importDevice else {throw POSIXError(.ENODEV)}
            imports[id] = selected
            importDevice.share = share(readOnly:true)
            return id
        }
        else {
            // Don't provide alternative paths into an excluded subtree.
            let path = selected.path.lowercased()
            for grant in persistent.values {
                let old = grant.path.lowercased()
                guard old != path && !old.hasPrefix(path+"/") && !path.hasPrefix(old+"/")
                else {throw POSIXError(.EACCES)}
            }
            persistent[id] = selected
            pending = true
        }
        device.share = share()
        return id
    }
}
