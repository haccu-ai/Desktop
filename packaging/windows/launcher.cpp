// GUI-subsystem entry point for the per-user Windows wrapper. Keep setup,
// consent, locking and recovery in the existing PowerShell owners.
#include <windows.h>
#include <string>
using std::wstring;

static bool exists(const wstring& path) {
    DWORD flags = GetFileAttributesW(path.c_str());
    return flags != INVALID_FILE_ATTRIBUTES && !(flags & FILE_ATTRIBUTE_DIRECTORY);
}

static bool pending(const wstring& exe) {
    wchar_t value[261] = {};
    DWORD bytes = sizeof(value);
    if (RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce",
                     L"LocalAIDesktopRuntimeSetup", RRF_RT_REG_SZ, nullptr, value, &bytes) != ERROR_SUCCESS) return false;
    const auto prefix = L"\"" + exe + L"\" /resume";
    return _wcsnicmp(value, prefix.c_str(), prefix.size()) == 0 &&
           (value[prefix.size()] == 0 || value[prefix.size()] == L' ');
}

// Only local absolute paths. Escape trailing backslashes before a closing quote.
static wstring quoted(const wstring& path) {
    auto end = path.find_last_not_of(L'\\');
    return L"\"" + path + wstring(path.size() - end - 1, L'\\') + L"\"";
}

int wmain(int argc, wchar_t** argv) {
    wchar_t path[32768], system[MAX_PATH];
    DWORD length = GetModuleFileNameW(nullptr, path, ARRAYSIZE(path));
    UINT count = GetSystemDirectoryW(system, ARRAYSIZE(system));
    if (!length || length >= ARRAYSIZE(path) || !count || count >= ARRAYSIZE(system)) return 1;
    const wstring exe(path), base = exe.substr(0, exe.find_last_of(L'\\'));
    const bool resume = argc >= 2 && !wcscmp(argv[1], L"/resume");
    if (argc != 1 && !resume) return 2;
    if (resume && !wcscmp(argv[argc-1], L"/early")) {
        if (!pending(exe)) return 0;
        --argc;
    }
    if (argc > 4) return 2;
    for (int i = 2; i < argc; ++i) {
        const wstring arg(argv[i]);
        if (arg.size() < 3 || !iswalpha(arg[0]) || (arg[1] != L':' || (arg[2] != L'/' && arg[2] != L'\\')) ||
            arg.find_first_of(L"\"\r\n") != wstring::npos) return 2;
    }
    const wstring root = argc > 2 ? argv[2] : base + L"\\runtime";
    const bool setup = resume || !exists(root + L"\\installation.json") || exists(root + L"\\setup-attempt.json");
    const wstring ps = wstring(system) + L"\\WindowsPowerShell\\v1.0\\powershell.exe";
    wstring cmd = quoted(ps) + L" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File ";
    cmd += quoted(base + (setup ? L"\\Setup-DesktopRuntime.ps1" : L"\\Launch-DesktopRuntime.ps1"));
    cmd += L" -InstallationRoot " + quoted(root);
    if (setup) cmd += L" -LaunchWhenReady";
    if (argc == 4) cmd += L" -OfflineRoot " + quoted(argv[3]);
    SetEnvironmentVariableW(L"HACCU_SETUP_RESUME", resume ? L"1" : nullptr);
    STARTUPINFOW startup{};
    startup.cb = sizeof(startup);
    PROCESS_INFORMATION process{};
    if (!CreateProcessW(ps.c_str(), cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW,
                        nullptr, base.c_str(), &startup, &process)) return 1;
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
    return 0;
}
