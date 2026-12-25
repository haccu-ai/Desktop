import AppKit
import Darwin

// Only an authenticated, leased guest artifact may enter this private outbox.
// No recipient, launch arguments or caller-supplied path goes to LaunchServices.
enum HostHandoff {
    static func destinations() -> [String] {
        DispatchQueue.main.sync {
            guard NSWorkspace.shared.urlForApplication(toOpen:URL(string:"mailto:")!) != nil,
                  NSSharingService(named:.composeEmail) != nil else {return []}
            return ["email"]
        }
    }

    static func openURL(_ value:String) -> Bool {
        guard let url = URL(string:value), ["http","https"].contains(url.scheme),
              url.host?.isEmpty == false, url.user == nil, url.password == nil else {return false}
        return DispatchQueue.main.sync {NSWorkspace.shared.open(url)}
    }

    private static func dispatch(_ command:String,_ file:URL,_ subject:String) -> Bool {
        switch command {
        case "mail":
            guard let service = NSSharingService(named:.composeEmail),
                  service.canPerform(withItems:[file]) else {return false}
            service.subject = subject
            service.perform(withItems:[file])
            return true
        case "clipboard":
            let board = NSPasteboard.general
            board.clearContents()
            return board.writeObjects([file as NSURL])
        case "open":
            guard ["pdf","txt","md","csv","docx","xlsx","pptx","odt","ods","odp","png","jpg",
                   "jpeg","webp","bmp","tif","tiff","mp3","wav","webm","m4a","ogg"]
                .contains(file.pathExtension.lowercased()) else {return false}
            return NSWorkspace.shared.open(file)
        default: return false
        }
    }

    // Match the desktop share cache: asynchronous consumers need the file
    // after handoff. Expire only our single-file shape, never a subtree.
    static func expire(in profile:URL, now:time_t = time(nil)) {
        let root = profile.appendingPathComponent("outbox")
        let fm = FileManager.default
        var st = stat()
        guard lstat(root.path,&st) == 0, st.st_uid == getuid(), st.st_mode & S_IFMT == S_IFDIR,
              st.st_mode & 0o077 == 0, let entries = try? fm.contentsOfDirectory(atPath:root.path) else {return}
        for name in entries where name.hasPrefix("doc-") && UUID(uuidString:String(name.dropFirst(4))) != nil {
            let url = root.appendingPathComponent(name)
            let fd = open(url.path,O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC|O_RDONLY)
            guard fd >= 0 else {continue}
            defer {close(fd)}
            guard fstat(fd,&st) == 0, st.st_uid == getuid(), st.st_mtimespec.tv_sec < now-86400,
                  let files = try? fm.contentsOfDirectory(atPath:url.path), files.count <= 1 else {continue}
            if let file = files.first {
                guard HostExport.valid(file), fstatat(fd,file,&st,AT_SYMLINK_NOFOLLOW) == 0,
                      st.st_uid == getuid(), st.st_mode & S_IFMT == S_IFREG, st.st_nlink == 1,
                      st.st_mtimespec.tv_sec < now-86400 else {continue}
                unlinkat(fd,file,0)
            }
            rmdir(url.path)
        }
    }

    static func receive(_ args:[String],_ fd:Int32,profile:URL) throws -> UInt8 {
        guard args.count == 4, ["open","mail","clipboard"].contains(args[1]),
              HostExport.valid(args[2]), args[3].utf8.count <= 4000,
              !args[3].contains(where: { $0.isNewline || $0 == "\0" }) else {return 4}
        let fm = FileManager.default
        let root = profile.appendingPathComponent("outbox")
        try fm.createDirectory(at:root,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        var info = stat()
        guard lstat(root.path,&info) == 0, info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFDIR,
              info.st_mode & 0o077 == 0 else {return 4}
        expire(in:profile)
        let folder = root.appendingPathComponent("doc-"+UUID().uuidString)
        guard mkdir(folder.path,0o700) == 0 else {return 4}
        let file = folder.appendingPathComponent(args[2])
        var delivered = false
        defer {
            if !delivered {unlink(file.path);rmdir(folder.path)}
        }
        guard try HostExport.transfer(file,fd,profile:profile,outbox:folder) == 2 else {return 4}
        delivered = DispatchQueue.main.sync {dispatch(args[1],file,args[3])}
        return delivered ? 2 : 4
    }
}
