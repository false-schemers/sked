/* webui-patch-test.c — checks Sked's patches to the vendored WebUI
 * (vendor/webui/patches): browsers get --test-type on Windows before 10 and
 * nowhere else, open outside of the screen on request, start without some
 * features on request, and get an IPv4 address. Windows only; run by `nmake /f NMAKEFILE test`.
 *
 * Includes webui.c itself and hands it a pretended Windows version. */
#include <stdio.h>
#include <string.h>
#include "webui.h"

static DWORD g_major, g_minor; /* 0 = ask the real system */
static LONG WINAPI fake_version(OSVERSIONINFOW *v) {
    v->dwMajorVersion = g_major;
    v->dwMinorVersion = g_minor;
    return 0;
}
static FARPROC pick_proc(HMODULE m, const char *name) {
    if (g_major && strcmp(name, "RtlGetVersion") == 0) return (FARPROC)fake_version;
    return GetProcAddress(m, name);
}
#define GetProcAddress pick_proc
#include "../vendor/webui/src/webui.c"

static int checks, failures;

static void check(DWORD major, DWORD minor, size_t browser, int expected, const char *what) {
    static _webui_window_t win;
    char args[1024] = {0};
    int found, ok;
    const char *end = browser == Firefox ? " -new-window " : " --app=";
    g_major = major;
    g_minor = minor;
    memset(&win, 0, sizeof win);
    _webui_get_browser_args(&win, browser, args, sizeof args);
    found = strstr(args, " --test-type ") != NULL;
    /* the address is appended, so the last option must stay last */
    ok = found == expected && strlen(args) > strlen(end) &&
         strcmp(args + strlen(args) - strlen(end), end) == 0;
    checks++;
    if (!ok) failures++;
    printf("%s %s\n", ok ? "ok   " : "FAIL ", what);
}

static void check_offscreen(int request, int position, size_t browser, int expected, const char *what) {
    static _webui_window_t win;
    char args[1024] = {0};
    int ok;
    memset(&win, 0, sizeof win);
    win.start_offscreen = request != 0;
    win.position_set = position != 0;
    _webui_get_browser_args(&win, browser, args, sizeof args);
    ok = (strstr(args, " --window-position=10,30000 ") != NULL) == expected;
    checks++;
    if (!ok) failures++;
    printf("%s %s\n", ok ? "ok   " : "FAIL ", what);
}

static void check_features(const char *features, size_t browser, const char *expected, const char *what) {
    static _webui_window_t win;
    char args[1024] = {0};
    const char *first;
    int ok;
    memset(&win, 0, sizeof win);
    win.disabled_features = features;
    _webui_get_browser_args(&win, browser, args, sizeof args);
    first = strstr(args, "--disable-features=");
    ok = expected ? strstr(args, expected) != NULL && first && !strstr(first + 1, "--disable-features=") : !first;
    checks++;
    if (!ok) failures++;
    printf("%s %s\n", ok ? "ok   " : "FAIL ", what);
}

int main(void) {
    { /* asking for browsers must not mix up their paths */
        size_t w = webui_new_window(), b, found = 0;
        int clean = 1;
        for (b = Chrome; b <= Chromium; b++) {
            if (webui_browser_exist(w, b)) found++;
            if (!_webui_is_empty(_webui_core.wins[w]->browser_path)) clean = 0;
        }
        b = webui_get_best_browser(w);
        clean = clean && _webui_is_empty(_webui_core.wins[w]->browser_path) && (b == AnyBrowser || webui_browser_exist(w, b));
        checks++;
        if (!clean) failures++;
        printf("%s installed browsers are found (%d here), and no path is left behind\n", clean ? "ok   " : "FAIL ", (int)found);
    }
    check_features("a,b", Edge, " --disable-features=Translate,a,b ", "features to go without, Edge: one option for all");
    check_features(NULL, Edge, " --disable-features=Translate ", "no features to go without: options unchanged");
    check_features("a,b", Firefox, NULL, "features to go without, Firefox: options unchanged");
    check_offscreen(1, 0, Vivaldi, 1, "off-screen start requested, Vivaldi");
    check_offscreen(1, 0, Edge, 1, "off-screen start requested, Edge");
    check_offscreen(0, 0, Edge, 0, "off-screen start not requested");
    check_offscreen(1, 1, Edge, 0, "a position set by the program wins");
    check_offscreen(1, 0, Firefox, 0, "off-screen start, Firefox: options unchanged");
    check(6, 1, Vivaldi, 1, "Windows 7, Vivaldi: notice suppressed");
    check(6, 1, Chrome, 1, "Windows 7, Chrome: notice suppressed");
    check(6, 3, Edge, 1, "Windows 8.1, Edge: notice suppressed");
    check(6, 1, Firefox, 0, "Windows 7, Firefox: options unchanged");
    check(10, 0, Vivaldi, 0, "Windows 10 and 11, Vivaldi: options unchanged");
    check(10, 0, Chrome, 0, "Windows 10 and 11, Chrome: options unchanged");
    {
        const char *url = webui_get_url(webui_new_window()); /* starts the server, no browser */
        int ok = url && strncmp(url, "http://127.0.0.1:", 17) == 0;
        checks++;
        if (!ok) failures++;
        printf("%s pages are opened by IPv4 address\n", ok ? "ok   " : "FAIL ");
    }
    { /* the real call, against NtMajorVersion in the page Windows shares
         with every process (KUSER_SHARED_DATA, fixed address) */
        int old = *(volatile DWORD *)0x7FFE026C < 10, ok;
        g_major = 0;
        ok = _webui_is_windows_before_10() == old;
        checks++;
        if (!ok) failures++;
        printf("%s this system is recognized as %s Windows 10\n", ok ? "ok   " : "FAIL ",
               old ? "older than" : "at least");
    }
    printf("\n%d/%d WebUI patch checks passed\n", checks - failures, checks);
    return failures ? 1 : 0;
}
