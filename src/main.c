/*
 * main.c — C99 + WebUI shell for the Sked editor.
 *
 * Deliberately minimal: all editing state lives in JavaScript.
 * This file only provides native file operations as WebUI bindings:
 *   read_file(path)            -> {"ok":true,"data":"<base64>"}
 *   write_file(path, base64)   -> {"ok":true}
 *   list_dir(path)             -> ["name1","name2",...]
 *   open_dialog(title)         -> "/chosen/path" or ""
 *   save_dialog(suggested,title)-> "/chosen/path" or ""
 * (title is the document title of the app window: on Windows it lets the
 *  file dialogs find the browser window and open owned by it, above it)
 *   startup_files()            -> ["argv1","argv2",...]
 *   recent_files()             -> ["path",...]  (MRU list, most recent first)
 *   recent_touch(path)         -> updated list; records path as just used
 *   recent_remove(path)        -> updated list; forgets path
 *   recent_clear()             -> []           (forgets everything)
 *   get_config()               -> {"ok":true,"path":"...","settings":{...},"recent":[...]}
 *   set_setting(key, value)    -> {"ok":true}  (persists immediately)
 *
 * Settings and the recent-files list are kept by config.c in a single
 * human-editable file, ~/.skedrc (on Windows %USERPROFILE%\.skedrc):
 * a [settings] section of key = value lines and a [recent] section with
 * one path per line. If no config file exists yet but a legacy
 * sked-recent.txt sits next to the executable, its paths are imported.
 *
 * Build (WebUI v2.4.2, https://github.com/webui-dev/webui):
 *   Linux/macOS:  make                 (see Makefile)
 *   Windows/MSVC: nmake /f NMAKEFILE   (see NMAKEFILE)
 * WebUI is the only dependency and is vendored in this repository
 * (vendor/webui/, an unmodified source snapshot of WebUI 2.4.2, MIT), so
 * both builds work fully offline. `make webui` optionally fetches a
 * prebuilt static library instead.
 *
 * Sked is served from the repository root: the UI lives in ui/, and the
 * grammars/ and themes/ extension folders sit at the top level. Run
 * `./sked [files...]` from the repository root (the directory that
 * contains ui/, grammars/ and themes/).
 */
#ifdef _MSC_VER
#define _CRT_SECURE_NO_WARNINGS /* fopen/sprintf/... are fine C99 here */
#endif
#if !defined(_WIN32) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L /* popen/pclose/dirent under -std=c99 */
#endif

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <stdbool.h>

#include "webui.h"
#include "config.h"
#include "utf8file.h"

#ifdef _WIN32
#include <windows.h>
#include <commdlg.h>
#include <shellapi.h> /* CommandLineToArgvW */
#include <wchar.h>
#include <process.h> /* _getpid: per-instance recovery file names */
#else
#include <dirent.h>
#include <sys/stat.h>
#include <sys/wait.h> /* WIFEXITED/WEXITSTATUS around system() */
#include <unistd.h> /* readlink: locate our own executable */
#include <signal.h>
#include <errno.h>
#endif

#ifndef PATH_MAX
#define PATH_MAX 4096
#endif

static int g_argc = 0;
static char **g_argv = NULL;

#ifdef _WIN32
/* Windows hands argv over in the ANSI code page, which mangles non-ASCII
 * file names. Re-fetch the wide command line and keep the arguments as
 * UTF-8, like every other path inside Sked. */
static void utf8_argv_init(void) {
    int i, wargc = 0;
    LPWSTR *wargv = CommandLineToArgvW(GetCommandLineW(), &wargc);
    char **argv8;
    if (!wargv || wargc <= 0) { if (wargv) LocalFree(wargv); return; }
    argv8 = (char **)malloc(sizeof(char *) * (size_t)wargc);
    if (!argv8) { LocalFree(wargv); return; }
    for (i = 0; i < wargc; i++) {
        char buf[PATH_MAX * 3];
        argv8[i] = NULL;
        if (WideCharToMultiByte(CP_UTF8, 0, wargv[i], -1, buf, (int)sizeof buf, NULL, NULL) > 0) {
            size_t n = strlen(buf) + 1;
            argv8[i] = (char *)malloc(n);
            if (argv8[i]) memcpy(argv8[i], buf, n);
        }
    }
    LocalFree(wargv);
    g_argc = wargc;
    g_argv = argv8;
}
#endif

#ifdef _WIN32
/* WebUI shows the editor in a separate browser process (Edge/Chrome in app
 * mode), so this process only draws the native file dialogs. Without DPI
 * awareness Windows bitmap-stretches those dialogs (blurry fonts), and
 * without an owner window they can open behind the app with their own
 * taskbar button, non-modally. Both are fixed here: we make the process
 * per-monitor DPI aware, and the dialogs look up the browser window by its
 * title (== document.title, passed in from the UI) to use as owner. */
static void enable_dpi_awareness(void) {
    typedef BOOL (WINAPI *set_ctx_fn)(HANDLE);
    HMODULE user32 = GetModuleHandleA("user32.dll");
    if (user32) {
        set_ctx_fn set_ctx = (set_ctx_fn)(void *)GetProcAddress(user32, "SetProcessDpiAwarenessContext");
        /* (HANDLE)-4 == DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 */
        if (set_ctx && set_ctx((HANDLE)-4)) return;
    }
    SetProcessDPIAware(); /* older Windows: system-DPI aware, still crisp */
}

struct owner_search { const wchar_t *title; HWND result; };

static BOOL CALLBACK owner_search_cb(HWND hwnd, LPARAM lp) {
    struct owner_search *os = (struct owner_search *)lp;
    wchar_t buf[600];
    if (!IsWindowVisible(hwnd)) return TRUE;
    if (!GetWindowTextW(hwnd, buf, 600) || !buf[0]) return TRUE;
    if (wcsncmp(buf, os->title, wcslen(os->title)) != 0) return TRUE; /* allow a browser suffix like " - Microsoft Edge" */
    os->result = hwnd;
    return FALSE;
}

/* Find the visible top-level window whose title matches the document title
 * the UI passed in (exact, or with a browser-added suffix). Returns NULL
 * when there is no title or no match — the dialog then opens unowned, as
 * before. */
static HWND find_owner_window(const char *title_utf8) {
    struct owner_search os;
    wchar_t wtitle[512];
    if (!title_utf8 || !*title_utf8) return NULL;
    if (MultiByteToWideChar(CP_UTF8, 0, title_utf8, -1, wtitle, 512) <= 0) return NULL;
    os.title = wtitle;
    os.result = NULL;
    EnumWindows(owner_search_cb, (LPARAM)&os);
    return os.result;
}
#endif

/* ---------------- small helpers ---------------- */

/* JSON-escape a string into a malloc'd buffer (caller frees). */
static char *json_escape(const char *s) {
    size_t len = strlen(s);
    char *out = (char *)malloc(len * 6 + 1);
    char *p = out;
    if (!out) return NULL;
    for (; *s; s++) {
        unsigned char c = (unsigned char)*s;
        switch (c) {
            case '"':  *p++ = '\\'; *p++ = '"';  break;
            case '\\': *p++ = '\\'; *p++ = '\\'; break;
            case '\n': *p++ = '\\'; *p++ = 'n';  break;
            case '\r': *p++ = '\\'; *p++ = 'r';  break;
            case '\t': *p++ = '\\'; *p++ = 't';  break;
            default:
                if (c < 0x20) p += sprintf(p, "\\u%04x", c);
                else *p++ = (char)c;
        }
    }
    *p = '\0';
    return out;
}

/* Base64-encode raw bytes into a malloc'd NUL-terminated string. */
static char *base64_encode(const unsigned char *data, size_t len) {
    static const char tbl[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    size_t out_len = ((len + 2) / 3) * 4;
    char *out = (char *)malloc(out_len + 1);
    size_t i, j;
    if (!out) return NULL;
    for (i = 0, j = 0; i < len; ) {
        int rem = (int)(len - i); /* bytes in this group: 1..3 */
        unsigned int a = data[i++];
        unsigned int b = i < len ? data[i++] : 0;
        unsigned int c = i < len ? data[i++] : 0;
        unsigned int n = (a << 16) | (b << 8) | c;
        out[j++] = tbl[(n >> 18) & 63];
        out[j++] = tbl[(n >> 12) & 63];
        out[j++] = rem > 1 ? tbl[(n >> 6) & 63] : '=';
        out[j++] = rem > 2 ? tbl[n & 63] : '=';
    }
    out[j] = '\0';
    return out;
}

static int b64val(char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

/* Base64-decode into a malloc'd buffer; returns length or (size_t)-1. */
static size_t base64_decode(const char *in, unsigned char **out) {
    size_t len = strlen(in), i, j = 0;
    unsigned char *buf = (unsigned char *)malloc(len * 3 / 4 + 3);
    if (!buf) return (size_t)-1;
    *out = buf;
    for (i = 0; i < len; i += 4) {
        int v[4], k;
        unsigned int n = 0;
        for (k = 0; k < 4; k++) {
            v[k] = (i + k < len) ? b64val(in[i + k]) : -1;
            n = (n << 6) | (unsigned int)(v[k] < 0 ? 0 : v[k]);
        }
        if (v[0] < 0 || v[1] < 0) break;
        buf[j++] = (unsigned char)((n >> 16) & 0xFF);
        if (v[2] >= 0) buf[j++] = (unsigned char)((n >> 8) & 0xFF);
        if (v[3] >= 0) buf[j++] = (unsigned char)(n & 0xFF);
    }
    return j;
}

/* ---------------- bindings ---------------- */

static void cb_read_file(webui_event_t *e) {
    const char *path = webui_get_string_at(e, 0);
    FILE *f;
    long size;
    unsigned char *data;
    char *b64, *esc, *json;
    size_t json_len;

    if (!path || !*path) { webui_return_string(e, "{\"ok\":false}"); return; }
    f = fopen_utf8(path, "rb");
    if (!f) { webui_return_string(e, "{\"ok\":false}"); return; }
    fseek(f, 0, SEEK_END);
    size = ftell(f);
    fseek(f, 0, SEEK_SET);
    if (size < 0) { fclose(f); webui_return_string(e, "{\"ok\":false}"); return; }
    data = (unsigned char *)malloc((size_t)size + 1);
    if (!data) { fclose(f); webui_return_string(e, "{\"ok\":false}"); return; }
    if (size > 0 && fread(data, 1, (size_t)size, f) != (size_t)size) {
        free(data); fclose(f); webui_return_string(e, "{\"ok\":false}"); return;
    }
    fclose(f);
    b64 = base64_encode(data, (size_t)size);
    free(data);
    if (!b64) { webui_return_string(e, "{\"ok\":false}"); return; }
    esc = json_escape(b64);
    free(b64);
    if (!esc) { webui_return_string(e, "{\"ok\":false}"); return; }
    json_len = strlen(esc) + 32;
    json = (char *)malloc(json_len);
    if (!json) { free(esc); webui_return_string(e, "{\"ok\":false}"); return; }
    snprintf(json, json_len, "{\"ok\":true,\"data\":\"%s\"}", esc);
    webui_return_string(e, json);
    free(esc);
    free(json);
}

static void cb_write_file(webui_event_t *e) {
    const char *path = webui_get_string_at(e, 0);
    const char *b64 = webui_get_string_at(e, 1);
    unsigned char *data = NULL;
    size_t len;
    FILE *f;

    if (!path || !*path || !b64) { webui_return_string(e, "{\"ok\":false}"); return; }
    len = base64_decode(b64, &data);
    if (len == (size_t)-1) { webui_return_string(e, "{\"ok\":false}"); return; }
    f = fopen_utf8(path, "wb");
    if (!f) { free(data); webui_return_string(e, "{\"ok\":false}"); return; }
    if (len > 0 && fwrite(data, 1, len, f) != len) {
        fclose(f); free(data); webui_return_string(e, "{\"ok\":false}"); return;
    }
    fclose(f);
    free(data);
    webui_return_string(e, "{\"ok\":true}");
}

static void cb_list_dir(webui_event_t *e) {
    const char *path = webui_get_string_at(e, 0);
    char *out;
    size_t cap = 1024, used = 1;
    if (!path || !*path) path = ".";
    out = (char *)malloc(cap);
    if (!out) { webui_return_string(e, "[]"); return; }
    out[0] = '[';
#ifdef _WIN32
    {
        char pattern8[PATH_MAX];
        wchar_t pattern[PATH_MAX];
        WIN32_FIND_DATAW fd;
        HANDLE h;
        snprintf(pattern8, sizeof pattern8, "%s\\*", path);
        /* UTF-8 -> UTF-16 at the API boundary (see utf8file.h) */
        if (MultiByteToWideChar(CP_UTF8, 0, pattern8, -1, pattern, PATH_MAX) > 0) {
            h = FindFirstFileW(pattern, &fd);
            if (h != INVALID_HANDLE_VALUE) {
                do {
                    char name8[PATH_MAX * 3];
                    char *esc;
                    size_t elen;
                    if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
                    if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
                    if (WideCharToMultiByte(CP_UTF8, 0, fd.cFileName, -1, name8,
                                            (int)sizeof name8, NULL, NULL) <= 0) continue;
                    esc = json_escape(name8);
                    if (!esc) continue;
                    elen = strlen(esc);
                    while (used + elen + 4 > cap) { cap *= 2; out = (char *)realloc(out, cap); }
                    if (used > 1) out[used++] = ',';
                    out[used++] = '"';
                    memcpy(out + used, esc, elen); used += elen;
                    out[used++] = '"';
                    free(esc);
                } while (FindNextFileW(h, &fd));
                FindClose(h);
            }
        }
    }
#else
    {
        DIR *d = opendir(path);
        if (d) {
            struct dirent *ent;
            while ((ent = readdir(d)) != NULL) {
                char full[PATH_MAX];
                struct stat st;
                char *esc;
                size_t elen;
                if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) continue;
                snprintf(full, sizeof full, "%s/%s", path, ent->d_name);
                if (stat(full, &st) != 0 || !S_ISREG(st.st_mode)) continue;
                esc = json_escape(ent->d_name);
                if (!esc) continue;
                elen = strlen(esc);
                while (used + elen + 4 > cap) { cap *= 2; out = (char *)realloc(out, cap); }
                if (used > 1) out[used++] = ',';
                out[used++] = '"';
                memcpy(out + used, esc, elen); used += elen;
                out[used++] = '"';
                free(esc);
            }
            closedir(d);
        }
    }
#endif
    out[used++] = ']';
    out[used] = '\0';
    webui_return_string(e, out);
    free(out);
}

/* ---------------- configuration: settings + recent files ---------------- */

/* The config file lives in the user's home directory: ~/.skedrc, or
 * %USERPROFILE%\.skedrc on Windows. If the home directory cannot be
 * determined, fall back to the working directory. */
static void config_store_path(char *buf, size_t size) {
#ifdef _WIN32
    /* The profile path may contain non-ASCII characters: fetch it wide
     * and store it as UTF-8, like every other path inside Sked. */
    {
        wchar_t whome[PATH_MAX];
        char home[PATH_MAX * 3];
        DWORD n = GetEnvironmentVariableW(L"USERPROFILE", whome, PATH_MAX);
        if (n > 0 && n < PATH_MAX &&
            WideCharToMultiByte(CP_UTF8, 0, whome, -1, home, (int)sizeof home, NULL, NULL) > 0) {
            snprintf(buf, size, "%s\\.skedrc", home);
            return;
        }
    }
    {
        const char *home = getenv("HOME");
        if (home && *home) { snprintf(buf, size, "%s\\.skedrc", home); return; }
    }
#else
    {
        const char *home = getenv("HOME");
        if (home && *home) { snprintf(buf, size, "%s/.skedrc", home); return; }
    }
#endif
    snprintf(buf, size, ".skedrc");
}

/* Path of a legacy sked-recent.txt next to the executable (previous
 * releases kept the MRU list there); "" when it cannot be determined. */
static void legacy_recent_path(char *buf, size_t size) {
    buf[0] = '\0';
#ifdef _WIN32
    {
        wchar_t wbuf[PATH_MAX];
        DWORD n = GetModuleFileNameW(NULL, wbuf, PATH_MAX);
        if (n > 0 && n < PATH_MAX) {
            char dir[PATH_MAX * 3];
            int u;
            while (n > 0 && wbuf[n - 1] != L'\\' && wbuf[n - 1] != L'/') n--;
            u = WideCharToMultiByte(CP_UTF8, 0, wbuf, (int)n, dir, (int)sizeof dir - 1, NULL, NULL);
            if (u > 0) {
                dir[u] = '\0';
                snprintf(buf, size, "%ssked-recent.txt", dir);
            }
        }
    }
#elif defined(__linux__)
    {
        char exe[PATH_MAX - 32]; /* room for the sked-recent.txt suffix */
        ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
        if (n > 0 && (size_t)n < sizeof exe) {
            while (n > 0 && exe[n - 1] != '/') n--;
            exe[n] = '\0';
            snprintf(buf, size, "%ssked-recent.txt", exe);
        }
    }
#endif
}

static void return_recent_json(webui_event_t *e) {
    char *j = config_recent_json();
    webui_return_string(e, j ? j : "[]");
    free(j);
}

static void cb_recent_files(webui_event_t *e) {
    return_recent_json(e);
}

static void cb_recent_touch(webui_event_t *e) {
    const char *path = webui_get_string_at(e, 0);
    if (path && *path) config_recent_touch(path);
    return_recent_json(e);
}

static void cb_recent_remove(webui_event_t *e) {
    const char *path = webui_get_string_at(e, 0);
    if (path && *path) config_recent_remove(path);
    return_recent_json(e);
}

static void cb_recent_clear(webui_event_t *e) {
    config_recent_clear();
    return_recent_json(e);
}

static void cb_get_config(webui_event_t *e) {
    config_reload_selection(); /* hand-edited [selection] lines show up live */
    char *settings = config_settings_json();
    char *recent = config_recent_json();
    char *selection = config_selection_json();
    char *path = json_escape(config_path());
    size_t len = (settings ? strlen(settings) : 2) + (recent ? strlen(recent) : 2) +
                 (selection ? strlen(selection) : 2) +
                 (path ? strlen(path) : 0) + 80;
    char *json = (char *)malloc(len);
    if (!settings || !recent || !selection || !path || !json) {
        free(settings); free(recent); free(selection); free(path); free(json);
        webui_return_string(e, "{\"ok\":false}");
        return;
    }
    snprintf(json, len, "{\"ok\":true,\"path\":\"%s\",\"settings\":%s,\"recent\":%s,\"selection\":%s}",
             path, settings, recent, selection);
    webui_return_string(e, json);
    free(settings); free(recent); free(selection); free(path); free(json);
}

/* ---------------- unsaved-buffer recovery ----------------
 * The UI mirrors unsaved (dirty) buffers to a recovery file after every
 * edit, so closing the window needs no browser confirmation and never
 * loses work: a later launch restores the buffers as unsaved tabs.
 *
 * Each Sked instance writes ITS OWN file, ~/.sked-recovery-<pid>.json.
 * This is the classic claim/ownership model (vim swap files work the same
 * way): at startup an instance claims only ORPHANED files — those whose
 * owning process is no longer running (dead pid), or left over from its
 * own pid. Files owned by another LIVE Sked are left alone, so starting a
 * second editor never duplicates a running one's unsaved buffers, and two
 * live editors can never clobber each other's recovery data. */

/* Fetch the user's home directory as UTF-8; returns 0 on failure. */
static int recovery_home_dir(char *home, size_t size) {
#ifdef _WIN32
    {
        wchar_t whome[PATH_MAX];
        DWORD n = GetEnvironmentVariableW(L"USERPROFILE", whome, PATH_MAX);
        if (n > 0 && n < PATH_MAX &&
            WideCharToMultiByte(CP_UTF8, 0, whome, -1, home, (int)size, NULL, NULL) > 0) {
            return 1;
        }
    }
#endif
    {
        const char *h = getenv("HOME");
        if (h && *h) { snprintf(home, size, "%s", h); return 1; }
    }
    return 0;
}

static long own_pid(void) {
#ifdef _WIN32
    return (long)_getpid();
#else
    return (long)getpid();
#endif
}

/* Is a process with this pid running? (EPERM/AccessDenied => yes.) */
static int pid_is_alive(long pid) {
    if (pid <= 0) return 0;
#ifdef _WIN32
    {
        HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, (DWORD)pid);
        if (h) { CloseHandle(h); return 1; }
        return GetLastError() == ERROR_ACCESS_DENIED;
    }
#else
    if (kill((pid_t)pid, 0) == 0) return 1;
    return errno == EPERM;
#endif
}

/* This instance's own recovery file: <home>/.sked-recovery-<pid>.json */
static void recovery_own_path(char *buf, size_t size) {
    char home[PATH_MAX * 3];
    if (recovery_home_dir(home, sizeof home)) {
#ifdef _WIN32
        snprintf(buf, size, "%s\\.sked-recovery-%ld.json", home, own_pid());
#else
        snprintf(buf, size, "%s/.sked-recovery-%ld.json", home, own_pid());
#endif
        return;
    }
    snprintf(buf, size, ".sked-recovery-%ld.json", own_pid());
}

/* Appends text to a growing buffer (returns 0 on out-of-memory). */
static int buf_append(char **buf, size_t *len, size_t *cap, const char *text, size_t n) {
    if (*len + n + 1 > *cap) {
        size_t ncap = (*cap + n + 4096) * 2;
        char *nb = (char *)realloc(*buf, ncap);
        if (!nb) return 0;
        *buf = nb;
        *cap = ncap;
    }
    memcpy(*buf + *len, text, n);
    *len += n;
    (*buf)[*len] = 0;
    return 1;
}

/* Claims one recovery file: reads it, appends the array ELEMENTS found in
 * its JSON array payload to the combined output, and removes the file.
 * Returns 1 if anything was appended, 0 otherwise. */
static int claim_file(const char *path, char **out, size_t *olen, size_t *ocap, int *first) {
    FILE *f = fopen_utf8(path, "rb");
    long n;
    char *buf;
    size_t rd, a, b;
    int appended = 0;
    if (!f) return 0;
    fseek(f, 0, SEEK_END);
    n = ftell(f);
    fseek(f, 0, SEEK_SET);
    if (n <= 0 || n > 32L * 1024 * 1024) { fclose(f); remove(path); return 0; }
    buf = (char *)malloc((size_t)n + 1);
    if (!buf) { fclose(f); return 0; }
    rd = fread(buf, 1, (size_t)n, f);
    fclose(f);
    buf[rd] = 0;
    /* the payload is a JSON array "[ ... ]"; splice its elements in */
    a = 0;
    while (buf[a] == ' ' || buf[a] == '\t' || buf[a] == '\r' || buf[a] == '\n') a++;
    b = rd;
    while (b > a && (buf[b - 1] == ' ' || buf[b - 1] == '\t' || buf[b - 1] == '\r' || buf[b - 1] == '\n')) b--;
    if (b > a + 1 && buf[a] == '[' && buf[b - 1] == ']') {
        a++;
        b--;
        if (b > a) { /* non-empty element list */
            if (!*first) buf_append(out, olen, ocap, ",", 1);
            if (buf_append(out, olen, ocap, buf + a, b - a)) { appended = 1; *first = 0; }
        }
    }
    free(buf);
    remove(path); /* claimed: this instance owns the recovered buffers now */
    return appended;
}

/* Scan the home directory for .sked-recovery-<pid>.json files and claim
 * the orphaned ones. Returns the number of LIVE foreign owners skipped. */
static int recovery_scan_and_claim(char **out, size_t *olen, size_t *ocap, int *first) {
    char home[PATH_MAX * 3];
    int skipped = 0;
    if (!recovery_home_dir(home, sizeof home)) return 0;
#ifdef _WIN32
    {
        wchar_t whome[PATH_MAX * 3], pattern[PATH_MAX * 3];
        WIN32_FIND_DATAW fd;
        HANDLE h;
        if (MultiByteToWideChar(CP_UTF8, 0, home, -1, whome, PATH_MAX * 3) <= 0) return 0;
        _snwprintf(pattern, PATH_MAX * 3, L"%ls\\.sked-recovery-*.json", whome);
        h = FindFirstFileW(pattern, &fd);
        if (h == INVALID_HANDLE_VALUE) return 0;
        do {
            char name8[PATH_MAX * 3], full[PATH_MAX * 6];
            long pid = 0;
            if (WideCharToMultiByte(CP_UTF8, 0, fd.cFileName, -1, name8, (int)sizeof name8, NULL, NULL) <= 0) continue;
            if (sscanf(name8, ".sked-recovery-%ld.json", &pid) != 1) continue;
            if (pid != own_pid() && pid_is_alive(pid)) { skipped++; continue; }
            snprintf(full, sizeof full, "%s\\%s", home, name8);
            claim_file(full, out, olen, ocap, first);
        } while (FindNextFileW(h, &fd));
        FindClose(h);
    }
#else
    {
        DIR *d = opendir(home);
        struct dirent *ent;
        if (!d) return 0;
        while ((ent = readdir(d)) != NULL) {
            long pid = 0;
            char full[PATH_MAX * 6];
            if (sscanf(ent->d_name, ".sked-recovery-%ld.json", &pid) != 1) continue;
            if (pid != own_pid() && pid_is_alive(pid)) { skipped++; continue; }
            snprintf(full, sizeof full, "%s/%s", home, ent->d_name);
            claim_file(full, out, olen, ocap, first);
        }
        closedir(d);
    }
#endif
    return skipped;
}

static void cb_recovery_store(webui_event_t *e) {
    const char *json = webui_get_string_at(e, 0);
    char path[PATH_MAX * 4];
    recovery_own_path(path, sizeof path);
    if (!json || !*json || strcmp(json, "null") == 0) {
        remove(path); /* nothing unsaved: no recovery file for this instance */
    } else {
        FILE *f = fopen_utf8(path, "wb");
        if (!f) { webui_return_string(e, "{\"ok\":false}"); return; }
        fwrite(json, 1, strlen(json), f);
        fclose(f);
    }
    webui_return_string(e, "{\"ok\":true}");
}

/* recovery_claim() -> {"tabs":[...],"skipped":N}: takes ownership of every
 * orphaned recovery file and returns their unsaved buffers merged together;
 * files owned by other running Sked instances are counted in skipped and
 * left untouched. Claimed files are deleted — the caller (this instance)
 * becomes the buffers' owner. */
static void cb_recovery_claim(webui_event_t *e) {
    size_t olen = 0, ocap = 0;
    char *out = NULL;
    int first = 1;
    int skipped;
    char *result;
    buf_append(&out, &olen, &ocap, "[", 1);
    skipped = recovery_scan_and_claim(&out, &olen, &ocap, &first);
    buf_append(&out, &olen, &ocap, "]", 1);
    if (!out) { webui_return_string(e, "{\"tabs\":[],\"skipped\":0}"); return; }
    result = (char *)malloc(olen + 64);
    if (!result) { free(out); webui_return_string(e, "{\"tabs\":[],\"skipped\":0}"); return; }
    sprintf(result, "{\"tabs\":%s,\"skipped\":%d}", out, skipped);
    webui_return_string(e, result);
    free(result);
    free(out);
}

/* ---------------- external selection commands: run <command> ----------------
 * The command line arrives with ${COL} and ${ARGS} already substituted by
 * the UI; this binding replaces ${IN} and ${OUT} with full paths of
 * temporary files. ${IN} receives the selection (UTF-8, internal \n line
 * ends); the command runs via system() with the sked executable's own
 * directory as the current directory (a cd prefix inside the shell
 * command, so the process cwd is never disturbed). ${OUT} is read back
 * and returned base64-encoded, bounded by the caller's size limit
 * (0 = unlimited). The UI validates UTF-8 and zero bytes. */

static void exe_dir_utf8(char *buf, size_t size) {
    buf[0] = '\0';
#ifdef _WIN32
    {
        wchar_t wbuf[PATH_MAX];
        DWORD n = GetModuleFileNameW(NULL, wbuf, PATH_MAX);
        if (n > 0 && n < PATH_MAX) {
            int u;
            while (n > 0 && wbuf[n - 1] != L'\\' && wbuf[n - 1] != L'/') n--;
            while (n > 0 && (wbuf[n - 1] == L'\\' || wbuf[n - 1] == L'/')) n--;
            u = WideCharToMultiByte(CP_UTF8, 0, wbuf, (int)n, buf, (int)size - 1, NULL, NULL);
            if (u > 0) buf[u] = '\0'; else buf[0] = '\0';
        }
    }
#elif defined(__linux__)
    {
        char exe[PATH_MAX];
        ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
        if (n > 0 && (size_t)n < sizeof exe) {
            while (n > 0 && exe[n - 1] != '/') n--;
            while (n > 0 && exe[n - 1] == '/') n--;
            exe[n] = '\0';
            snprintf(buf, size, "%s", exe);
        }
    }
#endif
}

static void temp_dir_utf8(char *buf, size_t size) {
#ifdef _WIN32
    {
        wchar_t wtmp[PATH_MAX];
        char tmp[PATH_MAX * 3];
        DWORD n = GetTempPathW(PATH_MAX, wtmp);
        if (n > 0 && n < PATH_MAX &&
            WideCharToMultiByte(CP_UTF8, 0, wtmp, -1, tmp, (int)sizeof tmp, NULL, NULL) > 0) {
            size_t l = strlen(tmp);
            while (l > 0 && (tmp[l - 1] == '\\' || tmp[l - 1] == '/')) tmp[--l] = '\0';
            snprintf(buf, size, "%s", tmp);
            return;
        }
    }
    snprintf(buf, size, ".");
#else
    {
        const char *t = getenv("TMPDIR");
        snprintf(buf, size, "%s", (t && *t) ? t : "/tmp");
    }
#endif
}

/* heap-allocated copy of s with every needle replaced by repl; NULL on OOM */
static char *replace_all(const char *s, const char *needle, const char *repl) {
    size_t nlen = strlen(needle), rlen = strlen(repl);
    size_t cap = strlen(s) + 256, len = 0;
    char *out = (char *)malloc(cap);
    if (!out) return NULL;
    while (*s) {
        const char *hit = strstr(s, needle);
        size_t chunk = hit ? (size_t)(hit - s) : strlen(s);
        if (len + chunk + rlen + 1 > cap) {
            char *nb;
            cap = (len + chunk + rlen + 256) * 2;
            nb = (char *)realloc(out, cap);
            if (!nb) { free(out); return NULL; }
            out = nb;
        }
        memcpy(out + len, s, chunk);
        len += chunk;
        s += chunk;
        if (hit) {
            memcpy(out + len, repl, rlen);
            len += rlen;
            s += nlen;
        }
    }
    out[len] = '\0';
    return out;
}

#ifdef _WIN32
/* Run a command line through cmd.exe with _wsystem() semantics, but
 * without opening a console window: the plain system() call makes Windows
 * flash up a new console for the child, because Sked itself is a GUI
 * process with no console to inherit. The child is started with
 * CREATE_NO_WINDOW (and SW_HIDE for good measure) and we wait for it;
 * the return value is the child's exit code, or -1 if it could not run.
 * The /d /s /c quoting rule mirrors what _wsystem() does internally:
 * with /s, cmd strips the outer double quotes and runs the rest verbatim,
 * so embedded quotes in the user's command line survive untouched. */
static int win_system_hidden(const wchar_t *wcmd) {
    static const wchar_t mid[] = L"\" /d /s /c \"";
    static const wchar_t def_shell[] = L"cmd.exe";
    wchar_t comspec[MAX_PATH + 16];
    wchar_t *full, *p;
    size_t cs, cm, cw;
    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    DWORD code = (DWORD)-1;
    DWORD r = GetEnvironmentVariableW(L"ComSpec", comspec,
                                      (DWORD)(sizeof comspec / sizeof comspec[0]));
    /* r == 0: not set; r >= capacity: truncated (contents undefined) */
    if (r == 0 || r >= sizeof comspec / sizeof comspec[0]) {
        memcpy(comspec, def_shell, sizeof def_shell);
    }
    cs = wcslen(comspec);
    cm = wcslen(mid);
    cw = wcslen(wcmd);
    full = (wchar_t *)malloc((1 + cs + cm + cw + 2) * sizeof(wchar_t));
    if (!full) return -1;
    p = full;
    *p++ = L'"';
    memcpy(p, comspec, cs * sizeof(wchar_t)); p += cs;
    memcpy(p, mid, cm * sizeof(wchar_t)); p += cm;
    memcpy(p, wcmd, cw * sizeof(wchar_t)); p += cw;
    *p++ = L'"';
    *p = L'\0';
    ZeroMemory(&si, sizeof si);
    si.cb = sizeof si;
    si.dwFlags = STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    ZeroMemory(&pi, sizeof pi);
    if (CreateProcessW(NULL, full, NULL, NULL, FALSE, CREATE_NO_WINDOW,
                       NULL, NULL, &si, &pi)) {
        WaitForSingleObject(pi.hProcess, INFINITE);
        if (GetExitCodeProcess(pi.hProcess, &code) && code > 0x7FFFFFFFul)
            code = (DWORD)-1;
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
    } else {
        code = (DWORD)-1;
    }
    free(full);
    return (int)code;
}
#endif

static void cb_run_filter(webui_event_t *e) {
    const char *cmdline = webui_get_string_at(e, 0);
    const char *input = webui_get_string_at(e, 1);
    const char *limit_s = webui_get_string_at(e, 2);
    long limit = (limit_s && *limit_s) ? atol(limit_s) : 0; /* 0 = unlimited */
    char tdir[PATH_MAX * 3], exe_dir[PATH_MAX * 3];
    char in_path[PATH_MAX * 4], out_path[PATH_MAX * 4];
    char *with_in = NULL, *with_out = NULL, *full = NULL;
    FILE *f;
    int status, code;
    static unsigned seq = 0;

    if (!cmdline || !*cmdline || !input) {
        webui_return_string(e, "{\"ok\":false,\"error\":\"bad request\"}");
        return;
    }
    if (!strstr(cmdline, "${IN}") || !strstr(cmdline, "${OUT}")) {
        webui_return_string(e, "{\"ok\":false,\"error\":\"the command must contain ${IN} and ${OUT}\"}");
        return;
    }
    temp_dir_utf8(tdir, sizeof tdir);
    seq++;
#ifdef _WIN32
    snprintf(in_path, sizeof in_path, "%s\\sked-in-%ld-%u.tmp", tdir, own_pid(), seq);
    snprintf(out_path, sizeof out_path, "%s\\sked-out-%ld-%u.tmp", tdir, own_pid(), seq);
#else
    snprintf(in_path, sizeof in_path, "%s/sked-in-%ld-%u.tmp", tdir, own_pid(), seq);
    snprintf(out_path, sizeof out_path, "%s/sked-out-%ld-%u.tmp", tdir, own_pid(), seq);
#endif
    f = fopen_utf8(in_path, "wb");
    if (!f) { webui_return_string(e, "{\"ok\":false,\"error\":\"cannot create the temporary input file\"}"); return; }
    fwrite(input, 1, strlen(input), f);
    fclose(f);

    with_in = replace_all(cmdline, "${IN}", in_path);
    with_out = with_in ? replace_all(with_in, "${OUT}", out_path) : NULL;
    if (!with_out) {
        free(with_in);
        remove(in_path);
        webui_return_string(e, "{\"ok\":false,\"error\":\"out of memory\"}");
        return;
    }
    free(with_in);
    exe_dir_utf8(exe_dir, sizeof exe_dir);
    if (exe_dir[0]) {
        size_t flen = strlen(with_out) + strlen(exe_dir) + 32;
        full = (char *)malloc(flen);
        if (full) {
#ifdef _WIN32
            snprintf(full, flen, "cd /d \"%s\" && %s", exe_dir, with_out);
#else
            snprintf(full, flen, "cd \"%s\" && %s", exe_dir, with_out);
#endif
        }
    }
    if (!full) full = with_out; /* fall back to running without the cd prefix */
#ifdef _WIN32
    {
        wchar_t *wfull = NULL;
        int wn = MultiByteToWideChar(CP_UTF8, 0, full, -1, NULL, 0);
        if (wn > 0) wfull = (wchar_t *)malloc((size_t)wn * sizeof(wchar_t));
        if (wfull) {
            MultiByteToWideChar(CP_UTF8, 0, full, -1, wfull, wn);
            status = win_system_hidden(wfull);
            free(wfull);
        } else {
            status = -1;
        }
        code = status;
    }
#else
    status = system(full);
    code = (status >= 0 && WIFEXITED(status)) ? WEXITSTATUS(status) : -1;
#endif
    if (full != with_out) free(full);
    free(with_out);

    /* read the output file back, bounded by the caller's limit */
    f = fopen_utf8(out_path, "rb");
    if (!f) {
        char resp[128];
        snprintf(resp, sizeof resp, "{\"ok\":true,\"code\":%d,\"data\":null}", code);
        remove(in_path);
        webui_return_string(e, resp);
        return;
    }
    {
        long size;
        unsigned char *data;
        char *b64, *esc, *json;
        size_t json_len;
        fseek(f, 0, SEEK_END);
        size = ftell(f);
        fseek(f, 0, SEEK_SET);
        if (size < 0) size = 0;
        if (limit > 0 && size > limit) {
            char resp[160];
            fclose(f);
            remove(in_path);
            remove(out_path);
            snprintf(resp, sizeof resp,
                     "{\"ok\":false,\"error\":\"output too large\",\"size\":%ld}", size);
            webui_return_string(e, resp);
            return;
        }
        data = (unsigned char *)malloc((size_t)size + 1);
        if (!data) {
            fclose(f);
            remove(in_path);
            remove(out_path);
            webui_return_string(e, "{\"ok\":false,\"error\":\"out of memory\"}");
            return;
        }
        if (size > 0 && fread(data, 1, (size_t)size, f) != (size_t)size) size = 0;
        fclose(f);
        b64 = base64_encode(data, (size_t)size);
        free(data);
        remove(in_path);
        remove(out_path);
        if (!b64) { webui_return_string(e, "{\"ok\":false,\"error\":\"out of memory\"}"); return; }
        esc = json_escape(b64);
        free(b64);
        if (!esc) { webui_return_string(e, "{\"ok\":false,\"error\":\"out of memory\"}"); return; }
        json_len = strlen(esc) + 64;
        json = (char *)malloc(json_len);
        if (!json) { free(esc); webui_return_string(e, "{\"ok\":false,\"error\":\"out of memory\"}"); return; }
        snprintf(json, json_len, "{\"ok\":true,\"code\":%d,\"data\":\"%s\"}", code, esc);
        webui_return_string(e, json);
        free(esc);
        free(json);
    }
}

static void cb_set_setting(webui_event_t *e) {
    const char *key = webui_get_string_at(e, 0);
    const char *value = webui_get_string_at(e, 1);
    if (key && *key && value) config_set(key, value);
    webui_return_string(e, "{\"ok\":true}");
}

/* ---------------- native file dialogs ---------------- */

#ifdef _WIN32
/* The UI speaks UTF-8; the dialog API speaks UTF-16. These two helpers are
 * the conversion at that boundary (see utf8file.h for the file I/O side). */
static int utf8_to_wide(const char *in, wchar_t *out, int outn) {
    if (!in) return 0;
    return MultiByteToWideChar(CP_UTF8, 0, in, -1, out, outn) > 0;
}
static int wide_to_utf8(const wchar_t *in, char *out, int outn) {
    if (!in) return 0;
    return WideCharToMultiByte(CP_UTF8, 0, in, -1, out, outn, NULL, NULL) > 0;
}

static void cb_open_dialog(webui_event_t *e) {
    const char *title = webui_get_string_at(e, 0);
    wchar_t file[PATH_MAX];
    char utf8[PATH_MAX * 3];
    OPENFILENAMEW ofn;
    file[0] = L'\0';
    memset(&ofn, 0, sizeof ofn);
    ofn.lStructSize = sizeof ofn;
    ofn.lpstrFile = file;
    ofn.nMaxFile = PATH_MAX;
    ofn.lpstrFilter = L"All Files\0*.*\0Scheme\0*.scm;*.ss;*.sch\0Text\0*.txt\0";
    /* OFN_NOCHANGEDIR: without it the dialog changes the process CWD to
     * the opened file's directory, which would break the relative-path
     * discovery of grammars/ and themes/ */
    ofn.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
    ofn.hwndOwner = find_owner_window(title);
    if (GetOpenFileNameW(&ofn) && wide_to_utf8(file, utf8, (int)sizeof utf8))
        webui_return_string(e, utf8);
    else
        webui_return_string(e, "");
}

static void cb_save_dialog(webui_event_t *e) {
    const char *suggested = webui_get_string_at(e, 0);
    const char *title = webui_get_string_at(e, 1);
    wchar_t file[PATH_MAX];
    char utf8[PATH_MAX * 3];
    OPENFILENAMEW ofn;
    file[0] = L'\0';
    memset(&ofn, 0, sizeof ofn);
    ofn.lStructSize = sizeof ofn;
    ofn.lpstrFile = file;
    ofn.nMaxFile = PATH_MAX;
    ofn.lpstrFilter = L"All Files\0*.*\0";
    ofn.lpstrDefExt = L"txt";
    ofn.Flags = OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
    ofn.hwndOwner = find_owner_window(title);
    if (suggested && *suggested) utf8_to_wide(suggested, file, PATH_MAX);
    if (GetSaveFileNameW(&ofn) && wide_to_utf8(file, utf8, (int)sizeof utf8))
        webui_return_string(e, utf8);
    else
        webui_return_string(e, "");
}
#elif defined(__APPLE__)
/* macOS: osascript native dialogs */
static void run_capture(const char *cmd, char *out, size_t outsz) {
    FILE *p = popen(cmd, "r");
    size_t n;
    out[0] = '\0';
    if (!p) return;
    n = fread(out, 1, outsz - 1, p);
    out[n] = '\0';
    pclose(p);
    while (n > 0 && (out[n - 1] == '\n' || out[n - 1] == '\r')) out[--n] = '\0';
}

static void cb_open_dialog(webui_event_t *e) {
    char out[PATH_MAX];
    run_capture("osascript -e 'POSIX path of (choose file)' 2>/dev/null", out, sizeof out);
    webui_return_string(e, out);
}

static void cb_save_dialog(webui_event_t *e) {
    const char *suggested = webui_get_string_at(e, 0);
    char cmd[PATH_MAX + 256], out[PATH_MAX];
    snprintf(cmd, sizeof cmd,
             "osascript -e 'POSIX path of (choose file name with prompt \"Save As\" default name \"%s\")' 2>/dev/null",
             suggested && *suggested ? suggested : "untitled.txt");
    run_capture(cmd, out, sizeof out);
    webui_return_string(e, out);
}
#else
/* Linux/BSD: zenity or kdialog if present, else "" (JS falls back to a prompt) */
static void run_capture(const char *cmd, char *out, size_t outsz) {
    FILE *p = popen(cmd, "r");
    size_t n;
    out[0] = '\0';
    if (!p) return;
    n = fread(out, 1, outsz - 1, p);
    out[n] = '\0';
    pclose(p);
    while (n > 0 && (out[n - 1] == '\n' || out[n - 1] == '\r')) out[--n] = '\0';
}

static void cb_open_dialog(webui_event_t *e) {
    char out[PATH_MAX];
    run_capture("zenity --file-selection 2>/dev/null || kdialog --getopenfilename \"$HOME\" 2>/dev/null", out, sizeof out);
    webui_return_string(e, out);
}

static void cb_save_dialog(webui_event_t *e) {
    const char *suggested = webui_get_string_at(e, 0);
    char cmd[PATH_MAX + 256], out[PATH_MAX];
    snprintf(cmd, sizeof cmd,
             "zenity --file-selection --save --confirm-overwrite --filename=\"%s\" 2>/dev/null"
             " || kdialog --getsavefilename \"$HOME/%s\" 2>/dev/null",
             suggested && *suggested ? suggested : "untitled.txt",
             suggested && *suggested ? suggested : "untitled.txt");
    run_capture(cmd, out, sizeof out);
    webui_return_string(e, out);
}
#endif

static void cb_startup_files(webui_event_t *e) {
    char *out;
    size_t cap = 1024, used = 1;
    int i;
    out = (char *)malloc(cap);
    if (!out) { webui_return_string(e, "[]"); return; }
    out[0] = '[';
    for (i = 1; i < g_argc; i++) {
        char *esc;
        size_t elen;
        if (!g_argv[i]) continue;
        esc = json_escape(g_argv[i]);
        if (!esc) continue;
        elen = strlen(esc);
        while (used + elen + 4 > cap) { cap *= 2; out = (char *)realloc(out, cap); }
        if (used > 1) out[used++] = ',';
        out[used++] = '"';
        memcpy(out + used, esc, elen); used += elen;
        out[used++] = '"';
        free(esc);
    }
    out[used++] = ']';
    out[used] = '\0';
    webui_return_string(e, out);
    free(out);
}

/* ---------------- main ---------------- */

int main(int argc, char **argv) {
    size_t win;
    g_argc = argc;
    g_argv = argv;
#ifdef _WIN32
    utf8_argv_init(); /* replace ANSI argv with UTF-8 argv */
#endif

#ifdef _WIN32
    enable_dpi_awareness(); /* crisp native file dialogs on scaled displays */
#endif

    win = webui_new_window();
    webui_set_size(win, 900, 650);
    /* (webui_set_minimum_size exists only in WebUI >= 2.5; skipped so this
       builds against the stable 2.4.2 release) */

    /* Optional: pin the HTTP port (useful for headless or remote use):
         SKED_PORT=9090 ./sked */
    {
        const char *port = getenv("SKED_PORT");
        if (port && *port) {
            webui_set_port(win, (size_t)atoi(port));
            /* In headless/remote mode no browser window may ever connect;
               don't let webui_wait() give up after the default 30s. */
            webui_set_timeout(0);
        }
    }

    webui_bind(win, "read_file", cb_read_file);
    webui_bind(win, "write_file", cb_write_file);
    webui_bind(win, "list_dir", cb_list_dir);
    webui_bind(win, "open_dialog", cb_open_dialog);
    webui_bind(win, "save_dialog", cb_save_dialog);
    webui_bind(win, "startup_files", cb_startup_files);
    {
        char store[PATH_MAX], legacy[PATH_MAX];
        int had_config;
        config_store_path(store, sizeof store);
        had_config = config_init(store);
        if (!had_config) {
            /* first run with the config file: pull in the old MRU list and
               create ~/.skedrc with the default [selection] commands */
            legacy_recent_path(legacy, sizeof legacy);
            if (legacy[0]) config_import_recent_file(legacy);
            config_defaults_first_run();
        }
    }
    webui_bind(win, "recent_files", cb_recent_files);
    webui_bind(win, "recent_touch", cb_recent_touch);
    webui_bind(win, "recent_remove", cb_recent_remove);
    webui_bind(win, "recent_clear", cb_recent_clear);
    webui_bind(win, "get_config", cb_get_config);
    webui_bind(win, "set_setting", cb_set_setting);
    webui_bind(win, "recovery_store", cb_recovery_store);
    webui_bind(win, "recovery_claim", cb_recovery_claim);
    webui_bind(win, "run_filter", cb_run_filter);

    /* Served from the current working directory (the repository root):
       the UI page is ui/index.html; grammars/ and themes/ (the extension
       mechanism) are one level up, reachable via relative URLs. */
    webui_show(win, "ui/index.html");
    webui_wait();
    webui_clean();
    return 0;
}
