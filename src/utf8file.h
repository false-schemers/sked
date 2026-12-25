/*
 * utf8file.h — file helpers taking UTF-8 paths on every platform
 * (header-only).
 *
 * Internally Sked handles every path as a UTF-8 char*: in the UI, in the
 * WebUI bindings and inside the config file. On POSIX that is exactly what
 * the C library expects. On Windows, fopen()/remove()/rename() would
 * interpret the path in the ANSI code page, so the path is converted to
 * UTF-16 here and the wide functions are used — the only place (with the
 * dialogs and directory listing in main.c) where Sked converts at the
 * Win32 API boundary.
 *
 * write_file_safe() replaces a whole file without ever leaving a
 * half-written one behind.
 *
 * On POSIX, define _POSIX_C_SOURCE 200809L before the first #include.
 */
#ifndef SKED_UTF8FILE_H
#define SKED_UTF8FILE_H

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#include <windows.h>
#include <io.h>
#include <process.h>
#else
#include <sys/types.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

#define UTF8FILE_PATH_MAX 4096

#ifdef _WIN32
static inline int utf8file_widen(const char *path, wchar_t *out) {
    return path && *path &&
           MultiByteToWideChar(CP_UTF8, 0, path, -1, out, UTF8FILE_PATH_MAX) > 0;
}
#endif

static inline FILE *fopen_utf8(const char *path, const char *mode) {
#ifdef _WIN32
    wchar_t wpath[UTF8FILE_PATH_MAX];
    wchar_t wmode[16];
    if (!mode || !utf8file_widen(path, wpath)) return NULL;
    if (MultiByteToWideChar(CP_UTF8, 0, mode, -1, wmode,
                            (int)(sizeof wmode / sizeof wmode[0])) <= 0) return NULL;
    return _wfopen(wpath, wmode);
#else
    if (!path || !*path || !mode) return NULL;
    return fopen(path, mode);
#endif
}

/* remove(); returns 0 on success */
static inline int remove_utf8(const char *path) {
#ifdef _WIN32
    wchar_t wpath[UTF8FILE_PATH_MAX];
    if (!utf8file_widen(path, wpath)) return -1;
    return _wremove(wpath);
#else
    if (!path || !*path) return -1;
    return remove(path);
#endif
}

/* rename(), replacing an existing target; returns 0 on success */
static inline int rename_utf8(const char *from, const char *to) {
#ifdef _WIN32
    wchar_t wfrom[UTF8FILE_PATH_MAX], wto[UTF8FILE_PATH_MAX];
    if (!utf8file_widen(from, wfrom) || !utf8file_widen(to, wto)) return -1;
    return MoveFileExW(wfrom, wto, MOVEFILE_REPLACE_EXISTING) ? 0 : -1;
#else
    return rename(from, to);
#endif
}

/* Write everything, flush it to the disk and close. Every step is checked:
 * with buffered I/O a full disk often shows up only in fflush/fclose. */
static inline int utf8file_write_all(FILE *f, const void *data, size_t len) {
    int good = (len == 0 || fwrite(data, 1, len, f) == len);
    if (fflush(f) != 0) good = 0;
#ifdef _WIN32
    if (good && _commit(_fileno(f)) != 0) good = 0;
#else
    if (good) (void)fsync(fileno(f)); /* unsupported on some file systems */
#endif
    if (fclose(f) != 0) good = 0;
    return good;
}

/* Can the target be swapped for a new file? Not when that would lose what
 * the path refers to (links) or bypass a read-only target; those are
 * written in place. On POSIX *mode receives the permissions to keep. */
static inline int utf8file_can_swap(const char *path, int *exists, unsigned *mode) {
#ifdef _WIN32
    wchar_t wpath[UTF8FILE_PATH_MAX];
    DWORD attr;
    *mode = 0;
    *exists = 0;
    if (!utf8file_widen(path, wpath)) return 0;
    attr = GetFileAttributesW(wpath);
    if (attr == INVALID_FILE_ATTRIBUTES) return 1;
    *exists = 1;
    return !(attr & (FILE_ATTRIBUTE_READONLY | FILE_ATTRIBUTE_REPARSE_POINT |
                     FILE_ATTRIBUTE_DIRECTORY));
#else
    struct stat st;
    *mode = 0;
    *exists = 0;
    if (lstat(path, &st) != 0) return 1;
    *exists = 1;
    *mode = (unsigned)(st.st_mode & 07777);
    return S_ISREG(st.st_mode) && st.st_nlink == 1 && st.st_uid == geteuid() &&
           access(path, W_OK) == 0;
#endif
}

/* Replace the whole content of a file; returns 1 on success. The data goes
 * to a temporary file next to the target first, which then takes the
 * target's place, so a full disk or a crash leaves the old content intact.
 * Falls back to writing in place where a swap is impossible. */
static inline int write_file_safe(const char *path, const void *data, size_t len) {
    char tmp[UTF8FILE_PATH_MAX];
    int exists, n, have_tmp = 0, good;
    unsigned mode;
    FILE *f;
    if (!path || !*path) return 0;
#ifdef _WIN32
    n = snprintf(tmp, sizeof tmp, "%s.sked-tmp-%ld", path, (long)_getpid());
#else
    n = snprintf(tmp, sizeof tmp, "%s.sked-tmp-%ld", path, (long)getpid());
#endif
    if (utf8file_can_swap(path, &exists, &mode) && n > 0 && (size_t)n < sizeof tmp) {
        f = fopen_utf8(tmp, "wb");
        if (f) {
            if (!utf8file_write_all(f, data, len)) { remove_utf8(tmp); return 0; }
            have_tmp = 1;
#ifdef _WIN32
            if (exists) { /* keeps the target's permissions and attributes */
                wchar_t wpath[UTF8FILE_PATH_MAX], wtmp[UTF8FILE_PATH_MAX];
                if (utf8file_widen(path, wpath) && utf8file_widen(tmp, wtmp) &&
                    ReplaceFileW(wpath, wtmp, NULL, 0, NULL, NULL)) return 1;
            } else if (rename_utf8(tmp, path) == 0) return 1;
#else
            if ((!exists || chmod(tmp, (mode_t)mode) == 0) && rename_utf8(tmp, path) == 0) return 1;
#endif
        }
    }
    f = fopen_utf8(path, "wb");
    if (!f) { if (have_tmp) remove_utf8(tmp); return 0; }
    good = utf8file_write_all(f, data, len);
    /* if this failed, the temporary file is the only complete copy: keep it */
    if (good && have_tmp) remove_utf8(tmp);
    return good;
}

#endif /* SKED_UTF8FILE_H */
