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
#include "linux.inc"
#else
#include "windows.inc"
#endif
