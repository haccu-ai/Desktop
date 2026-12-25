import Foundation
import Darwin
import Virtualization

// One fixed guest service per listener. No guest-chosen destination, no network listener on LAN.
final class Transport {
    let socketFD: Int32
    let port: UInt16
    private let reader: DispatchSourceRead
    private var active = 0
    private var started = false

    init(preferredPort: UInt16) throws {
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = preferredPort.bigEndian
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw POSIXError(.ENFILE) }
        // The browser origin must survive a quick quit/relaunch while
        // old TCP connections are in TIME_WAIT. Never enable SO_REUSEPORT.
        var reuse: Int32 = 1
        guard setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse,
                         socklen_t(MemoryLayout.size(ofValue:reuse))) == 0 else {
            let reason = POSIXErrorCode(rawValue:errno) ?? .EIO
            close(fd); throw POSIXError(reason)
        }
        var len = socklen_t(addr.sin_len)
        let bound = withUnsafeMutablePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(fd, $0, len) == 0 && getsockname(fd, $0, &len) == 0
            }
        }
        guard bound, listen(fd, 32) == 0, fcntl(fd,F_SETFL,O_NONBLOCK) == 0 else {
            let reason = POSIXErrorCode(rawValue:errno) ?? .EADDRNOTAVAIL
            close(fd); throw POSIXError(reason)
        }
        socketFD = fd
        port = UInt16(bigEndian:addr.sin_port)
        reader = DispatchSource.makeReadSource(fileDescriptor:fd,queue:.main)
        reader.setCancelHandler { close(fd) }
    }

    private var clients = Set<Int32>()
    private var links = Set<Int32>()
    func stop() {
        reader.cancel()
        for fd in clients.union(links) {shutdown(fd,SHUT_RDWR)}
    }
    func start(_ device: VZVirtioSocketDevice, login:Bool = false) {
        reader.setEventHandler { [weak self] in
            guard let self else { return }
            let client = accept(self.socketFD,nil,nil)
            guard client >= 0 else { return }
            guard self.active < 48 else { close(client);return }
            self.active += 1
            self.clients.insert(client)
            device.connect(toPort: login ? 7153 : 7151) { result in
                guard !self.reader.isCancelled else { self.clients.remove(client);self.active -= 1;close(client);return }
                guard case let .success(link) = result else { self.clients.remove(client);self.active -= 1;close(client);return }
                let socket = link.fileDescriptor
                self.links.insert(socket)
                let group = DispatchGroup()
                for (a,b) in [(client,socket),(socket,client)] {
                    DispatchQueue.global(qos:.utility).async(group:group) { Self.pump(a,b) }
                }
                group.notify(queue:.main) {
                    self.clients.remove(client)
                    self.links.remove(socket)
                    link.close()
                    close(client)
                    self.active -= 1
                }
            }
        }
        started = true
        reader.resume()
    }
    deinit {
        reader.cancel()
        // Profile validation or VM initialization can fail before start().
        if !started { reader.resume() }
    }

    static func pump(_ from:Int32,_ to:Int32) {
        defer { shutdown(to,SHUT_WR) }
        var buf = [UInt8](repeating:0,count:32768)
        while true {
            var watch = pollfd(fd:from,events:Int16(POLLIN),revents:0)
            if poll(&watch,1,300000) <= 0 { return }
            let n = read(from,&buf,32768)
            if n < 0 && [EINTR,EAGAIN].contains(errno) {continue}
            if n <= 0 {return}
            var i = 0
            while i < n {
                watch = pollfd(fd:to,events:Int16(POLLOUT),revents:0)
                if poll(&watch,1,30000) <= 0 {return}
                let count = buf.withUnsafeBytes { write(to,$0.baseAddress!.advanced(by:i),n-i) }
                if count < 0 && [EINTR,EAGAIN].contains(errno) {continue}
                if count <= 0 {return}
                i += count
            }
        }
    }
}
