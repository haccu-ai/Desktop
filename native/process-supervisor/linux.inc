static int directory_id(const char *path) {
  int fd = open_validated(path, O_RDONLY | O_DIRECTORY, true, true); // WSL root reads the runtime user’s directory identity.
  struct stat st {};
  if (fd < 0 || fstat(fd, &st)) {
    if (fd >= 0)
      close(fd);
    return 2;
  }
  close(fd);
  std::printf("{\"v\":1,\"event\":\"directory-id\",\"platform\":\"linux\",\"id\":\"%s%s\"}\n",
              hex(st.st_dev, 16).c_str(), hex(st.st_ino, 16).c_str());
  return 0;
}
static volatile sig_atomic_t ownerLost = 0;
static void owner_lost(int) { ownerLost = 1; }
static bool hex64(const char *v) {
  if (!v || std::strlen(v) != 64)
    return false;
  for (const char *p = v; *p; p++)
    if (!std::strchr("0123456789abcdef", *p))
      return false;
  return true;
}
static bool group_present(pid_t p) {
  if (kill(-p, 0) == 0)
    return true;
  return errno != ESRCH;
}
static bool wait_group_absent(pid_t p, int ticks, int *status = nullptr) {
  for (int i = 0; i < ticks; i++) {
    int observed = 0;
    pid_t waited = waitpid(p, &observed, WNOHANG);
    if (waited == p && status)
      *status = observed;
    if (!group_present(p))
      return true;
    usleep(100000);
  }
  int observed = 0;
  pid_t waited = waitpid(p, &observed, WNOHANG);
  if (waited == p && status)
    *status = observed;
  return !group_present(p);
}
// ---- group-ready boundary ----------------------------------------------------
// The direct child writes exactly one byte to this pipe after setsid() succeeds
// and before exec.  A byte means the payload group is established (group-p
// signal/wait semantics are addressable); EOF without a byte means the child
// exited before exec (pre-exec, so it cannot have payload descendants).  Group
// absence before this boundary never counts as retirement.
static bool ready_pipe(int fds[2]) {
  return pipe(fds) == 0 && fcntl(fds[0], F_SETFD, FD_CLOEXEC) == 0 && fcntl(fds[1], F_SETFD, FD_CLOEXEC) == 0;
}
static void child_announce_ready(int writeFd) {
  while (write(writeFd, "R", 1) != 1)
    if (errno != EINTR) _exit(127);
  close(writeFd);
}
static int group_boundary(int readyRead) {
  char c;
  ssize_t n = read(readyRead, &c, 1);
  while (n < 0 && errno == EINTR)
    n = read(readyRead, &c, 1);
  return n == 1 ? 1 : (n == 0 ? 0 : -1);
}

static bool retire_group(pid_t p, int readyRead, int *status = nullptr) {
  // Cross the group-ready boundary first: before it, the payload group is not
  // addressable, so its absence is not a retirement.  A pre-exec child (EOF)
  // cannot have payload descendants, so only confirm absence there; any
  // boundary uncertainty fails the retirement and keeps the marker debt.
  int boundary = group_boundary(readyRead);
  if (boundary <= 0)
    return boundary == 0 ? wait_group_absent(p, 500, status) : false;
  int observed = 0;
  pid_t waited = waitpid(p, &observed, WNOHANG);
  if (waited == p && status)
    *status = observed;
  if (!group_present(p))
    return true;
  kill(-p, SIGTERM);
  if (wait_group_absent(p, 50, status))
    return true;
  kill(-p, SIGKILL);
  return wait_group_absent(p, 50, status);
}
// Pin the private directory for the whole operation, including fsync.
// Linux has no unlink-by-fd; the owner's existing lease serializes writers.
static bool remove_marker_at(int dir, const char *name, const char *root, const char *nonce) {
  struct stat parent{}, file{}, current{};
  if (fstat(dir, &parent) || parent.st_uid != geteuid() || (parent.st_mode & 0077))
    return false;
  int fd = openat(dir, name, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
  if (fd < 0)
    return false;
  std::string expected =
      std::string("MIRA_CONTAINMENT_DEBT_V1\nroot=") + root + "\nnonce=" + nonce + "\n";
  char buf[256];
  bool match = !fstat(fd, &file) && S_ISREG(file.st_mode) && file.st_uid == geteuid() &&
               file.st_nlink == 1 && expected.size() < sizeof buf &&
               read(fd, buf, sizeof buf) == static_cast<ssize_t>(expected.size()) &&
               !std::memcmp(buf, expected.data(), expected.size()) &&
               !fstatat(dir, name, &current, AT_SYMLINK_NOFOLLOW) &&
               current.st_dev == file.st_dev && current.st_ino == file.st_ino &&
               !unlinkat(dir, name, 0);
  close(fd);
  return match && fstatat(dir, name, &current, AT_SYMLINK_NOFOLLOW) == -1 &&
         errno == ENOENT && !fsync(dir);
}
static bool remove_marker(const char *path, const char *root, const char *nonce) {
  std::string parent(path);
  auto slash = parent.rfind('/');
  if (slash == std::string::npos)
    return false;
  parent.resize(slash ? slash : 1);
  int dir = open_validated(parent.c_str(), O_RDONLY | O_DIRECTORY, false);
  if (dir < 0)
    return false;
  bool ok = remove_marker_at(dir, path + slash + 1, root, nonce);
  close(dir);
  return ok;
}
static int supervise(pid_t owner, const char *marker, const char *root, const char *nonce,
                     char **argv) {
  if (prctl(PR_SET_PDEATHSIG, SIGUSR1) != 0 || getppid() != owner)
    return 2;
  struct sigaction sa {};
  sa.sa_handler = owner_lost;
  sigemptyset(&sa.sa_mask);
  if (sigaction(SIGUSR1, &sa, nullptr))
    return 2;
  if (ownerLost || getppid() != owner) {
    remove_marker(marker, root, nonce);
    return 2;
  }
  int ready[2];
  if (!ready_pipe(ready)) {
    remove_marker(marker, root, nonce);
    return 2;
  }
  pid_t supervisorPid = getpid();
  pid_t p = fork();
  if (p < 0) {
    close(ready[0]);
    close(ready[1]);
    remove_marker(marker, root, nonce);
    return 2;
  }
  if (p == 0) {
    if (setsid() == -1 || prctl(PR_SET_PDEATHSIG, SIGKILL) != 0 || getppid() != supervisorPid)
      _exit(127);
    child_announce_ready(ready[1]);
    close(ready[0]);
    int n = open("/dev/null", O_RDONLY);
    dup2(n, 0);
    dup2(2, 1);
    if (n > 2)
      close(n);
    exec_validated(argv);
    _exit(127);
  }
  close(ready[1]);
  if (ownerLost || getppid() != owner) {
    // Early owner loss: retire_group crosses the group-ready boundary before
    // any group absence can count as clean; failure keeps the marker debt.
    if (!retire_group(p, ready[0]) || !remove_marker(marker, root, nonce))
      return 2;
    return 2;
  }
  std::printf("{\"v\":1,\"event\":\"child\",\"pid\":%d}\n", p);
  std::fflush(stdout);
  fclose(stdout);
  char line[16];
  bool stop = false;
  bool lost = false;
  while (!stop) {
    if (ownerLost || getppid() != owner) {
      lost = true;
      break;
    }
    int s;
    pid_t w = waitpid(p, &s, WNOHANG);
    if (w == p) {
      if (!retire_group(p, ready[0]))
        return 2;
      return 3;
    }
    pollfd input{STDIN_FILENO, POLLIN | POLLHUP, 0};
    int readable = poll(&input, 1, 100);
    if (readable < 0) {
      if (errno == EINTR && (ownerLost || getppid() != owner)) {
        lost = true;
        break;
      }
      return 2;
    }
    if (ownerLost || getppid() != owner) {
      lost = true;
      break;
    }
    if (readable > 0 && (input.revents & (POLLIN | POLLHUP))) {
      if (fgets(line, sizeof line, stdin) == nullptr || !std::strcmp(line, "STOP\n"))
        stop = true;
    }
    if (ownerLost || getppid() != owner)
      lost = true;
  }
  usleep(10000);
  if (ownerLost || getppid() != owner)
    lost = true;
  if (!retire_group(p, ready[0]))
    return 2;
  if (lost) {
    if (!remove_marker(marker, root, nonce))
      return 2;
    return 2;
  }
  return 0;
}
static int supervise_auxiliary(pid_t owner, const char *marker, const char *root, const char *nonce,
                               char **argv) {
  if (prctl(PR_SET_PDEATHSIG, SIGUSR1) || getppid() != owner)
    return 2;
  struct sigaction sa {};
  sa.sa_handler = owner_lost;
  sigemptyset(&sa.sa_mask);
  if (sigaction(SIGUSR1, &sa, nullptr))
    return 2;
  int ready[2];
  if (!ready_pipe(ready))
    return 2;
  pid_t parent = getpid(), p = fork();
  if (p < 0) {
    close(ready[0]);
    close(ready[1]);
    return 2;
  }
  if (p == 0) {
    if (setsid() == -1 || prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != parent)
      _exit(127);
    child_announce_ready(ready[1]);
    close(ready[0]);
    int n = open("/dev/null", O_RDONLY);
    dup2(n, 0);
    dup2(2, 1);
    if (n > 2)
      close(n);
    exec_validated(argv);
    _exit(127);
  }
  close(ready[1]);
  std::printf("{\"v\":1,\"event\":\"child\",\"pid\":%d}\n", p);
  std::fflush(stdout);
  bool stopped = false, lost = false;
  int status = 0;
  for (;;) {
    if (ownerLost || getppid() != owner) {
      lost = true;
      stopped = true;
      break;
    }
    pid_t w = waitpid(p, &status, WNOHANG);
    if (w == p)
      break;
    pollfd in{STDIN_FILENO, POLLIN | POLLHUP, 0};
    int readable = poll(&in, 1, 100);
    if (readable < 0 && errno != EINTR)
      return 2;
    if (readable > 0 && (in.revents & (POLLIN | POLLHUP))) {
      char line[16];
      if (fgets(line, sizeof line, stdin) == nullptr || !std::strcmp(line, "STOP\n")) {
        stopped = true;
        break;
      }
    }
  }
  if (!retire_group(p, ready[0], &status))
    return 2;
  if (lost) {
    remove_marker(marker, root, nonce);
    return 2;
  }
  int exitCode = WIFEXITED(status) ? WEXITSTATUS(status) : -1,
      signalCode = WIFSIGNALED(status) ? WTERMSIG(status) : -1;
  if ((exitCode < 0) == (signalCode < 0))
    return 2;
  std::printf(
      "{\"v\":1,\"event\":\"auxiliary-settled\",\"exitCode\":%s,\"signal\":%s,\"stopped\":%s}\n",
      exitCode >= 0 ? std::to_string(exitCode).c_str() : "null",
      signalCode >= 0 ? std::to_string(signalCode).c_str() : "null", stopped ? "true" : "false");
  std::fflush(stdout);
  return 0;
}
int main(int argc, char **argv) {
  if (argc == 3 && !std::strcmp(argv[1], "--directory-id"))
    return directory_id(argv[2]);
  bool auxiliary = argc > 1 && !std::strcmp(argv[1], "--auxiliary");
  int o = auxiliary ? 2 : 1;
  if (argc < o + 11)
    return 2;
  if (std::strcmp(argv[o], "--owner-pid") || std::strcmp(argv[o + 2], "--containment-marker") ||
      std::strcmp(argv[o + 4], "--containment-root") ||
      std::strcmp(argv[o + 6], "--containment-nonce") || std::strcmp(argv[o + 8], "--"))
    return 2;
  char *end = nullptr;
  long value = strtol(argv[o + 1], &end, 10);
  if (!end || *end || value <= 1 || !argv[o + 3][0] || argv[o + 3][0] != '/' ||
      !hex64(argv[o + 5]) || !hex64(argv[o + 7]))
    return 2;
  return auxiliary ? supervise_auxiliary((pid_t)value, argv[o + 3], argv[o + 5], argv[o + 7],
                                         argv + o + 9)
                   : supervise((pid_t)value, argv[o + 3], argv[o + 5], argv[o + 7], argv + o + 9);
}
