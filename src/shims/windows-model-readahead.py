"""One best-effort WSL file-cache reader, never a second model loader."""
import mmap
import os
import stat
import sys


def available():
    with open("/proc/meminfo", encoding="ascii") as info:
        return next(int(row.split()[1]) * 1024 for row in info if row.startswith("MemAvailable:"))


def warm(fd, expected):
    actual = os.fstat(fd)
    # The owner's fs.Stats carries JS numbers, including for NTFS file IDs.
    if not stat.S_ISREG(actual.st_mode) or (float(actual.st_dev), float(actual.st_ino), actual.st_size) != expected:
        return 0
    # File-backed, reclaimable pages only. Don't compete with the runner
    # for the last available RAM or prefetch beyond its next working set.
    chunk = 64 << 20
    span = min(actual.st_size // 2, available() // 4)
    start = span - span % mmap.PAGESIZE
    if start < chunk:
        return 0
    end = start + span
    offset = start
    while offset < end and available() >= 4 * chunk:
        size = min(chunk, end - offset)
        # No dereferencing: truncation must not cause a SIGBUS. mmap itself
        # populates the page cache; unmapping does not lock or pin pages.
        with mmap.mmap(fd, size, flags=mmap.MAP_PRIVATE | mmap.MAP_POPULATE,
                       prot=mmap.PROT_READ, offset=offset):
            pass
        offset += size
    return offset - start


if __name__ == "__main__":
    path, dev, ino, size = sys.argv[1:]
    handle = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        print(warm(handle, (float(dev), float(ino), int(size))))
    finally:
        os.close(handle)
