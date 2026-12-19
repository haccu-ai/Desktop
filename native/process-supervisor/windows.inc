static std::string hexbytes(const BYTE *b, size_t n) {
  const char *h = "0123456789abcdef";
  std::string r;
  r.reserve(n * 2);
  for (size_t i = 0; i < n; i++) {
    r += h[b[i] >> 4];
    r += h[b[i] & 15];
  }
  return r;
}
static std::wstring quote_arg(const wchar_t *arg) {
  std::wstring out = L"\"";
  size_t slashes = 0;
  for (const wchar_t *p = arg; *p; p++) {
    if (*p == L'\\') {
      slashes++;
      continue;
    }
    if (*p == L'\"') {
      out.append(slashes * 2 + 1, L'\\');
      out += L'\"';
      slashes = 0;
      continue;
    }
    out.append(slashes, L'\\');
    slashes = 0;
    out += *p;
  }
  out.append(slashes * 2, L'\\');
  out += L'\"';
  return out;
}
static bool graceful_stop(DWORD pid, HANDLE process) {
  FreeConsole();
  if (!AttachConsole(pid))
    return false;
  if (!SetConsoleCtrlHandler(nullptr, TRUE)) {
    FreeConsole();
    return false;
  }
  BOOL sent = GenerateConsoleCtrlEvent(CTRL_C_EVENT, 0);
  DWORD waited = sent ? WaitForSingleObject(process, 5000) : WAIT_TIMEOUT;
  SetConsoleCtrlHandler(nullptr, FALSE);
  FreeConsole();
  return sent && waited == WAIT_OBJECT_0;
}
// UI-only settlement: keep the Job handle until accounting proves no child remains.
static bool settle_ui_job(HANDLE job, HANDLE process, bool stopped, DWORD &exitCode) {
  if (stopped && !TerminateJobObject(job, 1))
    return false;
  ULONGLONG deadline = GetTickCount64() + 10000;
  for (;;) {
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION info{};
    if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &info, sizeof info,
                                   nullptr))
      return false;
    if (info.ActiveProcesses == 0)
      return GetExitCodeProcess(process, &exitCode) && exitCode != STILL_ACTIVE;
    // Once the main script exits, its remaining owned descendants must also end.
    DWORD state = WaitForSingleObject(process, 0);
    if (state == WAIT_FAILED)
      return false;
    if (state == WAIT_OBJECT_0 && !TerminateJobObject(job, 1))
      return false;
    if (GetTickCount64() >= deadline)
      return false;
    Sleep(25);
  }
}
int wmain(int argc, wchar_t **argv) {
  if (_setmode(_fileno(stdout), _O_BINARY) == -1)
    return 2;
  if (argc == 3 && !wcscmp(argv[1], L"--directory-id")) {
    HANDLE h = CreateFileW(argv[2], FILE_READ_ATTRIBUTES,
                           FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                           OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    if (h == INVALID_HANDLE_VALUE)
      return 2;
    FILE_ID_INFO info{};
    BOOL ok = GetFileInformationByHandleEx(h, FileIdInfo, &info, sizeof info);
    CloseHandle(h);
    if (!ok)
      return 2;
    std::string id = hex(info.VolumeSerialNumber, 16) + hexbytes(info.FileId.Identifier, 16);
    std::printf("{\"v\":1,\"event\":\"directory-id\",\"platform\":\"win32\",\"id\":\"%s\"}\n",
                id.c_str());
    return 0;
  }
  const bool handoff = argc == 3 && !wcscmp(argv[1], L"--desktop-powershell");
  const bool ui = handoff || (argc == 3 && !wcscmp(argv[1], L"--ui-powershell"));
  if (!ui && (argc < 3 || wcscmp(argv[1], L"--")))
    return 2;
  std::wstring program, cmd;
  if (ui) {
    size_t size = wcslen(argv[2]);
    if (!size || size > 24576 || size % 4)
      return 2;
    size_t padding = 0;
    for (size_t i = 0; i < size; i++) {
      wchar_t c = argv[2][i];
      if (c == L'=') {
        if (++padding > 2)
          return 2;
      } else if (padding || !((c >= L'A' && c <= L'Z') || (c >= L'a' && c <= L'z') ||
                              (c >= L'0' && c <= L'9') || c == L'+' || c == L'/'))
        return 2;
    }
    wchar_t systemDir[32768];
    UINT n = GetSystemDirectoryW(systemDir, 32768);
    if (!n || n >= 32768)
      return 2;
    program = std::wstring(systemDir, n) + L"\\WindowsPowerShell\\v1.0\\powershell.exe";
    cmd = quote_arg(program.c_str()) + L" -NoProfile -NonInteractive -STA -EncodedCommand " +
          quote_arg(argv[2]);
    if (cmd.size() >= 32767)
      return 2;
  } else {
    program = argv[2];
    for (int i = 2; i < argc; i++) {
      if (i > 2)
        cmd += L" ";
      cmd += quote_arg(argv[i]);
    }
  }
  HANDLE job = CreateJobObjectW(nullptr, nullptr);
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags =
      JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | (handoff ? JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK : 0);
  if (!job ||
      !SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof limits)) {
    if (job)
      CloseHandle(job);
    return 2;
  }
  HANDLE nul = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr,
                           OPEN_EXISTING, 0, nullptr);
  HANDLE parentStderr = GetStdHandle(STD_ERROR_HANDLE);
  HANDLE payloadOut = nullptr, payloadErr = nullptr;
  if (nul == INVALID_HANDLE_VALUE || parentStderr == nullptr ||
      parentStderr == INVALID_HANDLE_VALUE ||
      !DuplicateHandle(GetCurrentProcess(), parentStderr, GetCurrentProcess(), &payloadOut, 0, TRUE,
                       DUPLICATE_SAME_ACCESS) ||
      !DuplicateHandle(GetCurrentProcess(), parentStderr, GetCurrentProcess(), &payloadErr, 0, TRUE,
                       DUPLICATE_SAME_ACCESS)) {
    if (nul != INVALID_HANDLE_VALUE)
      CloseHandle(nul);
    if (payloadOut)
      CloseHandle(payloadOut);
    if (payloadErr)
      CloseHandle(payloadErr);
    CloseHandle(job);
    return 2;
  }
  HANDLE handles[3] = {nul, payloadOut, payloadErr};
  DWORD prior[3]{};
  for (int i = 0; i < 3; i++) {
    if (!GetHandleInformation(handles[i], &prior[i]) ||
        !SetHandleInformation(handles[i], HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)) {
      for (int j = 0; j < i; j++)
        SetHandleInformation(handles[j], HANDLE_FLAG_INHERIT, prior[j] & HANDLE_FLAG_INHERIT);
      CloseHandle(nul);
      CloseHandle(payloadOut);
      CloseHandle(payloadErr);
      CloseHandle(job);
      return 2;
    }
  }
  SIZE_T bytes = 0;
  InitializeProcThreadAttributeList(nullptr, 1, 0, &bytes);
  auto attrs = (LPPROC_THREAD_ATTRIBUTE_LIST)HeapAlloc(GetProcessHeap(), 0, bytes);
  if (!attrs || !InitializeProcThreadAttributeList(attrs, 1, 0, &bytes) ||
      !UpdateProcThreadAttribute(attrs, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles,
                                 sizeof handles, nullptr, nullptr)) {
    if (attrs)
      HeapFree(GetProcessHeap(), 0, attrs);
    for (int i = 0; i < 3; i++)
      SetHandleInformation(handles[i], HANDLE_FLAG_INHERIT, prior[i] & HANDLE_FLAG_INHERIT);
    CloseHandle(nul);
    CloseHandle(payloadOut);
    CloseHandle(payloadErr);
    CloseHandle(job);
    return 2;
  }
  STARTUPINFOEXW si{};
  si.StartupInfo.cb = sizeof si;
  si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  si.StartupInfo.hStdInput = nul;
  si.StartupInfo.hStdOutput = payloadOut;
  si.StartupInfo.hStdError = payloadErr;
  si.lpAttributeList = attrs;
  PROCESS_INFORMATION pi{};
  BOOL created = CreateProcessW(program.c_str(), cmd.data(), nullptr, nullptr, TRUE,
                                (ui ? CREATE_NO_WINDOW : CREATE_NEW_CONSOLE) | CREATE_SUSPENDED |
                                    EXTENDED_STARTUPINFO_PRESENT,
                                nullptr, nullptr, &si.StartupInfo, &pi);
  DeleteProcThreadAttributeList(attrs);
  HeapFree(GetProcessHeap(), 0, attrs);
  for (int i = 0; i < 3; i++)
    SetHandleInformation(handles[i], HANDLE_FLAG_INHERIT, prior[i] & HANDLE_FLAG_INHERIT);
  CloseHandle(nul);
  CloseHandle(payloadOut);
  CloseHandle(payloadErr);
  if (!created) {
    CloseHandle(job);
    return 2;
  }
  if (!AssignProcessToJobObject(job, pi.hProcess)) {
    TerminateProcess(pi.hProcess, 1);
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);
    CloseHandle(job);
    return 2;
  }
  ResumeThread(pi.hThread);
  std::printf("{\"v\":1,\"event\":\"%s\",\"pid\":%lu}\n",
              handoff ? "desktop_child"
              : ui    ? "ui_child"
                      : "child",
              pi.dwProcessId);
  std::fflush(stdout);
  if (!ui)
    fclose(stdout);
  HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
  bool stop = false;
  while (WaitForSingleObject(pi.hProcess, 50) == WAIT_TIMEOUT) {
    DWORD available = 0, read = 0;
    char line[16]{};
    if (!PeekNamedPipe(input, nullptr, 0, nullptr, &available, nullptr)) {
      stop = true;
      break;
    }
    if (available && ReadFile(input, line, sizeof line - 1, &read, nullptr)) {
      line[read] = 0;
      if (!std::strcmp(line, "STOP\n"))
        stop = true;
    }
    if (stop)
      break;
  }
  if (ui) {
    DWORD exitCode = STILL_ACTIVE;
    bool settled = settle_ui_job(job, pi.hProcess, stop, exitCode);
    if (settled) {
      std::printf(
          "{\"v\":1,\"event\":\"%s\",\"payloadExitCode\":%lu,\"stopped\":%s,\"jobEmpty\":true}\n",
          handoff ? "desktop_complete" : "ui_complete", exitCode, stop ? "true" : "false");
      std::fflush(stdout);
    }
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    CloseHandle(job);
    return settled ? 0 : 2;
  }
  if (stop && !graceful_stop(pi.dwProcessId, pi.hProcess)) {
    TerminateJobObject(job, 1);
    WaitForSingleObject(pi.hProcess, INFINITE);
  }
  DWORD exited = WaitForSingleObject(pi.hProcess, 0);
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  CloseHandle(job);
  return stop ? 0 : (exited == WAIT_OBJECT_0 ? 3 : 2);
}
