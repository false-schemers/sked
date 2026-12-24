/*
 * utf8file.h — fopen() with a UTF-8 path on every platform (header-only).
 *
 * Internally Sked handles every path as a UTF-8 char*: in the UI, in the
 * WebUI bindings and inside the config file. On POSIX that is exactly what
 * fopen() expects. On Windows, fopen() would interpret the path in the
 * ANSI code page, so the path is converted to UTF-16 here and _wfopen()
 * is used — the only place (with the dialogs and directory listing in
 * main.c) where Sked converts at the Win32 API boundary.
 */
#ifndef SKED_UTF8FILE_H
#define SKED_UTF8FILE_H

#include <stdio.h>

#ifdef _WIN32
#include <windows.h>

static FILE *fopen_utf8(const char *path, const char *mode) {
    wchar_t wpath[4096];
    wchar_t wmode[16];
    if (!path || !*path || !mode) return NULL;
    if (MultiByteToWideChar(CP_UTF8, 0, path, -1, wpath,
                            (int)(sizeof wpath / sizeof wpath[0])) <= 0) return NULL;
    if (MultiByteToWideChar(CP_UTF8, 0, mode, -1, wmode,
                            (int)(sizeof wmode / sizeof wmode[0])) <= 0) return NULL;
    return _wfopen(wpath, wmode);
}
#else
static FILE *fopen_utf8(const char *path, const char *mode) {
    if (!path || !*path || !mode) return NULL;
    return fopen(path, mode);
}
#endif

#endif /* SKED_UTF8FILE_H */
