#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <sstream>
#include <string>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#include <windows.h>
#else
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

static std::string hex(unsigned long long v, int n) {
  const char *h = "0123456789abcdef";
  std::string r(n, '0');
  for (int i = n - 1; i >= 0; --i) {
    r[i] = h[v & 15];
    v >>= 4;
  }
  return r;
}
#ifndef _WIN32
static int open_validated(const char *path, int flags, bool followFinal, bool identityOnly = false) {
  if (!path || path[0] != '/')
    return -1;
  char *real = realpath(path, nullptr);
  if (!real)
    return -1;
  int fd = open(real, flags | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
  // In a user namespace the system owner may not map to UID 0.
  struct stat systemBin{};
  bool systemPath = !std::strncmp(real, "/usr/bin/", 9) && !stat("/usr/bin", &systemBin);
  std::free(real);
  struct stat opened{}, named{};
  bool directory = flags & O_DIRECTORY;
  bool ok = fd >= 0 && !fstat(fd, &opened) && !(followFinal ? stat(path, &named) : lstat(path, &named)) &&
            opened.st_dev == named.st_dev && opened.st_ino == named.st_ino &&
            (directory ? S_ISDIR(opened.st_mode) && (opened.st_uid == geteuid() || (identityOnly && geteuid() == 0))
                       : S_ISREG(opened.st_mode) && (opened.st_mode & 0111) && !(opened.st_mode & (S_IWOTH | S_ISUID | S_ISGID)) &&
                             (opened.st_uid == geteuid() || opened.st_uid == 0 ||
                              (systemPath && opened.st_uid == systemBin.st_uid && !(opened.st_mode & S_IWGRP))));
  if (fd >= 0 && !ok) {
    close(fd);
    fd = -1;
  }
  return fd;
}
// Scripts reach their interpreter as /dev/fd/N, which needs a non-CLOEXEC descriptor.
static void exec_validated(char **argv) {
  int fd = open_validated(argv[0], O_RDONLY, true);
  char magic[2];
  if (fd < 0)
    return;
  if (pread(fd, magic, 2, 0) == 2 && magic[0] == '#' && magic[1] == '!')
    fcntl(fd, F_SETFD, 0);
  fexecve(fd, argv, environ);
}
#include "linux.inc"
#else
#include "windows.inc"
#endif
