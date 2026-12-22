// Immediate MSI checks run before writing files. Never modify the candidate
// directory or treat a retained runtime as permission to remove user data.
#include <windows.h>
#include <msiquery.h>
#include <cwchar>
#include <string>

enum class Target { empty, retained, occupied, invalid };

// Preserve known diagnostic names left by removal or interrupted setup.
// They never authorize deleting a directory or trusting its contents.
static bool recoveryFile(const WIN32_FIND_DATAW& item) {
    if (item.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) return false;
    const wchar_t* name = item.cFileName;
    if (!wcscmp(name, L"data-removal-report.json")) return true;
    if (wcsncmp(name, L"interrupted-", 12) || wcslen(name) != 52 || wcscmp(name + 48, L".bak")) return false;
    for (int i = 0; i < 36; ++i) {
        wchar_t c = name[12 + i];
        if (i == 8 || i == 13 || i == 18 || i == 23) { if (c != L'-') return false; }
        else if (!(c >= L'0' && c <= L'9') && !(c >= L'a' && c <= L'f')) return false;
    }
    return true;
}

static Target inspect(MSIHANDLE session) {
    wchar_t buffer[MAX_PATH]{};
    DWORD size = MAX_PATH;
    if (MsiGetTargetPathW(session, L"INSTALLFOLDER", buffer, &size) != ERROR_SUCCESS ||
        size < 4 || buffer[1] != L':' || buffer[2] != L'\\') return Target::invalid;
    std::wstring path(buffer, size);
    if (path.back() == L'\\') path.pop_back();
    UINT drive = GetDriveTypeW(path.substr(0, 3).c_str());
    if (path.size() <= 3 || (drive != DRIVE_FIXED && drive != DRIVE_REMOVABLE)) return Target::invalid;
    for (size_t end = 3; end < path.size();) {
        end = path.find(L'\\', end + 1);
        DWORD attrs = GetFileAttributesW(path.substr(0, end).c_str());
        if (attrs == INVALID_FILE_ATTRIBUTES) {
            DWORD error = GetLastError();
            return error == ERROR_PATH_NOT_FOUND || error == ERROR_FILE_NOT_FOUND ?
                Target::empty : Target::invalid;
        }
        if (!(attrs & FILE_ATTRIBUTE_DIRECTORY) || (attrs & FILE_ATTRIBUTE_REPARSE_POINT))
            return Target::invalid;
    }
    WIN32_FIND_DATAW item{};
    HANDLE search = FindFirstFileW((path + L"\\*").c_str(), &item);
    if (search == INVALID_HANDLE_VALUE)
        return GetLastError() == ERROR_FILE_NOT_FOUND ? Target::empty : Target::invalid;
    Target result = Target::empty;
    bool runtime = false;
    do {
        if (!wcscmp(item.cFileName, L".") || !wcscmp(item.cFileName, L"..")) continue;
        if (recoveryFile(item)) { result = Target::retained; continue; }
        if (_wcsicmp(item.cFileName, L"runtime") || !(item.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) ||
            (item.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) || runtime) {
            result = Target::occupied;
            break;
        }
        runtime = true;
        // A previous uninstall can leave the private runtime, including
        // interrupted setup. Do not infer ownership from a particular file:
        // DesktopRuntimeStorage alone validates it before any access.
        result = Target::retained;
    } while (FindNextFileW(search, &item));
    if (result != Target::occupied && GetLastError() != ERROR_NO_MORE_FILES) result = Target::invalid;
    FindClose(search);
    return result;
}

extern "C" __declspec(dllexport) UINT __stdcall CheckInstallFolder(MSIHANDLE session) {
    Target state = inspect(session);
    return MsiSetPropertyW(session, L"HaccuChooseFolder",
        state == Target::occupied ? L"occupied" : state == Target::invalid ? L"invalid" : L"");
}

extern "C" __declspec(dllexport) UINT __stdcall GuardInstallFolder(MSIHANDLE session) {
    Target state = inspect(session);
    if (state == Target::occupied || state == Target::invalid) return ERROR_INSTALL_FAILURE;
    return MsiSetPropertyW(session, L"HaccuRetainedRuntime", state == Target::retained ? L"1" : L"");
}
