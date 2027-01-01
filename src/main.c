/*
 * main.c — C99 + WebUI shell for the Sked editor.
 *
 * Deliberately minimal: all editing state lives in JavaScript.
 * This file only provides native file operations as WebUI bindings:
 *   read_file(path, most)      -> {"ok":true,"stamp":"...","size":N,"data":"<base64>"}
 *                                 (only the start of a file larger than most bytes)
 *   write_file(path, base64)   -> {"ok":true,"stamp":"..."}
 *   file_stamp(path)           -> stamp, "" (no such file) or "?" (can't tell)
 * (a stamp is the size and time of a file: it differs once the file changed)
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
 *   move_out(json)             -> {"ok":true}  (a tab goes to a new Sked, see below)
 *   move_state(give_up)        -> "waiting", "moved" or "failed"
 *   moved_claim()              -> what move_out got, "" (normal start), "null" (gone)
 *   moved_done()               -> "true"/"false": the tab is ours now / not any more
 *   ui_ready(title)            -> ""  (the page is complete: show the window)
 *   read_clipboard()           -> {"ok":true,"text":"..."}  (text is "" if there is none)
 *   drag_entered(title)        -> ""  (files are dragged over the page: catch them; Windows)
 *                                 a drop calls skedDropped(["path",...]) in the page
 *   show_in_folder(path)       -> "ok", "gone" (no such file) or "failed"
 *   open_in_browser(path)      -> the same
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
 * (vendor/webui/, a slightly patched snapshot of WebUI 2.4.2, MIT), so
 * both builds work fully offline.
 *
 * Sked is served from the folder its program is in, wherever it is started
 * from: the UI lives in ui/ there, next to the grammars/ and themes/ extension
 * folders. In the repository, that is the root. The current directory matters
 * only for relative names among the files to open: sked [files...]
 * sked --pick-engine asks in the terminal which browser shows Sked from now on.
 */
#ifdef _MSC_VER
#define _CRT_SECURE_NO_WARNINGS /* fopen/sprintf/... are fine C99 here */
#endif
#if !defined(_WIN32) && !defined(_XOPEN_SOURCE)
#define _XOPEN_SOURCE 700 /* POSIX 2008 and realpath under -std=c99 */
#endif
#if defined(__APPLE__) && !defined(_DARWIN_C_SOURCE)
#define _DARWIN_C_SOURCE /* webui.h includes sys/sysctl.h, which needs u_int and others that plain POSIX hides */
#endif

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <stdbool.h>
#include <time.h>

#include "webui.h"
#include "config.h"
#include "utf8file.h"

#ifdef _WIN32
#include <windows.h>
#include <commdlg.h>
#include <shellapi.h> /* CommandLineToArgvW */
#include <shlobj.h> /* ITaskbarList */
#include <shlwapi.h> /* AssocQueryStringW */
#include <exdisp.h> /* IShellWindows: the open folder windows */
#include <servprov.h>
#include <wchar.h>
#include <process.h> /* _getpid: per-instance recovery file names */
#else
#include <dirent.h>
#include <sys/stat.h>
#include <sys/wait.h> /* WIFEXITED/WEXITSTATUS around system() */
#include <unistd.h> /* readlink: locate our own executable */
#include <signal.h>
#include <errno.h>
#include <fcntl.h> /* open: /dev/null as stdin of run commands */
#include <time.h> /* clock_gettime/nanosleep: run command timeout */
#include <limits.h> /* PATH_MAX, for realpath */
#ifdef __APPLE__
#include <mach-o/dyld.h> /* _NSGetExecutablePath */
#endif
#endif

#ifndef PATH_MAX
#define PATH_MAX 4096
#endif

static size_t g_win = 0; /* the window, as WebUI knows it */
static int g_argc = 0;
static char **g_argv = NULL;
static const char *g_moved = NULL; /* started for a tab of another Sked: its file */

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

/* While a page loads, the browser shows its own icon and changing titles. So
 * the window is opened outside of the screen (webui_set_start_offscreen), and
 * a thread moves it into place when the UI calls ui_ready(), or after
 * SHOW_MAX_MS. Until then it is owned by a hidden window of ours, because owned
 * windows get no taskbar button. Hiding the window or making it transparent
 * instead does not work: the browser is too busy to react until the window has
 * been visible for a moment, and Windows animates its opening with a picture
 * of it that stays visible even longer.
 * A window that touches no screen gets no title bar and borders from the
 * browser, so as soon as it exists it is moved up until it does, by one pixel.
 * The thread also puts Sked's icon on the window, and again whenever the
 * browser changes it. After ICON_KEEP_MS the browser is left alone: the
 * page's own icon is the same picture (see ui/index.html). */
#define ICON_FIND_MS 60000 /* how long to wait for the window... */
#define SHOW_MIN_MS  350   /* ...to keep it outside: the opening animation... */
#define SHOW_MAX_MS  10000 /* ...and if the UI never calls... */
#define ICON_KEEP_MS 30000 /* ...and to watch its icon: the browser settles by then */

static HANDLE g_ui_ready = NULL; /* event: set by ui_ready() */
static wchar_t g_ui_title[512];  /* the title the window is about to get */

struct icon_search {
    HWND known[64]; /* windows of other running Skeds */
    int known_count;
    int collect;    /* 1: fill known, 0: find the new one */
    HWND result;
};

static BOOL CALLBACK icon_search_cb(HWND hwnd, LPARAM lp) {
    static const wchar_t cls[] = L"Chrome_WidgetWin_"; /* all Chromium-based browsers */
    static const wchar_t tail[] = L"\x2014 Sked"; /* document.title, see updateTitle() in app.js */
    struct icon_search *is = (struct icon_search *)lp;
    wchar_t buf[600];
    size_t n;
    int i;
    /* (not only visible windows: the icon had better be there first) */
    if (!GetClassNameW(hwnd, buf, 600) || wcsncmp(buf, cls, wcslen(cls)) != 0) return TRUE;
    n = (size_t)GetWindowTextW(hwnd, buf, 600);
    /* before the page has a title, the window is named after its address */
    if (!wcsstr(buf, L"_/ui%2Findex.html") && wcscmp(buf, L"Sked") != 0 &&
        (n < wcslen(tail) || wcscmp(buf + n - wcslen(tail), tail) != 0)) return TRUE;
    if (is->collect) {
        if (is->known_count < 64) is->known[is->known_count++] = hwnd;
        return TRUE;
    }
    for (i = 0; i < is->known_count; i++) if (is->known[i] == hwnd) return TRUE;
    is->result = hwnd;
    return FALSE;
}

/* which: ICON_SMALL (0) or ICON_BIG (1); the icon itself comes from sked.rc */
static HICON load_sked_icon(int which) {
    return (HICON)LoadImageW(GetModuleHandleW(NULL), MAKEINTRESOURCEW(1), IMAGE_ICON,
        GetSystemMetrics(which == ICON_BIG ? SM_CXICON : SM_CXSMICON),
        GetSystemMetrics(which == ICON_BIG ? SM_CYICON : SM_CYSMICON), 0);
}

static BOOL CALLBACK lowest_screen_cb(HMONITOR mon, HDC dc, LPRECT rect, LPARAM lp) {
    RECT *low = (RECT *)lp;
    (void)mon; (void)dc;
    if (IsRectEmpty(low) || rect->bottom > low->bottom) *low = *rect;
    return TRUE;
}

/* SWP_FRAMECHANGED: the browser calculates title bar and borders anew, which it
 * does not do when a window is only moved. */
static void window_move(HWND hwnd, int x, int y) {
    SetWindowPos(hwnd, NULL, x, y, 0, 0,
                 SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
}

/* Let the window touch the last pixel of the lowest screen. */
static void window_touch_screen(HWND hwnd) {
    RECT low = {0, 0, 0, 0};
    EnumDisplayMonitors(NULL, NULL, lowest_screen_cb, (LPARAM)&low);
    if (!IsRectEmpty(&low)) window_move(hwnd, low.right - 1, low.bottom - 1);
}

/* Move the window to where browsers open it without a position. With a tab of
 * another Sked in it, it must not cover that one exactly. */
static void window_reveal(const struct icon_search *is) {
    HWND hwnd = is->result;
    HDC dc = GetDC(NULL);
    int gap = MulDiv(10, dc ? GetDeviceCaps(dc, LOGPIXELSX) : 96, 96);
    RECT area = {0, 0, 0, 0};
    ITaskbarList *bar = NULL;
    int active = GetForegroundWindow() == hwnd; /* else the user has moved on */
    int i, tries, step = GetSystemMetrics(SM_CYCAPTION) + GetSystemMetrics(SM_CYSIZEFRAME);
    if (dc) ReleaseDC(NULL, dc);
    SystemParametersInfoW(SPI_GETWORKAREA, 0, &area, 0);
    SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, 0);
    area.left += gap;
    area.top += gap;
    for (tries = 0; g_moved && tries < 10; tries++) {
        for (i = 0; i < is->known_count; i++) {
            RECT r;
            if (IsWindowVisible(is->known[i]) && GetWindowRect(is->known[i], &r) &&
                abs((int)(r.left - area.left)) < step / 2 && abs((int)(r.top - area.top)) < step / 2) break;
        }
        if (i == is->known_count) break;
        area.left += step;
        area.top += step;
    }
    window_move(hwnd, area.left, area.top);
    /* The taskbar does not notice by itself that the window has no owner any
     * more. (Hiding and showing the window would do, but then the page loses
     * the keyboard focus.) */
    if (SUCCEEDED(CoInitialize(NULL))) {
        if (SUCCEEDED(CoCreateInstance(&CLSID_TaskbarList, NULL, CLSCTX_INPROC_SERVER,
                                       &IID_ITaskbarList, (void **)&bar))) {
            if (SUCCEEDED(bar->lpVtbl->HrInit(bar))) {
                bar->lpVtbl->AddTab(bar, hwnd);
                if (active) bar->lpVtbl->ActivateTab(bar, hwnd);
            }
            bar->lpVtbl->Release(bar);
        }
        CoUninitialize();
    }
}

/* Sleep, but answer messages to the owner window; returns 1 if ev is set. */
static int wait_pumping(HANDLE ev, DWORD ms) {
    MSG msg;
    DWORD r = MsgWaitForMultipleObjects(ev ? 1 : 0, &ev, FALSE, ms, QS_ALLINPUT);
    while (PeekMessageW(&msg, NULL, 0, 0, PM_REMOVE)) DispatchMessageW(&msg);
    return ev && r == WAIT_OBJECT_0;
}

/* The browser puts a new page title on its window a little later. */
static void window_await_title(HWND hwnd) {
    wchar_t buf[512];
    int i;
    for (i = 0; i < 50 && g_ui_title[0]; i++) {
        if (GetWindowTextW(hwnd, buf, 512) && wcsncmp(buf, g_ui_title, wcslen(g_ui_title)) == 0) return;
        wait_pumping(NULL, 10);
    }
}

static DWORD WINAPI icon_thread(LPVOID arg) {
    struct icon_search *is = (struct icon_search *)arg;
    HICON icon[2], next[2];
    HWND owner = CreateWindowExW(0, L"STATIC", L"", WS_POPUP, 0, 0, 0, 0, NULL, NULL, NULL, NULL);
    int changes = 0, outside = 0, shown = 0, ready = 0;
    DWORD start = GetTickCount(), since = 0;
    icon[0] = icon[1] = NULL;
    next[0] = load_sked_icon(0);
    next[1] = load_sked_icon(1);
    while (!is->result && GetTickCount() - start < ICON_FIND_MS) {
        EnumWindows(icon_search_cb, (LPARAM)is);
        if (!is->result) wait_pumping(NULL, 5);
    }
    if (is->result && g_ui_ready) {
        /* at once: the browser is about to show it */
        if (owner) SetWindowLongPtrW(is->result, GWLP_HWNDPARENT, (LONG_PTR)owner);
        outside = 1;
    }
    start = GetTickCount();
    while (is->result && IsWindow(is->result) && GetTickCount() - start < ICON_KEEP_MS) {
        int i;
        for (i = 0; i < 2 && changes < 100; i++) {
            DWORD_PTR cur = 0;
            if (!SendMessageTimeoutW(is->result, WM_GETICON, (WPARAM)i, 0, SMTO_ABORTIFHUNG, 200, &cur)) continue;
            if ((HICON)cur == icon[i] && icon[i]) continue;
            /* a new copy every time: the browser may delete the icon it replaces */
            if (!next[i]) continue;
            icon[i] = next[i];
            SendMessageTimeoutW(is->result, WM_SETICON, (WPARAM)i, (LPARAM)icon[i], SMTO_ABORTIFHUNG, 200, &cur);
            next[i] = load_sked_icon(i);
            changes++;
        }
        if (!outside || ready) wait_pumping(NULL, 15);
        else ready = wait_pumping(g_ui_ready, 15);
        if (outside && !shown && IsWindowVisible(is->result)) {
            shown = 1;
            since = GetTickCount();
            window_touch_screen(is->result);
        }
        if (outside && ((ready && shown && GetTickCount() - since >= SHOW_MIN_MS) ||
                        GetTickCount() - start > SHOW_MAX_MS)) {
            window_await_title(is->result);
            window_reveal(is);
            outside = 0;
        }
    }
    if (owner) DestroyWindow(owner);
    free(is); /* the icons stay: the window may be using them */
    return 0;
}

/* Call before the window is opened. */
static void window_icon_init(size_t win) {
    struct icon_search *is = (struct icon_search *)calloc(1, sizeof *is);
    HANDLE thread;
    if (!is) return;
    is->collect = 1;
    EnumWindows(icon_search_cb, (LPARAM)is);
    is->collect = 0;
    g_ui_ready = CreateEventW(NULL, TRUE, FALSE, NULL);
    thread = CreateThread(NULL, 0, icon_thread, is, 0, NULL);
    if (!thread) { free(is); return; }
    CloseHandle(thread);
    if (g_ui_ready) webui_set_start_offscreen(win);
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

/* Make room for need bytes; returns 0 (buffer untouched) on out-of-memory. */
static int reserve(char **buf, size_t *cap, size_t need) {
    size_t ncap = *cap;
    char *nb;
    if (need <= ncap) return 1;
    while (ncap < need) ncap *= 2;
    nb = (char *)realloc(*buf, ncap);
    if (!nb) return 0;
    *buf = nb;
    *cap = ncap;
    return 1;
}

/* ---------------- bindings ---------------- */

#define STAMP_MAX 64

/* Size and modification time of a file as text; "" if there is no such file,
 * "?" if that cannot be found out (no access, network trouble). */
static void file_stamp(const char *path, char out[STAMP_MAX]) {
#ifdef _WIN32
    wchar_t wpath[UTF8FILE_PATH_MAX];
    WIN32_FILE_ATTRIBUTE_DATA a;
    strcpy(out, "?");
    if (!utf8file_widen(path, wpath)) return;
    if (GetFileAttributesExW(wpath, GetFileExInfoStandard, &a)) {
        snprintf(out, STAMP_MAX, "%lu.%lu-%lu.%lu",
                 (unsigned long)a.nFileSizeHigh, (unsigned long)a.nFileSizeLow,
                 (unsigned long)a.ftLastWriteTime.dwHighDateTime,
                 (unsigned long)a.ftLastWriteTime.dwLowDateTime);
    } else {
        DWORD err = GetLastError();
        if (err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND) out[0] = '\0';
    }
#else
    struct stat st;
    strcpy(out, "?");
    if (!path || !*path) return;
    if (stat(path, &st) == 0) {
#ifdef __APPLE__
        long ns = (long)st.st_mtimespec.tv_nsec;
#else
        long ns = (long)st.st_mtim.tv_nsec;
#endif
        snprintf(out, STAMP_MAX, "%lld-%lld.%ld", (long long)st.st_size, (long long)st.st_mtime, ns);
    } else if (errno == ENOENT || errno == ENOTDIR) {
        out[0] = '\0';
    }
#endif
}

static void cb_file_stamp(webui_event_t *e) {
    char stamp[STAMP_MAX];
    file_stamp(webui_get_string_at(e, 0), stamp);
    webui_return_string(e, stamp);
}

/* The size of an open file, which is at its start again then; -1 if unknown.
 * (long has 32 bits on Windows, too few for a file above 2 GB.) */
static long long open_file_size(FILE *f) {
    long long size;
#ifdef _WIN32
    if (_fseeki64(f, 0, SEEK_END) != 0) return -1;
    size = _ftelli64(f);
#else
    if (fseek(f, 0, SEEK_END) != 0) return -1;
    size = ftell(f);
#endif
    rewind(f);
    return size;
}

#define HEAD_SIZE 65536 /* what is read of a file that is too large, as in bridge.js */

static void cb_read_file(webui_event_t *e) {
    const char *path = webui_get_string_at(e, 0);
    const char *most_s = webui_get_string_at(e, 1);
    long long most = most_s && *most_s ? atoll(most_s) : 0; /* 0 = any size */
    char stamp[STAMP_MAX];
    FILE *f;
    long long size, whole;
    unsigned char *data;
    char *b64, *esc, *json;
    size_t json_len;

    if (!path || !*path) { webui_return_string(e, "{\"ok\":false}"); return; }
    file_stamp(path, stamp); /* first: a change while reading is noticed later */
    f = fopen_utf8(path, "rb");
    if (!f) { webui_return_string(e, "{\"ok\":false}"); return; }
    size = whole = open_file_size(f);
    if (size < 0) { fclose(f); webui_return_string(e, "{\"ok\":false}"); return; }
    if (most > 0 && size > most && size > HEAD_SIZE) size = HEAD_SIZE;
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
    json_len = strlen(esc) + STAMP_MAX + 80;
    json = (char *)malloc(json_len);
    if (!json) { free(esc); webui_return_string(e, "{\"ok\":false}"); return; }
    snprintf(json, json_len, "{\"ok\":true,\"stamp\":\"%s\",\"size\":%lld,\"data\":\"%s\"}", stamp, whole, esc);
    webui_return_string(e, json);
    free(esc);
    free(json);
}

static void cb_write_file(webui_event_t *e) {
    const char *path = webui_get_string_at(e, 0);
    const char *b64 = webui_get_string_at(e, 1);
    unsigned char *data = NULL;
    size_t len;
    int good;

    if (!path || !*path || !b64) { webui_return_string(e, "{\"ok\":false}"); return; }
    len = base64_decode(b64, &data);
    if (len == (size_t)-1) { webui_return_string(e, "{\"ok\":false}"); return; }
    good = write_file_safe(path, data, len);
    free(data);
    if (good) {
        char stamp[STAMP_MAX], json[STAMP_MAX + 32];
        file_stamp(path, stamp);
        snprintf(json, sizeof json, "{\"ok\":true,\"stamp\":\"%s\"}", stamp);
        webui_return_string(e, json);
    } else {
        webui_return_string(e, "{\"ok\":false}");
    }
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
                    if (!reserve(&out, &cap, used + elen + 4)) { free(esc); break; }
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
                if (!reserve(&out, &cap, used + elen + 4)) { free(esc); break; }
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
 * determined, fall back to the folder of the program. */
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

#ifndef _WIN32
/* The full path of our own program; 0 if that cannot be found out. */
static int own_path(char out[PATH_MAX]) {
#ifdef __APPLE__
    char raw[PATH_MAX];
    uint32_t size = sizeof raw;
    return _NSGetExecutablePath(raw, &size) == 0 && realpath(raw, out) != NULL;
#else
    ssize_t n = readlink("/proc/self/exe", out, PATH_MAX - 1);
    if (n <= 0) return 0;
    out[n] = '\0';
    return 1;
#endif
}
#endif

/* Path of a legacy sked-recent.txt next to the executable (previous
 * releases kept the MRU list there); "" when it cannot be determined. */
static void legacy_recent_path(char *buf, size_t size) {
    buf[0] = '\0';
    (void)size; /* not used on macOS */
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

static const char *engine_json(void); /* further down */

static void cb_get_config(webui_event_t *e) {
    config_reload_sections(); /* hand edits of all but settings and recent show up live */
    const char *engine = engine_json();
    char *settings = config_settings_json();
    char *recent = config_recent_json();
    char *extensions = config_extensions_json();
    char *selection = config_selection_json();
    char *characters = config_characters_json();
    char *path = json_escape(config_path());
    size_t len = (settings ? strlen(settings) : 2) + (recent ? strlen(recent) : 2) +
                 (extensions ? strlen(extensions) : 2) +
                 (selection ? strlen(selection) : 2) + (characters ? strlen(characters) : 2) +
                 (path ? strlen(path) : 0) + strlen(engine) + 100;
    char *json = (char *)malloc(len);
    if (!settings || !recent || !extensions || !selection || !characters || !path || !json) {
        free(settings); free(recent); free(extensions); free(selection); free(characters); free(path); free(json);
        webui_return_string(e, "{\"ok\":false}");
        return;
    }
    snprintf(json, len, "{\"ok\":true,\"path\":\"%s\",\"settings\":%s,\"recent\":%s,\"extensions\":%s,\"selection\":%s,\"characters\":%s%s}",
             path, settings, recent, extensions, selection, characters, engine);
    webui_return_string(e, json);
    free(settings); free(recent); free(extensions); free(selection); free(characters); free(path); free(json);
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
        if (h) { /* a process that has ended can be opened while anybody holds a handle */
            DWORD code = STILL_ACTIVE;
            GetExitCodeProcess(h, &code);
            CloseHandle(h);
            return code == STILL_ACTIVE;
        }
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

/* Does the text consist of exactly one complete JSON array? Checks strings
 * and bracket nesting, which is what a truncated or overwritten file gets
 * wrong; the UI does the full parse. */
static int json_array_complete(const char *s, size_t n) {
    size_t i;
    long depth = 0;
    int in_str = 0;
    if (n < 2 || s[0] != '[') return 0;
    for (i = 0; i < n; i++) {
        char c = s[i];
        if (c == '\0') return 0;
        if (in_str) {
            if (c == '\\') i++;
            else if (c == '"') in_str = 0;
        } else if (c == '"') in_str = 1;
        else if (c == '[' || c == '{') depth++;
        else if (c == ']' || c == '}') {
            if (--depth == 0) return i == n - 1 && c == ']';
        }
    }
    return 0;
}

#define RECOVERY_FILE_MAX (32L * 1024 * 1024)
#define RECOVERY_TOTAL_MAX ((size_t)48 * 1024 * 1024) /* WebUI caps a reply at 64 MB */

/* State of one claim: the merged array elements and the files they came
 * from. The files are deleted only once the merged data is safe in this
 * instance's own recovery file. */
typedef struct {
    char *out;
    size_t len, cap;
    int first;
    char **files;
    int nfiles;
    int skipped; /* owned by another running Sked */
    int kept;    /* unusable: set aside, not deleted */
} claim_t;

/* Set an unusable recovery file aside as <name>.damaged: it is not looked
 * at again, but its content can still be rescued by hand. */
static void claim_keep(claim_t *c, const char *path) {
    size_t n = strlen(path) + 16;
    char *to = (char *)malloc(n);
    if (to) {
        snprintf(to, n, "%s.damaged", path);
        if (rename_utf8(path, to) == 0) c->kept++;
        free(to);
    }
}

/* Reads one orphaned recovery file and appends the array ELEMENTS found in
 * its JSON array payload to the merged output. */
static void claim_file(claim_t *c, const char *path) {
    FILE *f = fopen_utf8(path, "rb");
    long n;
    char *buf, *name;
    char **files;
    size_t rd, a, b;
    if (!f) return;
    fseek(f, 0, SEEK_END);
    n = ftell(f);
    fseek(f, 0, SEEK_SET);
    if (n < 0) { fclose(f); return; }
    if (n == 0) { fclose(f); remove_utf8(path); return; }
    if (n > RECOVERY_FILE_MAX) { fclose(f); claim_keep(c, path); return; }
    if (c->len + (size_t)n > RECOVERY_TOTAL_MAX) { fclose(f); return; } /* next launch */
    buf = (char *)malloc((size_t)n + 1);
    if (!buf) { fclose(f); return; }
    rd = fread(buf, 1, (size_t)n, f);
    fclose(f);
    if (rd != (size_t)n) { free(buf); return; } /* read error: leave it alone */
    buf[rd] = 0;
    a = 0;
    while (buf[a] == ' ' || buf[a] == '\t' || buf[a] == '\r' || buf[a] == '\n') a++;
    b = rd;
    while (b > a && (buf[b - 1] == ' ' || buf[b - 1] == '\t' || buf[b - 1] == '\r' || buf[b - 1] == '\n')) b--;
    if (!json_array_complete(buf + a, b - a)) { free(buf); claim_keep(c, path); return; }
    /* the payload is a JSON array "[ ... ]"; splice its elements in */
    a++;
    b--;
    while (a < b && (buf[a] == ' ' || buf[a] == '\t' || buf[a] == '\r' || buf[a] == '\n')) a++;
    if (a == b) { free(buf); remove_utf8(path); return; } /* no buffers in it */
    name = (char *)malloc(strlen(path) + 1);
    files = name ? (char **)realloc(c->files, sizeof(char *) * (size_t)(c->nfiles + 1)) : NULL;
    if (files) {
        size_t mark = c->len;
        c->files = files;
        if ((c->first || buf_append(&c->out, &c->len, &c->cap, ",", 1)) &&
            buf_append(&c->out, &c->len, &c->cap, buf + a, b - a)) {
            c->first = 0;
            strcpy(name, path);
            c->files[c->nfiles++] = name;
            name = NULL;
        } else {
            c->len = mark;
        }
    }
    free(name);
    free(buf);
}

/* The pid in ".sked-<kind>-<pid>.json", or 0 for any other file name. */
static long sked_file_pid(const char *name, const char *kind) {
    char start[32], expect[64];
    long pid = 0;
    snprintf(start, sizeof start, ".sked-%s-", kind);
    if (strncmp(name, start, strlen(start)) != 0) return 0;
    if (sscanf(name + strlen(start), "%ld", &pid) != 1 || pid <= 0) return 0;
    snprintf(expect, sizeof expect, "%s%ld.json", start, pid);
    return strcmp(name, expect) == 0 ? pid : 0;
}
static long recovery_pid(const char *name) { return sked_file_pid(name, "recovery"); }

/* A tab on its way to another window whose sender is gone. Unsaved work in it
 * is in the sender's recovery file, too. */
static int moved_is_stale(const char *name) {
    long pid = sked_file_pid(name, "moved");
    return pid && !pid_is_alive(pid);
}

/* Scan the home directory for .sked-recovery-<pid>.json files and read
 * the orphaned ones; counts the live foreign owners in c->skipped. */
static void recovery_scan(claim_t *c) {
    char home[PATH_MAX * 3];
    if (!recovery_home_dir(home, sizeof home)) return;
#ifdef _WIN32
    {
        char pattern8[PATH_MAX * 4];
        wchar_t pattern[PATH_MAX * 3];
        WIN32_FIND_DATAW fd;
        HANDLE h;
        snprintf(pattern8, sizeof pattern8, "%s\\.sked-*.json", home);
        if (MultiByteToWideChar(CP_UTF8, 0, pattern8, -1, pattern, PATH_MAX * 3) <= 0) return;
        h = FindFirstFileW(pattern, &fd);
        if (h == INVALID_HANDLE_VALUE) return;
        do {
            char name8[PATH_MAX * 3], full[PATH_MAX * 6];
            long pid;
            if (WideCharToMultiByte(CP_UTF8, 0, fd.cFileName, -1, name8, (int)sizeof name8, NULL, NULL) <= 0) continue;
            snprintf(full, sizeof full, "%s\\%s", home, name8);
            if (moved_is_stale(name8)) { remove_utf8(full); continue; }
            pid = recovery_pid(name8);
            if (!pid) continue;
            if (pid != own_pid() && pid_is_alive(pid)) { c->skipped++; continue; }
            claim_file(c, full);
        } while (FindNextFileW(h, &fd));
        FindClose(h);
    }
#else
    {
        DIR *d = opendir(home);
        struct dirent *ent;
        if (!d) return;
        while ((ent = readdir(d)) != NULL) {
            char full[PATH_MAX * 6];
            long pid = recovery_pid(ent->d_name);
            snprintf(full, sizeof full, "%s/%s", home, ent->d_name);
            if (moved_is_stale(ent->d_name)) { remove_utf8(full); continue; }
            if (!pid) continue;
            if (pid != own_pid() && pid_is_alive(pid)) { c->skipped++; continue; }
            claim_file(c, full);
        }
        closedir(d);
    }
#endif
}

static void cb_recovery_store(webui_event_t *e) {
    const char *json = webui_get_string_at(e, 0);
    char path[PATH_MAX * 4];
    recovery_own_path(path, sizeof path);
    if (!json || !*json || strcmp(json, "null") == 0) {
        remove_utf8(path); /* nothing unsaved: no recovery file for this instance */
    } else if (!write_file_safe(path, json, strlen(json))) {
        webui_return_string(e, "{\"ok\":false}");
        return;
    }
    webui_return_string(e, "{\"ok\":true}");
}

/* recovery_claim() -> {"tabs":[...],"skipped":N,"kept":N}: takes ownership
 * of every orphaned recovery file and returns their unsaved buffers merged
 * together. Files owned by other running Sked instances are counted in
 * skipped and left untouched; unreadable ones are set aside and counted in
 * kept. The merged buffers are written to this instance's own recovery file
 * BEFORE the claimed files are deleted, so a crash in between loses nothing. */
static void cb_recovery_claim(webui_event_t *e) {
    claim_t c;
    char own[PATH_MAX * 4];
    char *result = NULL;
    int i;
    memset(&c, 0, sizeof c);
    c.first = 1;
    recovery_own_path(own, sizeof own);
    if (buf_append(&c.out, &c.len, &c.cap, "[", 1)) recovery_scan(&c);
    if (c.out && buf_append(&c.out, &c.len, &c.cap, "]", 1))
        result = (char *)malloc(c.len + 80);
    if (result) {
        snprintf(result, c.len + 80, "{\"tabs\":%s,\"skipped\":%d,\"kept\":%d}", c.out, c.skipped, c.kept);
        if (c.nfiles > 0 && write_file_safe(own, c.out, c.len)) {
            for (i = 0; i < c.nfiles; i++)
                if (strcmp(c.files[i], own) != 0) remove_utf8(c.files[i]);
        }
    }
    webui_return_string(e, result ? result : "{\"tabs\":[],\"skipped\":0,\"kept\":0}");
    for (i = 0; i < c.nfiles; i++) free(c.files[i]);
    free(c.files);
    free(c.out);
    free(result);
}

/* ---------------- moving a tab to a separate window ----------------
 * Every window is a Sked process of its own. move_out() writes the tab to
 * ~/.sked-moved-<pid>.json and starts "sked --moved <that file>". The new Sked
 * reads it, brings unsaved text into its own recovery file, and then deletes
 * the file: from that moment on the tab is its own, and the old window, which
 * waits for this, drops it. If the new one ends without that or takes too
 * long, the old one deletes the file and keeps the tab. Only one of them can
 * succeed in deleting it, so the tab is neither lost nor doubled. */

#ifdef _WIN32
static HANDLE g_move_child = NULL;
#else
static long g_move_child = 0;
#endif

static void moved_path(char *buf, size_t size) {
    char home[PATH_MAX * 3];
    if (!recovery_home_dir(home, sizeof home)) snprintf(home, sizeof home, ".");
#ifdef _WIN32
    snprintf(buf, size, "%s\\.sked-moved-%ld.json", home, own_pid());
#else
    snprintf(buf, size, "%s/.sked-moved-%ld.json", home, own_pid());
#endif
}

/* Deletes the file; 0 if somebody else has done so. A virus scanner may keep
 * it busy for a moment. */
static int moved_take(const char *path) {
    char stamp[STAMP_MAX];
    int i;
    for (i = 0; i < 40; i++) {
        if (remove_utf8(path) == 0) return 1;
        file_stamp(path, stamp);
        if (!stamp[0]) return 0;
#ifdef _WIN32
        Sleep(25);
#else
        { struct timespec nap; nap.tv_sec = 0; nap.tv_nsec = 25 * 1000 * 1000; nanosleep(&nap, NULL); }
#endif
    }
    return 0;
}

/* Start another Sked in the same directory; returns 0 on failure. */
static int move_start(const char *file) {
#ifdef _WIN32
    wchar_t exe[PATH_MAX], wfile[UTF8FILE_PATH_MAX];
    wchar_t *cmd;
    size_t size = PATH_MAX + UTF8FILE_PATH_MAX + 32;
    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    DWORD n = GetModuleFileNameW(NULL, exe, PATH_MAX);
    int good;
    if (n == 0 || n >= PATH_MAX || !utf8file_widen(file, wfile)) return 0;
    cmd = (wchar_t *)malloc(size * sizeof *cmd);
    if (!cmd) return 0;
    _snwprintf(cmd, size, L"\"%ls\" --moved \"%ls\"", exe, wfile);
    cmd[size - 1] = 0;
    memset(&si, 0, sizeof si);
    si.cb = sizeof si;
    good = CreateProcessW(exe, cmd, NULL, NULL, FALSE, 0, NULL, NULL, &si, &pi);
    free(cmd);
    if (!good) return 0;
    CloseHandle(pi.hThread);
    g_move_child = pi.hProcess;
    return 1;
#else
    /* The new Sked is started by a process in between that ends at once. As a
     * child of ours it would stay a zombie after its end until we end, too, and
     * look alive to the recovery of unsaved work. */
    char exe[PATH_MAX];
    int fd[2], status;
    long child = 0;
    pid_t pid;
    if (!own_path(exe)) snprintf(exe, sizeof exe, "%s", g_argv && g_argv[0] ? g_argv[0] : "");
    if (pipe(fd) != 0) return 0;
    pid = fork();
    if (pid == 0) {
        long grandchild;
        setsid(); /* Ctrl+C in the terminal ends the old Sked only */
        grandchild = (long)fork();
        if (grandchild == 0) {
            int i, null = open("/dev/null", O_RDONLY);
            if (null >= 0) dup2(null, 0);
            for (i = 3; i < 4096; i++) close(i); /* our sockets */
            execlp(exe, exe, "--moved", file, (char *)NULL);
            _exit(127);
        }
        if (write(fd[1], &grandchild, sizeof grandchild) < 0) _exit(1);
        _exit(0);
    }
    close(fd[1]);
    if (pid > 0) {
        if (read(fd[0], &child, sizeof child) != (ssize_t)sizeof child) child = 0;
        while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
    }
    close(fd[0]);
    g_move_child = child;
    return child > 0;
#endif
}

static int move_child_runs(void) {
#ifdef _WIN32
    return g_move_child && WaitForSingleObject(g_move_child, 0) == WAIT_TIMEOUT;
#else
    return pid_is_alive(g_move_child);
#endif
}

static void cb_move_out(webui_event_t *e) {
    const char *json = webui_get_string_at(e, 0);
    const char *port = getenv("SKED_PORT");
    char path[PATH_MAX * 4];
    int good = 0;
    moved_path(path, sizeof path);
    /* (with a fixed port there cannot be a second Sked) */
    if (json && *json && !(port && *port) && write_file_safe(path, json, strlen(json))) {
#ifdef _WIN32
        if (g_move_child) CloseHandle(g_move_child);
        g_move_child = NULL;
#endif
        good = move_start(path);
        if (!good) remove_utf8(path);
    }
    webui_return_string(e, good ? "{\"ok\":true}" : "{\"ok\":false}");
}

static void cb_move_state(webui_event_t *e) {
    const char *give_up = webui_get_string_at(e, 0);
    char path[PATH_MAX * 4], stamp[STAMP_MAX];
    int runs = move_child_runs(); /* first: it may delete the file and end */
    moved_path(path, sizeof path);
    file_stamp(path, stamp);
    if (!stamp[0]) webui_return_string(e, "moved");
    else if (runs && !(give_up && *give_up)) webui_return_string(e, "waiting");
    else if (moved_take(path)) webui_return_string(e, "failed");
    else {
        file_stamp(path, stamp);
        webui_return_string(e, stamp[0] ? "failed" : "moved");
    }
}

static void cb_moved_claim(webui_event_t *e) {
    FILE *f;
    char *text = NULL;
    long size;
    if (!g_moved) { webui_return_string(e, ""); return; }
    f = fopen_utf8(g_moved, "rb");
    if (f) {
        fseek(f, 0, SEEK_END);
        size = ftell(f);
        fseek(f, 0, SEEK_SET);
        if (size > 0) text = (char *)malloc((size_t)size + 1);
        if (text && fread(text, 1, (size_t)size, f) == (size_t)size) text[size] = '\0';
        else { free(text); text = NULL; }
        fclose(f);
    }
    webui_return_string(e, text ? text : "null");
    free(text);
}

static void cb_moved_done(webui_event_t *e) {
    webui_return_string(e, g_moved && moved_take(g_moved) ? "true" : "false");
}

/* sked --moved <file>; the file gets deleted, so it must be one of ours. */
static void moved_args(void) {
    const char *name, *p;
    if (g_argc != 3 || strcmp(g_argv[1], "--moved") != 0) return;
    for (name = p = g_argv[2]; *p; p++) if (*p == '/' || *p == '\\') name = p + 1;
    if (!sked_file_pid(name, "moved")) return;
    g_moved = g_argv[2];
    g_argc = 1;
}

/* ---------------- external selection commands: run <command> ----------------
 * The command line arrives with ${COL}, ${TAB}, ${MARGIN} and ${ARGS}
 * already substituted by the UI; this binding replaces ${IN} and ${OUT}
 * with full paths of temporary files. ${IN} receives the selection (UTF-8,
 * internal \n line ends); the command runs through the shell with the sked
 * executable's own directory as the current directory (a cd prefix inside the
 * shell command, so the process cwd is never disturbed) and is stopped, children
 * included, after the caller's timeout in seconds (0 = never). ${OUT} is
 * read back and returned base64-encoded, bounded by the caller's size limit
 * (0 = unlimited). The UI validates UTF-8 and zero bytes. */

#define RUN_FAILED (-1)
#define RUN_TIMEOUT (-2)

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
#else
    {
        char exe[PATH_MAX];
        if (own_path(exe)) {
            size_t n = strlen(exe);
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
            size_t l;
            if (strchr(tmp, ' ')) { /* prefer the 8.3 form: no quoting needed */
                wchar_t wshort[PATH_MAX];
                DWORD s = GetShortPathNameW(wtmp, wshort, PATH_MAX);
                char alt[PATH_MAX * 3];
                if (s > 0 && s < PATH_MAX &&
                    WideCharToMultiByte(CP_UTF8, 0, wshort, -1, alt, (int)sizeof alt, NULL, NULL) > 0)
                    memcpy(tmp, alt, strlen(alt) + 1);
            }
            l = strlen(tmp);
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

/* Characters that never need quoting in a shell command line. */
static int path_is_plain(const char *p) {
    for (; *p; p++) {
        unsigned char c = (unsigned char)*p;
        if (c >= 0x80 || (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') ||
            (c >= 'a' && c <= 'z') || strchr("/._-:+~", c)) continue;
#ifdef _WIN32
        if (c == '\\') continue;
#endif
        return 0;
    }
    return 1;
}

/* heap-allocated copy of the command line with ${IN} and ${OUT} replaced
 * by the paths; NULL on OOM. A path with spaces or shell characters is put
 * in quotes, unless the placeholder already stands inside quotes. */
static char *subst_paths(const char *s, const char *in_path, const char *out_path) {
    size_t cap = strlen(s) + 256, len = 0;
    char *out = (char *)malloc(cap);
    char quote = 0; /* the quote character we are inside of, or 0 */
    if (!out) return NULL;
    while (*s) {
        const char *path = NULL;
        if (strncmp(s, "${IN}", 5) == 0) { path = in_path; s += 5; }
        else if (strncmp(s, "${OUT}", 6) == 0) { path = out_path; s += 6; }
        if (path) {
            size_t plen = strlen(path);
            int q = !quote && !path_is_plain(path);
            if (!reserve(&out, &cap, len + plen + 3)) { free(out); return NULL; }
            if (q) out[len++] = '"';
            memcpy(out + len, path, plen);
            len += plen;
            if (q) out[len++] = '"';
            continue;
        }
        if (quote ? *s == quote : *s == '"') quote = quote ? 0 : *s;
#ifndef _WIN32
        else if (!quote && *s == '\'') quote = *s;
        else if (*s == '\\' && quote != '\'' && s[1]) { /* escaped character */
            if (!reserve(&out, &cap, len + 3)) { free(out); return NULL; }
            out[len++] = *s++;
        }
#endif
        if (!reserve(&out, &cap, len + 2)) { free(out); return NULL; }
        out[len++] = *s++;
    }
    out[len] = '\0';
    return out;
}

#ifdef _WIN32
/* Run a command line through cmd.exe with _wsystem() semantics, but
 * without opening a console window: the plain system() call makes Windows
 * flash up a new console for the child, because Sked itself is a GUI
 * process with no console to inherit. The child is started with
 * CREATE_NO_WINDOW (and SW_HIDE for good measure) and we wait for it, at
 * most timeout seconds (0 = forever). It runs inside a job object so that a
 * timeout stops everything the command started, not just cmd.exe.
 * Returns the child's exit code, RUN_FAILED or RUN_TIMEOUT.
 * The /d /s /c quoting rule mirrors what _wsystem() does internally:
 * with /s, cmd strips the outer double quotes and runs the rest verbatim,
 * so embedded quotes in the user's command line survive untouched. */
static int win_system_hidden(const wchar_t *wcmd, long timeout) {
    static const wchar_t mid[] = L"\" /d /s /c \"";
    static const wchar_t def_shell[] = L"cmd.exe";
    wchar_t comspec[MAX_PATH + 16];
    wchar_t *full, *p;
    size_t cs, cm, cw;
    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    HANDLE job;
    int result = RUN_FAILED;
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
    if (!full) return RUN_FAILED;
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
    job = CreateJobObjectW(NULL, NULL);
    if (CreateProcessW(NULL, full, NULL, NULL, FALSE, CREATE_NO_WINDOW | CREATE_SUSPENDED,
                       NULL, NULL, &si, &pi)) {
        DWORD code, wait = timeout > 0 ? (DWORD)timeout * 1000 : INFINITE;
        int in_job = job && AssignProcessToJobObject(job, pi.hProcess);
        ResumeThread(pi.hThread);
        if (WaitForSingleObject(pi.hProcess, wait) == WAIT_TIMEOUT) {
            if (in_job) TerminateJobObject(job, 1);
            else TerminateProcess(pi.hProcess, 1);
            WaitForSingleObject(pi.hProcess, 5000); /* let go of the files */
            result = RUN_TIMEOUT;
        } else if (GetExitCodeProcess(pi.hProcess, &code)) {
            /* crash codes (0xC0000005...) do not fit: report a plain failure */
            result = code > 0x7FFFFFFFul ? RUN_FAILED : (int)code;
        }
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
    }
    if (job) CloseHandle(job);
    free(full);
    return result;
}
#else
/* system() with a time limit in seconds (0 = none). The command gets its own
 * process group, so a timeout stops everything it started, and an empty
 * stdin, so it cannot wait for input. Returns the exit code, RUN_FAILED or
 * RUN_TIMEOUT. */
static int posix_system(const char *cmd, long timeout) {
    struct timespec start, now, nap;
    int status;
    pid_t r, pid = fork();
    if (pid < 0) return RUN_FAILED;
    if (pid == 0) {
        int fd = open("/dev/null", O_RDONLY);
        setpgid(0, 0);
        if (fd >= 0) dup2(fd, 0);
        execl("/bin/sh", "sh", "-c", cmd, (char *)NULL);
        _exit(127);
    }
    setpgid(pid, pid); /* also here: whoever comes first */
    clock_gettime(CLOCK_MONOTONIC, &start);
    nap.tv_sec = 0;
    nap.tv_nsec = 10 * 1000 * 1000;
    for (;;) {
        r = waitpid(pid, &status, timeout > 0 ? WNOHANG : 0);
        if (r == pid) return WIFEXITED(status) ? WEXITSTATUS(status) : RUN_FAILED;
        if (r < 0) {
            if (errno == EINTR) continue;
            return RUN_FAILED;
        }
        clock_gettime(CLOCK_MONOTONIC, &now);
        if (now.tv_sec - start.tv_sec > timeout ||
            (now.tv_sec - start.tv_sec == timeout && now.tv_nsec >= start.tv_nsec)) {
            kill(-pid, SIGKILL);
            while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
            return RUN_TIMEOUT;
        }
        nanosleep(&nap, NULL);
    }
}
#endif

static void cb_run_filter(webui_event_t *e) {
    const char *cmdline = webui_get_string_at(e, 0);
    const char *input = webui_get_string_at(e, 1);
    const char *limit_s = webui_get_string_at(e, 2);
    const char *timeout_s = webui_get_string_at(e, 3);
    long limit = (limit_s && *limit_s) ? atol(limit_s) : 0; /* 0 = unlimited */
    long timeout = (timeout_s && *timeout_s) ? atol(timeout_s) : 0; /* seconds, 0 = unlimited */
    char tdir[PATH_MAX * 3], exe_dir[PATH_MAX * 3];
    char in_path[PATH_MAX * 4], out_path[PATH_MAX * 4];
    char *with_paths, *full = NULL;
    int code;
    FILE *f;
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
    remove_utf8(out_path); /* never mistake an old file for this run's output */
    f = fopen_utf8(in_path, "wb");
    if (!f || !utf8file_write_all(f, input, strlen(input))) {
        if (f) remove_utf8(in_path);
        webui_return_string(e, "{\"ok\":false,\"error\":\"cannot create the temporary input file\"}");
        return;
    }

    with_paths = subst_paths(cmdline, in_path, out_path);
    if (!with_paths) {
        remove_utf8(in_path);
        webui_return_string(e, "{\"ok\":false,\"error\":\"out of memory\"}");
        return;
    }
    exe_dir_utf8(exe_dir, sizeof exe_dir);
    if (exe_dir[0]) {
        size_t flen = strlen(with_paths) + strlen(exe_dir) + 32;
        full = (char *)malloc(flen);
        if (full) {
#ifdef _WIN32
            snprintf(full, flen, "cd /d \"%s\" && %s", exe_dir, with_paths);
#else
            snprintf(full, flen, "cd \"%s\" && %s", exe_dir, with_paths);
#endif
        }
    }
    if (!full) full = with_paths; /* fall back to running without the cd prefix */
#ifdef _WIN32
    {
        wchar_t *wfull = NULL;
        int wn = MultiByteToWideChar(CP_UTF8, 0, full, -1, NULL, 0);
        if (wn > 0) wfull = (wchar_t *)malloc((size_t)wn * sizeof(wchar_t));
        if (wfull) {
            MultiByteToWideChar(CP_UTF8, 0, full, -1, wfull, wn);
            code = win_system_hidden(wfull, timeout);
            free(wfull);
        } else {
            code = RUN_FAILED;
        }
    }
#else
    code = posix_system(full, timeout);
#endif
    if (full != with_paths) free(full);
    free(with_paths);

    if (code == RUN_TIMEOUT) {
        char resp[128];
        remove_utf8(in_path);
        remove_utf8(out_path);
        snprintf(resp, sizeof resp,
                 "{\"ok\":false,\"error\":\"stopped after %ld seconds (selectionTimeout)\"}", timeout);
        webui_return_string(e, resp);
        return;
    }

    /* read the output file back, bounded by the caller's limit */
    f = fopen_utf8(out_path, "rb");
    if (!f) {
        char resp[128];
        snprintf(resp, sizeof resp, "{\"ok\":true,\"code\":%d,\"data\":null}", code);
        remove_utf8(in_path);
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
            remove_utf8(in_path);
            remove_utf8(out_path);
            snprintf(resp, sizeof resp,
                     "{\"ok\":false,\"error\":\"output too large\",\"size\":%ld}", size);
            webui_return_string(e, resp);
            return;
        }
        data = (unsigned char *)malloc((size_t)size + 1);
        if (!data) {
            fclose(f);
            remove_utf8(in_path);
            remove_utf8(out_path);
            webui_return_string(e, "{\"ok\":false,\"error\":\"out of memory\"}");
            return;
        }
        if (size > 0 && fread(data, 1, (size_t)size, f) != (size_t)size) size = 0;
        fclose(f);
        b64 = base64_encode(data, (size_t)size);
        free(data);
        remove_utf8(in_path);
        remove_utf8(out_path);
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

/* The page is complete: its window may be seen now (see icon_thread). */
static void cb_ui_ready(webui_event_t *e) {
#ifdef _WIN32
    const char *title = webui_get_string_at(e, 0);
    if (g_ui_ready && WaitForSingleObject(g_ui_ready, 0) == WAIT_TIMEOUT) {
        if (!title || !MultiByteToWideChar(CP_UTF8, 0, title, -1, g_ui_title, 512)) g_ui_title[0] = 0;
        SetEvent(g_ui_ready);
    }
#endif
    webui_return_string(e, "");
}

/* ---------------- the text in the clipboard ---------------- */

/* For Paste in the menus: a page that reads the clipboard itself makes the
 * browser ask the user for permission. text may be NULL: it cannot be read. */
static void return_clipboard(webui_event_t *e, const char *text) {
    char *esc = text ? json_escape(text) : NULL;
    char *json = esc ? (char *)malloc(strlen(esc) + 32) : NULL;
    if (json) sprintf(json, "{\"ok\":true,\"text\":\"%s\"}", esc);
    webui_return_string(e, json ? json : "{\"ok\":false}");
    free(json);
    free(esc);
}

#ifdef _WIN32
/* The text in a block of memory, up to max characters or a NUL. To be freed. */
static char *clipboard_utf8(const wchar_t *wide, size_t max) {
    size_t n = 0;
    int size;
    char *out;
    while (n < max && wide[n]) n++;
    if (n > 0x7FFFFFFF / 3) return NULL;
    size = n ? WideCharToMultiByte(CP_UTF8, 0, wide, (int)n, NULL, 0, NULL, NULL) : 0;
    out = (char *)malloc((size_t)size + 1);
    if (!out) return NULL;
    if (size) WideCharToMultiByte(CP_UTF8, 0, wide, (int)n, out, size, NULL, NULL);
    out[size] = '\0';
    return out;
}

static void cb_read_clipboard(webui_event_t *e) {
    char *text = NULL;
    int i, open = 0;
    for (i = 0; i < 20 && !(open = OpenClipboard(NULL)); i++) Sleep(15); /* another program has it just now */
    if (open) {
        HANDLE h = IsClipboardFormatAvailable(CF_UNICODETEXT) ? GetClipboardData(CF_UNICODETEXT) : NULL;
        const wchar_t *wide = h ? (const wchar_t *)GlobalLock(h) : NULL;
        if (wide) {
            text = clipboard_utf8(wide, GlobalSize(h) / sizeof *wide);
            GlobalUnlock(h);
        } else if (!h && !IsClipboardFormatAvailable(CF_UNICODETEXT)) text = clipboard_utf8(L"", 0);
        CloseClipboard();
    }
    return_clipboard(e, text);
    free(text);
}
#else
static void cb_read_clipboard(webui_event_t *e) {
#ifdef __APPLE__
    static const char cmd[] = "LC_ALL=en_US.UTF-8 pbpaste -Prefer txt 2>/dev/null";
#else
    /* a program that owns the clipboard but does not answer must not block us */
    static const char cmd[] =
        "if [ -n \"$WAYLAND_DISPLAY\" ] && command -v wl-paste >/dev/null 2>&1; then timeout 3 wl-paste --no-newline --type text 2>/dev/null;"
        " elif [ -n \"$DISPLAY\" ] && command -v xclip >/dev/null 2>&1; then timeout 3 xclip -selection clipboard -o -t UTF8_STRING 2>/dev/null;"
        " elif [ -n \"$DISPLAY\" ] && command -v xsel >/dev/null 2>&1; then timeout 3 xsel --clipboard --output 2>/dev/null;"
        " else exit 127; fi";
#endif
    size_t cap = 65536, used = 0, n;
    char *text = (char *)malloc(cap);
    FILE *p = text ? popen(cmd, "r") : NULL;
    int status = -1, whole = 1;
    if (p) {
        while (whole && (n = fread(text + used, 1, cap - used - 1, p)) > 0) {
            used += n;
            whole = reserve(&text, &cap, used + 4096);
        }
        text[used] = '\0';
        status = pclose(p);
    }
    /* 1: there is no text in it */
    if (!whole || status < 0 || !WIFEXITED(status) || WEXITSTATUS(status) > 1) return_clipboard(e, NULL);
    else return_clipboard(e, text);
    free(text);
}
#endif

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

/* ---- dropped files ----
 * A browser does not tell a page where dropped files are. So when the page
 * notices that files are dragged over it, it calls drag_entered(), and a
 * window of ours, which cannot be seen, covers the browser window. The rest
 * of the drag goes to it, and the drop brings the paths. If this comes too
 * late, the page gets the drop itself, without paths. */
#define WM_COVER (WM_APP + 1)
#define COVER_CHECK_MS 100

static HWND g_cover = NULL;     /* our window... */
static HWND g_covered = NULL;   /* ...and the one it is on */
static wchar_t g_drag_title[512]; /* the title of the page */
static int g_drag_files = 0;    /* the drag has files with paths */
static int g_drag_refused = 0;  /* it has none: the page may have it */
static int g_drag_over = 0;     /* checks in a row without a pressed button */

/* The paths of a drop as a JSON list, or NULL. To be freed. */
static char *dropped_json(HDROP drop) {
    UINT i, count = DragQueryFileW(drop, 0xFFFFFFFF, NULL, 0);
    size_t cap = 1024, used = 1;
    char *out = (char *)malloc(cap);
    if (!out) return NULL;
    out[0] = '[';
    for (i = 0; i < count; i++) {
        UINT n = DragQueryFileW(drop, i, NULL, 0) + 1;
        wchar_t *wide = (wchar_t *)malloc(n * sizeof *wide);
        char *path = (char *)malloc((size_t)n * 3), *esc = NULL;
        if (wide && path && DragQueryFileW(drop, i, wide, n) && wide_to_utf8(wide, path, (int)n * 3)) esc = json_escape(path);
        free(wide);
        free(path);
        if (!esc) continue;
        if (reserve(&out, &cap, used + strlen(esc) + 5))
            used += (size_t)sprintf(out + used, "%s\"%s\"", used > 1 ? "," : "", esc);
        free(esc);
    }
    out[used++] = ']';
    out[used] = '\0';
    return out;
}

static void cover_hide(void) {
    KillTimer(g_cover, 1);
    ShowWindow(g_cover, SW_HIDE);
}

/* Never a move: the other program would delete its file. */
static DWORD drop_effect(DWORD allowed) {
    if (!g_drag_files) return DROPEFFECT_NONE;
    return allowed & DROPEFFECT_COPY ? DROPEFFECT_COPY : allowed & DROPEFFECT_LINK ? DROPEFFECT_LINK : DROPEFFECT_NONE;
}

static FORMATETC g_drop_format = { CF_HDROP, NULL, DVASPECT_CONTENT, -1, TYMED_HGLOBAL };

static HRESULT STDMETHODCALLTYPE drop_query(IDropTarget *t, REFIID id, void **out) {
    if (IsEqualIID(id, &IID_IUnknown) || IsEqualIID(id, &IID_IDropTarget)) { *out = t; return S_OK; }
    *out = NULL;
    return E_NOINTERFACE;
}
static ULONG STDMETHODCALLTYPE drop_ref(IDropTarget *t) { (void)t; return 1; } /* it is never freed */
static HRESULT STDMETHODCALLTYPE drop_enter(IDropTarget *t, IDataObject *data, DWORD keys, POINTL pt, DWORD *effect) {
    (void)t; (void)keys; (void)pt;
    g_drag_files = data->lpVtbl->QueryGetData(data, &g_drop_format) == S_OK;
    *effect = drop_effect(*effect);
    if (!g_drag_files) { /* the timer goes on until the button is up */
        g_drag_refused = 1;
        ShowWindow(g_cover, SW_HIDE);
    }
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE drop_over(IDropTarget *t, DWORD keys, POINTL pt, DWORD *effect) {
    (void)t; (void)keys; (void)pt;
    *effect = drop_effect(*effect);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE drop_leave(IDropTarget *t) {
    (void)t;
    if (g_drag_files) cover_hide();
    g_drag_files = 0;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE drop_drop(IDropTarget *t, IDataObject *data, DWORD keys, POINTL pt, DWORD *effect) {
    STGMEDIUM medium;
    (void)t; (void)keys; (void)pt;
    *effect = drop_effect(*effect);
    if (g_drag_files) cover_hide();
    if (*effect != DROPEFFECT_NONE && data->lpVtbl->GetData(data, &g_drop_format, &medium) == S_OK) {
        char *paths = dropped_json((HDROP)medium.hGlobal);
        char *script = paths ? (char *)malloc(strlen(paths) + 32) : NULL;
        ReleaseStgMedium(&medium);
        if (g_covered) SetForegroundWindow(g_covered);
        if (script) {
            sprintf(script, "skedDropped(%s)", paths);
            webui_run(g_win, script);
        }
        free(script);
        free(paths);
    } else *effect = DROPEFFECT_NONE;
    g_drag_files = 0;
    return S_OK;
}
static IDropTargetVtbl g_drop_vtbl = { drop_query, drop_ref, drop_ref, drop_enter, drop_over, drop_leave, drop_drop };
static IDropTarget g_drop_target = { &g_drop_vtbl };

static int mouse_pressed(void) {
    return ((GetAsyncKeyState(VK_LBUTTON) | GetAsyncKeyState(VK_RBUTTON)) & 0x8000) != 0;
}

/* Cover the window under the mouse, if it is that of the page. */
static void cover_show(void) {
    POINT pt;
    RECT r;
    HWND hwnd;
    wchar_t buf[600];
    if (g_drag_refused || !mouse_pressed() || IsWindowVisible(g_cover) || !GetCursorPos(&pt)) return;
    hwnd = WindowFromPoint(pt);
    if (hwnd) hwnd = GetAncestor(hwnd, GA_ROOT);
    if (!hwnd || !g_drag_title[0] || !GetWindowTextW(hwnd, buf, 600) ||
        wcsncmp(buf, g_drag_title, wcslen(g_drag_title)) != 0 || !GetWindowRect(hwnd, &r)) return;
    g_covered = hwnd;
    g_drag_over = 0;
    SetWindowPos(g_cover, HWND_TOPMOST, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOACTIVATE | SWP_SHOWWINDOW);
    SetTimer(g_cover, 1, COVER_CHECK_MS, NULL);
}

static LRESULT CALLBACK cover_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == WM_COVER) { cover_show(); return 0; }
    if (msg == WM_TIMER) { /* it must not stay in the way if nobody tells that the drag is over */
        POINT pt;
        RECT r;
        g_drag_over = mouse_pressed() ? 0 : g_drag_over + 1; /* twice: the drop comes a moment after the button */
        if (g_drag_over > 1) {
            g_drag_refused = 0;
            cover_hide();
        } else if (!g_drag_refused && GetCursorPos(&pt) && GetWindowRect(hwnd, &r) && !PtInRect(&r, pt)) cover_hide();
        return 0;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

static int cover_create(void) {
    WNDCLASSW wc;
    HWND hwnd;
    memset(&wc, 0, sizeof wc);
    wc.lpfnWndProc = cover_proc;
    wc.hInstance = GetModuleHandleW(NULL);
    wc.lpszClassName = L"SkedDropCover";
    if (!RegisterClassW(&wc) || FAILED(OleInitialize(NULL))) return 0;
    hwnd = CreateWindowExW(WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                           wc.lpszClassName, L"", WS_POPUP, 0, 0, 1, 1, NULL, NULL, wc.hInstance, NULL);
    if (!hwnd) return 0;
    /* 1 of 255: nobody sees it, but the mouse finds it */
    if (!SetLayeredWindowAttributes(hwnd, 0, 1, LWA_ALPHA) || RegisterDragDrop(hwnd, &g_drop_target) != S_OK) {
        DestroyWindow(hwnd);
        return 0;
    }
    g_cover = hwnd;
    return 1;
}

static DWORD WINAPI cover_thread(LPVOID arg) {
    MSG msg;
    (void)arg;
    if (!cover_create()) return 0; /* the page gets all drops then */
    while (GetMessageW(&msg, NULL, 0, 0) > 0) DispatchMessageW(&msg);
    return 0;
}

static void drop_init(void) {
    HANDLE thread = CreateThread(NULL, 0, cover_thread, NULL, 0, NULL);
    if (thread) CloseHandle(thread);
}

static void cb_drag_entered(webui_event_t *e) {
    if (g_cover && !IsWindowVisible(g_cover)) {
        if (!utf8_to_wide(webui_get_string_at(e, 0), g_drag_title, 512)) g_drag_title[0] = 0;
        PostMessageW(g_cover, WM_COVER, 0, 0);
    }
    webui_return_string(e, "");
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
    ofn.lpstrFilter = L"All Files\0*.*\0Scheme\0*.scm;*.ss;*.sls;*.sld;*.sf\0Text\0*.txt\0";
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
#else
/* Run a shell command, capture its output (one trailing newline removed)
 * and return its exit code, or -1. */
static int run_capture(const char *cmd, char *out, size_t outsz) {
    FILE *p = popen(cmd, "r");
    size_t n;
    int status;
    out[0] = '\0';
    if (!p) return -1;
    n = fread(out, 1, outsz - 1, p);
    out[n] = '\0';
    status = pclose(p);
    while (n > 0 && (out[n - 1] == '\n' || out[n - 1] == '\r')) out[--n] = '\0';
    return (status >= 0 && WIFEXITED(status)) ? WEXITSTATUS(status) : -1;
}

/* Heap-allocated single-quoted form of s for the shell, safe for any
 * content (file names may contain quotes, $(...) and the like). */
static char *shell_quote(const char *s) {
    char *out = (char *)malloc(strlen(s) * 4 + 3), *p = out;
    if (!out) return NULL;
    *p++ = '\'';
    for (; *s; s++) {
        if (*s == '\'') { memcpy(p, "'\\''", 4); p += 4; }
        else *p++ = *s;
    }
    *p++ = '\'';
    *p = '\0';
    return out;
}

/* before + shell-quoted name + after, run and returned to the UI */
static int dialog_with_name(const char *before, const char *name, const char *after,
                            char *out, size_t outsz) {
    char *q = shell_quote(name);
    char *cmd = NULL;
    int code = -1;
    out[0] = '\0';
    if (q) {
        size_t n = strlen(before) + strlen(q) + strlen(after) + 1;
        cmd = (char *)malloc(n);
        if (cmd) {
            snprintf(cmd, n, "%s%s%s", before, q, after);
            code = run_capture(cmd, out, outsz);
        }
    }
    free(cmd);
    free(q);
    return code;
}

#ifdef __APPLE__
/* macOS: osascript native dialogs */
static void cb_open_dialog(webui_event_t *e) {
    char out[PATH_MAX];
    run_capture("osascript -e 'POSIX path of (choose file)' 2>/dev/null", out, sizeof out);
    webui_return_string(e, out);
}

static void cb_save_dialog(webui_event_t *e) {
    const char *suggested = webui_get_string_at(e, 0);
    char out[PATH_MAX];
    /* the name is passed as an argument, never as part of the script */
    dialog_with_name("osascript -e 'on run argv'"
                     " -e 'POSIX path of (choose file name with prompt \"Save As\" default name (item 1 of argv))'"
                     " -e 'end run' -- ",
                     suggested && *suggested ? suggested : "untitled.txt",
                     " 2>/dev/null", out, sizeof out);
    webui_return_string(e, out);
}
#else
/* Linux/BSD: zenity or kdialog. Without either the reply is "?no-dialog"
 * and the UI asks for a path itself. */
#define NO_DIALOG_CODE 127
#define NO_DIALOG_REPLY "?no-dialog"

static void cb_open_dialog(webui_event_t *e) {
    char out[PATH_MAX];
    int code = run_capture(
        "if command -v zenity >/dev/null 2>&1; then zenity --file-selection 2>/dev/null;"
        " elif command -v kdialog >/dev/null 2>&1; then kdialog --getopenfilename \"$HOME\" 2>/dev/null;"
        " else exit 127; fi", out, sizeof out);
    webui_return_string(e, code == NO_DIALOG_CODE ? NO_DIALOG_REPLY : out);
}

static void cb_save_dialog(webui_event_t *e) {
    const char *suggested = webui_get_string_at(e, 0);
    char out[PATH_MAX];
    int code = dialog_with_name(
        "name=", suggested && *suggested ? suggested : "untitled.txt",
        "; if command -v zenity >/dev/null 2>&1; then"
        " zenity --file-selection --save --confirm-overwrite --filename=\"$name\" 2>/dev/null;"
        " elif command -v kdialog >/dev/null 2>&1; then"
        " kdialog --getsavefilename \"$HOME/$name\" 2>/dev/null;"
        " else exit 127; fi", out, sizeof out);
    webui_return_string(e, code == NO_DIALOG_CODE ? NO_DIALOG_REPLY : out);
}
#endif
#endif

/* The full path of a file named on the command line, or a copy of the name if
 * it cannot be found out. The caller frees it. */
static char *absolute_path(const char *name) {
    char full[PATH_MAX * 3];
    const char *res = name;
    char *copy;
#ifdef _WIN32
    static wchar_t wname[PATH_MAX], wfull[PATH_MAX];
    DWORD n;
    if (utf8_to_wide(name, wname, PATH_MAX)) {
        n = GetFullPathNameW(wname, PATH_MAX, wfull, NULL);
        if (n > 0 && n < PATH_MAX && wide_to_utf8(wfull, full, (int)sizeof full)) res = full;
    }
#else
    if (name[0] != '/' && getcwd(full, sizeof full)) {
        size_t n = strlen(full);
        const char *rest = name;
        while (rest[0] == '.' && rest[1] == '/') rest += 2;
        if (n + strlen(rest) + 2 <= sizeof full) {
            if (n > 1) full[n++] = '/'; /* not in the root directory */
            strcpy(full + n, rest);
            res = full;
        }
    }
#endif
    copy = (char *)malloc(strlen(res) + 1);
    if (copy) strcpy(copy, res);
    return copy;
}

static void cb_startup_files(webui_event_t *e) {
    char *out;
    size_t cap = 1024, used = 1;
    int i;
    out = (char *)malloc(cap);
    if (!out) { webui_return_string(e, "[]"); return; }
    out[0] = '[';
    for (i = 1; i < g_argc; i++) {
        char *esc, *path;
        size_t elen;
        if (!g_argv[i]) continue;
        path = absolute_path(g_argv[i]);
        if (!path) continue;
        esc = json_escape(path);
        free(path);
        if (!esc) continue;
        elen = strlen(esc);
        if (!reserve(&out, &cap, used + elen + 4)) { free(esc); break; }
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

/* ---------------- show a file in the file manager or the browser ---------------- */

/* A full path as a file: URI. Everything but the plainest characters is
 * escaped; dbus-send, for one, takes a comma for the end of an array element. */
static int file_uri(const char *path, char *out, size_t size) {
    size_t n = (size_t)snprintf(out, size, "file://");
#ifdef _WIN32
    /* C:\x is file:///C:/x, and \\server\x is file://server/x */
    const char *start = path;
    if (path[0] == '\\' && path[1] == '\\') path += 2;
    else if (path[0] && path[1] == ':') out[n++] = '/';
#endif
    for (; *path; path++) {
        unsigned char c = (unsigned char)*path;
        if (n + 4 > size) return 0;
#ifdef _WIN32
        if (c == '\\') c = '/';
        if (c == ':' && path == start + 1) { out[n++] = ':'; continue; }
#endif
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || strchr("/-._~", c)) out[n++] = (char)c;
        else n += (size_t)snprintf(out + n, size - n, "%%%02X", c);
    }
    out[n] = '\0';
    return 1;
}

#ifdef _WIN32
/* The shell's name for a file, or NULL. Free it with ILFree(). */
static LPITEMIDLIST folder_item(const char *path) {
    wchar_t wpath[PATH_MAX], full[PATH_MAX];
    LPITEMIDLIST item = NULL;
    DWORD n;
    if (!utf8_to_wide(path, wpath, PATH_MAX)) return NULL;
    n = GetFullPathNameW(wpath, PATH_MAX, full, NULL); /* the shell wants backslashes */
    if (n == 0 || n >= PATH_MAX) return NULL;
    return SUCCEEDED(SHParseDisplayName(full, NULL, &item, 0, NULL)) ? item : NULL;
}

/* The folder a window (or tab) of Explorer shows, or NULL; and the item in it
 * that has the focus, or NULL. Free both with ILFree(). */
static LPITEMIDLIST folder_shown(IDispatch *window, LPITEMIDLIST *focused) {
    IServiceProvider *services = NULL;
    IShellBrowser *browser = NULL;
    IShellView *view = NULL;
    IFolderView *folder_view = NULL;
    IPersistFolder2 *folder = NULL;
    LPITEMIDLIST shown = NULL, child = NULL;
    int index = -1;
    *focused = NULL;
    if (SUCCEEDED(window->lpVtbl->QueryInterface(window, &IID_IServiceProvider, (void **)&services))) {
        if (SUCCEEDED(services->lpVtbl->QueryService(services, &SID_STopLevelBrowser, &IID_IShellBrowser, (void **)&browser))) {
            if (SUCCEEDED(browser->lpVtbl->QueryActiveShellView(browser, &view)) && view) {
                if (SUCCEEDED(view->lpVtbl->QueryInterface(view, &IID_IFolderView, (void **)&folder_view))) {
                    if (SUCCEEDED(folder_view->lpVtbl->GetFolder(folder_view, &IID_IPersistFolder2, (void **)&folder))) {
                        if (FAILED(folder->lpVtbl->GetCurFolder(folder, &shown))) shown = NULL;
                        folder->lpVtbl->Release(folder);
                    }
                    if (shown && folder_view->lpVtbl->GetFocusedItem(folder_view, &index) == S_OK && index >= 0 &&
                        SUCCEEDED(folder_view->lpVtbl->Item(folder_view, index, &child)) && child) {
                        *focused = ILCombine(shown, child);
                        CoTaskMemFree(child);
                    }
                    folder_view->lpVtbl->Release(folder_view);
                }
                view->lpVtbl->Release(view);
            }
            browser->lpVtbl->Release(browser);
        }
        services->lpVtbl->Release(services);
    }
    return shown;
}

/* The shell can have several names for one folder (by way of "Documents", or
 * of the drive), so the paths are compared, too. */
static int same_item(LPCITEMIDLIST a, LPCITEMIDLIST b) {
    wchar_t pa[PATH_MAX], pb[PATH_MAX];
    if (ILIsEqual(a, b)) return 1;
    return SHGetPathFromIDListEx(a, pa, PATH_MAX, GPFIDL_DEFAULT) &&
           SHGetPathFromIDListEx(b, pb, PATH_MAX, GPFIDL_DEFAULT) && pa[0] && _wcsicmp(pa, pb) == 0;
}

/* The window of Explorer that shows a folder, or NULL. There can be several:
 * with a file, only one where this file has the focus will do. */
static HWND folder_window(LPCITEMIDLIST folder, LPCITEMIDLIST file) {
    IShellWindows *all = NULL;
    HWND found = NULL;
    long i, count = 0;
    if (FAILED(CoCreateInstance(&CLSID_ShellWindows, NULL, CLSCTX_ALL, &IID_IShellWindows, (void **)&all))) return NULL;
    all->lpVtbl->get_Count(all, &count);
    for (i = 0; i < count && !found; i++) {
        VARIANT index;
        IDispatch *window = NULL;
        IWebBrowser2 *web = NULL;
        LPITEMIDLIST shown, focused;
        memset(&index, 0, sizeof index);
        index.vt = VT_I4;
        index.lVal = i;
        if (all->lpVtbl->Item(all, index, &window) != S_OK || !window) continue;
        shown = folder_shown(window, &focused);
        if (shown) {
            if (same_item(shown, folder) && (!file || (focused && same_item(focused, file))) &&
                SUCCEEDED(window->lpVtbl->QueryInterface(window, &IID_IWebBrowser2, (void **)&web))) {
                SHANDLE_PTR handle = 0;
                if (SUCCEEDED(web->lpVtbl->get_HWND(web, &handle))) found = (HWND)handle;
                web->lpVtbl->Release(web);
            }
            ILFree(shown);
            if (focused) ILFree(focused);
        }
        window->lpVtbl->Release(window);
    }
    all->lpVtbl->Release(all);
    return found;
}

/* Put a window of another program in front of all others. Windows allows that
 * only to the program the user works with, which is the browser, not us: so we
 * join its input for a moment. If even that is refused, the window is at least
 * lifted above the others, without the keyboard focus. */
static int window_to_front(HWND hwnd) {
    HWND front = GetForegroundWindow();
    DWORD us = GetCurrentThreadId(), them = front ? GetWindowThreadProcessId(front, NULL) : 0;
    int joined;
    if (IsIconic(hwnd)) ShowWindowAsync(hwnd, SW_RESTORE);
    if (front == hwnd) return 1;
    joined = them && them != us && !IsHungAppWindow(front) && AttachThreadInput(us, them, TRUE);
    BringWindowToTop(hwnd);
    SetForegroundWindow(hwnd);
    if (joined) AttachThreadInput(us, them, FALSE);
    if (GetForegroundWindow() == hwnd) return 1;
    SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    return 0;
}

/* Explorer opens the folder, or takes the window that shows it already, and
 * selects the file. It leaves the window behind all others, though. */
static int show_in_folder(const char *path) {
    int com = SUCCEEDED(CoInitialize(NULL)), good = 0;
    LPITEMIDLIST item = folder_item(path);
    if (item) {
        good = SUCCEEDED(SHOpenFolderAndSelectItems(item, 0, NULL, 0));
        if (good) {
            LPITEMIDLIST folder = ILClone(item);
            HWND hwnd = NULL;
            int i;
            if (folder) ILRemoveLastID(folder);
            /* the window comes a little later, and the selection after that; a
             * hidden file never gets selected */
            for (i = 0; folder && i < 80 && !hwnd; i++) {
                if (i) wait_pumping(NULL, 50);
                hwnd = folder_window(folder, i < 40 ? item : NULL);
            }
            if (hwnd) window_to_front(hwnd);
            if (folder) ILFree(folder);
        }
        ILFree(item);
    }
    if (com) CoUninitialize();
    return good;
}
#else
/* Run a program without a shell, its output thrown away. With detach it is
 * left running; the result tells only whether it was started. */
static int run_quiet(char *const argv[], int detach) {
    int status = 0;
    pid_t pid = fork();
    if (pid < 0) return 0;
    if (pid == 0) {
        int i, null = open("/dev/null", O_RDWR);
        setsid();
        for (i = 0; i < 3; i++) if (null >= 0) dup2(null, i);
        for (i = 3; i < 4096; i++) close(i); /* our sockets */
        if (detach) {
            pid = fork();
            if (pid != 0) _exit(pid < 0);
        }
        execvp(argv[0], argv);
        _exit(127);
    }
    while (waitpid(pid, &status, 0) < 0) if (errno != EINTR) return 0;
    return WIFEXITED(status) && WEXITSTATUS(status) == 0;
}

static int show_in_folder(const char *path) {
    char full[PATH_MAX];
    if (!realpath(path, full)) return 0;
#ifdef __APPLE__
    {
        char *argv[] = { "open", "-R", full, NULL };
        return run_quiet(argv, 0);
    }
#else
    {
        /* the file manager of the desktop selects the file; if there is none
         * that can, at least the folder opens */
        char uri[PATH_MAX * 3 + 16], item[PATH_MAX * 3 + 32], *slash;
        char *select[] = { "dbus-send", "--session", "--print-reply", "--dest=org.freedesktop.FileManager1",
                           "/org/freedesktop/FileManager1", "org.freedesktop.FileManager1.ShowItems", item, "string:", NULL };
        char *find[] = { "sh", "-c", "command -v xdg-open", NULL };
        char *folder[] = { "xdg-open", uri, NULL };
        if (!file_uri(full, uri, sizeof uri)) return 0;
        snprintf(item, sizeof item, "array:string:%s", uri);
        if (run_quiet(select, 0)) return 1;
        slash = strrchr(uri, '/');
        if (slash) slash[slash == uri + 7] = '\0'; /* "/" itself stays */
        return run_quiet(find, 0) && run_quiet(folder, 1);
    }
#endif
}
#endif

/* The program for web pages, not the one for .html files, which may be an
 * editor. Where there is no telling them apart the system decides. */
#ifdef _WIN32
static int browser_path(wchar_t *exe, DWORD size) {
    return SUCCEEDED(AssocQueryStringW(ASSOCF_NONE, ASSOCSTR_EXECUTABLE, L"http", L"open", exe, &size)) && exe[0] &&
           GetFileAttributesW(exe) != INVALID_FILE_ATTRIBUTES;
}

static int open_in_browser(const char *path) {
    wchar_t wpath[PATH_MAX], full[PATH_MAX], exe[PATH_MAX], wuri[PATH_MAX * 3 + 16];
    char utf8[PATH_MAX * 3], uri[PATH_MAX * 3 + 16];
    int com, good = 0;
    HWND front = GetForegroundWindow();
    DWORD n, us = GetCurrentThreadId(), them = front ? GetWindowThreadProcessId(front, NULL) : 0;
    if (!utf8_to_wide(path, wpath, PATH_MAX)) return 0;
    n = GetFullPathNameW(wpath, PATH_MAX, full, NULL);
    if (n == 0 || n >= PATH_MAX) return 0;
    if (!WideCharToMultiByte(CP_UTF8, 0, full, -1, utf8, sizeof utf8, NULL, NULL)) return 0;
    if (!file_uri(utf8, uri, sizeof uri) || !utf8_to_wide(uri, wuri, PATH_MAX * 3 + 16)) return 0;
    com = SUCCEEDED(CoInitialize(NULL));
    /* the browser may come to the front only if we could */
    if (them && them != us && AttachThreadInput(us, them, TRUE)) {
        AllowSetForegroundWindow(ASFW_ANY);
        AttachThreadInput(us, them, FALSE);
    }
    if (browser_path(exe, PATH_MAX)) good = (INT_PTR)ShellExecuteW(NULL, L"open", exe, wuri, NULL, SW_SHOWNORMAL) > 32;
    if (!good) good = (INT_PTR)ShellExecuteW(NULL, L"open", wuri, NULL, NULL, SW_SHOWNORMAL) > 32;
    if (com) CoUninitialize();
    return good;
}
#else
static int open_in_browser(const char *path) {
    char full[PATH_MAX], uri[PATH_MAX * 3 + 16];
    if (!realpath(path, full) || !file_uri(full, uri, sizeof uri)) return 0;
#ifdef __APPLE__
    {
        char *argv[] = { "open", uri, NULL };
        return run_quiet(argv, 0);
    }
#else
    {
        char *find[] = { "sh", "-c", "command -v xdg-open", NULL };
        char *argv[] = { "xdg-open", uri, NULL };
        return run_quiet(find, 0) && run_quiet(argv, 1);
    }
#endif
}
#endif

static void cb_open_in_browser(webui_event_t *e) {
    const char *path = webui_get_string_at(e, 0);
    char stamp[STAMP_MAX];
    file_stamp(path, stamp);
    if (!path || !*path) webui_return_string(e, "failed");
    else if (!stamp[0]) webui_return_string(e, "gone");
    else webui_return_string(e, open_in_browser(path) ? "ok" : "failed");
}

static void cb_show_in_folder(webui_event_t *e) {
    const char *path = webui_get_string_at(e, 0);
    char stamp[STAMP_MAX];
    file_stamp(path, stamp);
    if (!path || !*path) webui_return_string(e, "failed");
    else if (!stamp[0]) webui_return_string(e, "gone");
    else webui_return_string(e, show_in_folder(path) ? "ok" : "failed");
}

/* ---------------- main ---------------- */

/* Sked's own files are next to its program, whatever the current directory
 * is, so go there: WebUI serves the UI from the current directory. The files
 * to open are meant relative to where Sked was started, so they get their full
 * paths first. Returns 0 if the folder cannot be found or entered. */
static int enter_own_folder(void) {
    char dir[PATH_MAX * 3 + 2];
    int i;
    for (i = 1; i < g_argc; i++) {
        char *full = g_argv[i] ? absolute_path(g_argv[i]) : NULL;
        if (full) g_argv[i] = full;
    }
    exe_dir_utf8(dir, sizeof dir - 2);
    if (!dir[0]) return 0;
#ifdef _WIN32
    {
        wchar_t wdir[PATH_MAX];
        strcat(dir, "\\"); /* C: alone is not the root of the drive */
        return utf8_to_wide(dir, wdir, PATH_MAX) && SetCurrentDirectoryW(wdir);
    }
#else
    return chdir(dir) == 0;
#endif
}

/* ---------------- the browser that shows Sked ---------------- */

#define PAGE "ui/index.html"

/* In the order in which WebUI looks for them. note: what to know about it */
struct engine { size_t id; const char *key, *name, *note; };
static const struct engine ENGINES[] = {
    { Chrome, "chrome", "Google Chrome", NULL },
    { Edge, "edge", "Microsoft Edge", NULL },
    { Epic, "epic", "Epic", NULL },
    { Vivaldi, "vivaldi", "Vivaldi", NULL },
    { Brave, "brave", "Brave", NULL },
    { Firefox, "firefox", "Firefox", "an ordinary browser window, with address bar" },
    { Yandex, "yandex", "Yandex", NULL },
    { Chromium, "chromium", "Chromium", NULL },
#ifdef __APPLE__
    { Safari, "safari", "Safari", "an ordinary browser tab, with address bar" },
#endif
};
#define ENGINE_COUNT ((int)(sizeof ENGINES / sizeof ENGINES[0]))

static int engine_exists(size_t win, const struct engine *e) {
#ifdef __APPLE__
    if (e->id == Safari) return access("/Applications/Safari.app", F_OK) == 0;
#endif
    return webui_browser_exist(win, e->id);
}

/* The one in the config file, or NULL */
static const struct engine *engine_chosen(void) {
    const char *key = config_get("engine");
    int i;
    for (i = 0; key && i < ENGINE_COUNT; i++) if (strcmp(ENGINES[i].key, key) == 0) return &ENGINES[i];
    return NULL;
}

/* What Sked chooses by itself: one that is running, or else the first. NULL if
 * it knows none that is installed. */
static const struct engine *engine_own(size_t win) {
    size_t best = webui_get_best_browser(win);
    int i;
    for (i = 0; i < ENGINE_COUNT; i++) if (ENGINES[i].id == best) return &ENGINES[i];
    for (i = 0; i < ENGINE_COUNT; i++)
        if (ENGINES[i].id != Safari && engine_exists(win, &ENGINES[i])) return &ENGINES[i];
    return NULL;
}

static const struct engine *g_engine = NULL;        /* shows this window; NULL: unknown */
static const struct engine *g_engine_missing = NULL; /* chosen, but it could not be used */

/* The same for the page, for its About box: a part of the answer to get_config.
 * how: auto (chosen by Sked), chosen (in the config file), or next (another one
 * is chosen there, for the next start) or missing (it could not be used) */
static const char *engine_json(void) {
    static char out[160];
    const struct engine *chosen = engine_chosen();
    const char *how = !chosen ? "auto" : chosen == g_engine ? "chosen" : chosen == g_engine_missing ? "missing" : "next";
    if (!g_engine) return "";
    snprintf(out, sizeof out, ",\"engine\":{\"name\":\"%s\",\"how\":\"%s\",\"chosen\":\"%s\"}",
             g_engine->name, how, chosen ? chosen->name : "");
    return out;
}

/* Is it sked --pick-engine? To be asked before enter_own_folder(), which takes
 * all arguments for names of files. */
static int pick_args(void) {
    if (g_argc != 2 || strcmp(g_argv[1], "--pick-engine") != 0) return 0;
    g_argc = 1;
    return 1;
}

/* sked --pick-engine: list the browsers, and read the number of one.
 * Returns the exit code. */
static int pick_engine(size_t win, FILE *in, FILE *out) {
    const struct engine *there[sizeof ENGINES / sizeof ENGINES[0]], *chosen = engine_chosen(), *own, *now = NULL;
    const char *key = config_get("engine");
    char line[64], *end;
    long number;
    int i, n = 0, current = 0;
    for (i = 0; i < ENGINE_COUNT; i++) if (engine_exists(win, &ENGINES[i])) there[n++] = &ENGINES[i];
    if (!n) {
        fprintf(out, "None of the browsers that Sked knows is installed. It will use the default browser.\n");
        return 1;
    }
    own = engine_own(win);
    for (i = 0; i < n; i++) if (there[i] == chosen) now = chosen;
    if (key && !now) fprintf(out, "The config file says engine = %s, which is not available.\n\n", key);
    fprintf(out, "Browsers that can show Sked:\n\n");
    for (i = 0; i < n; i++) {
        int is_current = there[i] == (now ? now : own);
        if (is_current) current = i + 1;
        fprintf(out, "%s %d  %s%s%s%s\n", is_current ? "*" : " ", i + 1, there[i]->name,
                there[i]->note ? " (" : "", there[i]->note ? there[i]->note : "", there[i]->note ? ")" : "");
    }
    fprintf(out, "  0  let Sked choose: one that is running, or the first in the list%s\n\n", now ? "" : " (as it does now)");
    if (current) fprintf(out, "* is used now. ");
    fprintf(out, "Number of the one to use, or Enter to change nothing: ");
    fflush(out);
    if (!fgets(line, sizeof line, in)) line[0] = '\0';
    line[strcspn(line, "\r\n")] = '\0';
    if (!line[strspn(line, " \t")]) {
        fprintf(out, "Nothing was changed.\n");
        return 0;
    }
    number = strtol(line, &end, 10);
    if (end == line || end[strspn(end, " \t")] || number < 0 || number > n) {
        fprintf(out, "There is no such number. Nothing was changed.\n");
        return 1;
    }
    config_set("engine", number ? there[number - 1]->key : NULL);
    if (number) fprintf(out, "Sked will use %s from its next start on.\n", there[number - 1]->name);
    else fprintf(out, "Sked will choose by itself from its next start on.\n");
    fprintf(out, "This is kept in %s\n", config_path());
    return 0;
}

#ifdef _WIN32
/* sked.exe is a program without a console, and the command prompt does not wait
 * for such programs: so it asks in a console window of its own, unless input and
 * output are redirected. */
static int pick_engine_console(size_t win) {
    DWORD in = GetFileType(GetStdHandle(STD_INPUT_HANDLE)), out = GetFileType(GetStdHandle(STD_OUTPUT_HANDLE));
    int code, own = 0;
    if (!GetConsoleWindow() && !((in == FILE_TYPE_PIPE || in == FILE_TYPE_DISK) && (out == FILE_TYPE_PIPE || out == FILE_TYPE_DISK))) {
        if (!AllocConsole()) return 1;
        SetConsoleTitleW(L"Sked");
        if (!freopen("CONIN$", "r", stdin) || !freopen("CONOUT$", "w", stdout)) return 1;
        own = 1;
    }
    code = pick_engine(win, stdin, stdout);
    if (own) {
        printf("\nPress Enter to close this window.");
        fflush(stdout);
        getchar();
    }
    return code;
}
#endif

/* Open the window, in the chosen browser if it is there. */
static void show_window(size_t win) {
    const struct engine *e = engine_chosen();
    if (e && !engine_exists(win, e)) {
        g_engine_missing = e;
        e = NULL;
    }
    if (!e) e = engine_own(win);
    g_engine = e; /* before the page can ask */
    if (e) {
#ifdef __APPLE__
        if (e->id == Safari) { /* unknown to WebUI: it runs the server, and macOS opens the page */
            char url[128];
            const char *base;
            char *argv[] = { "open", "-a", "Safari", url, NULL };
            webui_show_browser(win, PAGE, NoBrowser);
            base = webui_get_url(win);
            snprintf(url, sizeof url, "%s/%s", base ? base : "", PAGE);
            if (base && run_quiet(argv, 0)) return;
        } else
#endif
        {
            time_t start = time(NULL);
            if (webui_show_browser(win, PAGE, e->id)) return;
            /* after the time WebUI waits for the page: it has started, but is slow */
            if (time(NULL) - start > 15) return;
        }
        if (e == engine_chosen()) g_engine_missing = e;
        g_engine = NULL;
    }
    webui_show(win, PAGE);
}

int main(int argc, char **argv) {
    size_t win;
    int pick;
    g_argc = argc;
    g_argv = argv;
#ifdef _WIN32
    utf8_argv_init(); /* replace ANSI argv with UTF-8 argv */
#endif

#ifdef _WIN32
    enable_dpi_awareness(); /* crisp native file dialogs on scaled displays */
#endif

    moved_args();
    pick = pick_args();
    if (!enter_own_folder()) fprintf(stderr, "sked: cannot enter the folder of the program\n");
    win = g_win = webui_new_window();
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
    webui_bind(win, "file_stamp", cb_file_stamp);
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
               create ~/.skedrc */
            legacy_recent_path(legacy, sizeof legacy);
            if (legacy[0]) config_import_recent_file(legacy);
        }
        config_add_missing_sections(); /* a new file, or one of an older version */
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
    webui_bind(win, "move_out", cb_move_out);
    webui_bind(win, "move_state", cb_move_state);
    webui_bind(win, "moved_claim", cb_moved_claim);
    webui_bind(win, "moved_done", cb_moved_done);
    webui_bind(win, "ui_ready", cb_ui_ready);
    webui_bind(win, "show_in_folder", cb_show_in_folder);
    webui_bind(win, "read_clipboard", cb_read_clipboard);
#ifdef _WIN32
    webui_bind(win, "drag_entered", cb_drag_entered);
#endif
    webui_bind(win, "open_in_browser", cb_open_in_browser);

    if (pick) {
#ifdef _WIN32
        return pick_engine_console(win);
#else
        return pick_engine(win, stdin, stdout);
#endif
    }

    /* Served from the current directory, which is that of the program now:
       the UI page is ui/index.html; grammars/ and themes/ (the extension
       mechanism) are one level up, reachable via relative URLs. */
    /* Edge offers to write or rewrite text with a dot at the caret and a popup
       when the mouse is there. The page asks it not to (writingsuggestions),
       but it does not always listen. Browsers skip names they do not know. */
    {
        const char *popups = config_get("selectionEmbellishment");
        if (!popups || strcmp(popups, "true") != 0)
            webui_set_disabled_features(win, "msEdgeComposeInlineStartWriting,msEdgeComposeInlineNewUX,"
                                             "msEdgeComposeInlineRewriteMouseSelectionEntry");
    }
#ifdef _WIN32
    window_icon_init(win);
    drop_init();
#endif
    show_window(win);
    webui_wait();
    webui_clean();
    return 0;
}
