/*
 * native-test.c — unit test for the bindings in src/main.c. WebUI is
 * replaced by the few stubs below, so the real callbacks run without a
 * browser. Built and run by `make test` (see Makefile / NMAKEFILE).
 *
 * Everything happens in the directory given as argv[1] (it must exist):
 * the home and temp directories are redirected there, so the user's own
 * ~/.skedrc and recovery files are never touched.
 */
#define main sked_main
#include "../src/main.c"
#undef main

static int checks = 0, failures = 0;
static const char *g_args[4];
static char *g_reply = NULL;

static void ok(int cond, const char *desc) {
    checks++;
    printf("%s %s\n", cond ? "ok   " : "FAIL ", desc);
    if (!cond) { failures++; printf("      last reply: %.300s\n", g_reply ? g_reply : "(none)"); }
}

/* ---- WebUI stubs ---- */
size_t webui_new_window(void) { return 1; }
size_t webui_bind(size_t w, const char *el, void (*f)(webui_event_t *)) { (void)w; (void)el; (void)f; return 1; }
static int g_shown_any = 0;
bool webui_show(size_t w, const char *c) { (void)w; (void)c; g_shown_any++; return true; }
static int g_installed[16], g_shown = -1; /* pretended browsers, and the one a window was opened with */
static size_t g_best = AnyBrowser;
bool webui_show_browser(size_t w, const char *c, size_t b) { (void)w; (void)c; g_shown = (int)b; return true; }
bool webui_browser_exist(size_t w, size_t b) { (void)w; return b < 16 && g_installed[b]; }
size_t webui_get_best_browser(size_t w) { (void)w; return g_best; }
const char *webui_get_url(size_t w) { (void)w; return "http://127.0.0.1:1"; }
void webui_wait(void) {}
void webui_clean(void) {}
void webui_set_timeout(size_t s) { (void)s; }
void webui_set_size(size_t w, unsigned int a, unsigned int b) { (void)w; (void)a; (void)b; }
void webui_set_start_offscreen(size_t w) { (void)w; }
void webui_set_disabled_features(size_t w, const char *f) { (void)w; (void)f; }
bool webui_set_port(size_t w, size_t p) { (void)w; (void)p; return true; }
static char *g_script = NULL; /* what the page was told to run */
void webui_run(size_t w, const char *s) {
    (void)w;
    free(g_script);
    g_script = (char *)malloc(strlen(s) + 1);
    if (g_script) strcpy(g_script, s);
}
const char *webui_get_string_at(webui_event_t *e, size_t i) { (void)e; return i < 4 ? g_args[i] : NULL; }
void webui_return_string(webui_event_t *e, const char *s) {
    (void)e;
    free(g_reply);
    g_reply = (char *)malloc(strlen(s) + 1);
    if (g_reply) strcpy(g_reply, s);
}

static const char *call(void (*cb)(webui_event_t *), const char *a, const char *b,
                        const char *c, const char *d) {
    webui_event_t e;
    memset(&e, 0, sizeof e);
    g_args[0] = a; g_args[1] = b; g_args[2] = c; g_args[3] = d;
    cb(&e);
    return g_reply ? g_reply : "";
}

/* ---- helpers ---- */
static char g_dir[2048]; /* test directory; contains a space and non-ASCII */

/* sked --pick-engine with this input; its output is in g_said */
static char g_said[4096];
static int pick(const char *input, const char *file) {
    FILE *in, *out;
    size_t n;
    int code;
    char other[4096];
    snprintf(other, sizeof other, "%s.out", file);
    in = fopen_utf8(file, "wb");
    if (!in) return -1;
    fputs(input, in);
    fclose(in);
    in = fopen_utf8(file, "rb");
    out = fopen_utf8(other, "wb");
    if (!in || !out) return -1;
    code = pick_engine(1, in, out);
    fclose(in);
    fclose(out);
    out = fopen_utf8(other, "rb");
    n = out ? fread(g_said, 1, sizeof g_said - 1, out) : 0;
    g_said[n] = '\0';
    if (out) fclose(out);
    remove_utf8(file);
    remove_utf8(other);
    return code;
}

static const char *in_dir(const char *name) {
    static char buf[4][4096];
    static int k = 0;
    k = (k + 1) % 4;
    snprintf(buf[k], sizeof buf[k], "%s/%s", g_dir, name);
    return buf[k];
}
static void put(const char *path, const char *text) {
    FILE *f = fopen_utf8(path, "wb");
    if (f) { fputs(text, f); fclose(f); }
}
static int exists(const char *path) {
    FILE *f = fopen_utf8(path, "rb");
    if (f) fclose(f);
    return f != NULL;
}
static int holds(const char *path, const char *text) {
    char buf[4096];
    size_t n;
    FILE *f = fopen_utf8(path, "rb");
    if (!f) return 0;
    n = fread(buf, 1, sizeof buf - 1, f);
    fclose(f);
    buf[n] = '\0';
    return strcmp(buf, text) == 0;
}
static void use_dir(void) {
#ifdef _WIN32
    wchar_t w[2048];
    MultiByteToWideChar(CP_UTF8, 0, g_dir, -1, w, 2048);
    CreateDirectoryW(w, NULL);
    SetEnvironmentVariableW(L"USERPROFILE", w);
    SetEnvironmentVariableW(L"TEMP", w);
    SetEnvironmentVariableW(L"TMP", w);
#else
    if (g_dir[0] != '/') { /* run commands start elsewhere: needs a full path */
        char rel[sizeof g_dir], cwd[1024];
        memcpy(rel, g_dir, sizeof rel);
        if (getcwd(cwd, sizeof cwd)) snprintf(g_dir, sizeof g_dir, "%s/%s", cwd, rel);
    }
    mkdir(g_dir, 0700);
    setenv("HOME", g_dir, 1);
    setenv("TMPDIR", g_dir, 1);
#endif
}

#define DEAD_A ".sked-recovery-2000000001.json" /* pids beyond any real one */
#define DEAD_B ".sked-recovery-2000000002.json"
#ifdef _WIN32
#define COPY_CMD "type ${IN} > ${OUT}"
#define SLOW_CMD "ping -n 30 127.0.0.1 > ${OUT} & rem ${IN}"
#else
#define COPY_CMD "cat ${IN} > ${OUT}"
#define SLOW_CMD "sleep 30 ; cat ${IN} > ${OUT}"
#endif

/* As "native-test --moved <file>" this is the new Sked that move_out() starts. */
static int new_window(int argc, char **argv) {
    const char *r;
    g_argc = argc;
    g_argv = argv;
    moved_args();
    r = call(cb_moved_claim, NULL, NULL, NULL, NULL);
    if (strstr(r, "crash")) return 1;
    return strstr(r, "\"n\\u00e4 text\"") && strcmp(call(cb_moved_done, NULL, NULL, NULL, NULL), "true") == 0 ? 0 : 1;
}

#ifndef _WIN32
static void usleep_50ms(void) {
    struct timespec nap;
    nap.tv_sec = 0;
    nap.tv_nsec = 50 * 1000 * 1000;
    nanosleep(&nap, NULL);
}
#endif

static const char *move_result(void) {
    int i;
    const char *r = "";
    for (i = 0; i < 100; i++) {
        r = call(cb_move_state, i == 99 ? "1" : "", NULL, NULL, NULL);
        if (strcmp(r, "waiting") != 0) break;
#ifdef _WIN32
        Sleep(50);
#else
        usleep_50ms();
#endif
    }
    return r;
}

int main(int argc, char **argv) {
    char own[4096], keep[300];
    const char *r;
    if (argc == 3 && strcmp(argv[1], "--moved") == 0) {
#ifdef _WIN32
        utf8_argv_init();
        return new_window(g_argc, g_argv);
#else
        return new_window(argc, argv);
#endif
    }
    if (argc < 2) { printf("usage: native-test <existing scratch directory>\n"); return 2; }
    snprintf(g_dir, sizeof g_dir, "%s/n\xC3\xA4tive t\xC3\xABst", argv[1]);
    use_dir();
    recovery_own_path(own, sizeof own);
    remove_utf8(own);
    remove_utf8(in_dir(DEAD_A));
    remove_utf8(in_dir(DEAD_B));
    remove_utf8(in_dir(DEAD_B ".damaged"));

    /* --- saving --- */
    put(in_dir("a.txt"), "old");
    r = call(cb_write_file, in_dir("a.txt"), "bmV3IHRleHQ=", NULL, NULL);
    ok(strstr(r, "true") && holds(in_dir("a.txt"), "new text"), "write_file replaces the content");
    snprintf(keep, sizeof keep, "a.txt.sked-tmp-%ld", own_pid());
    ok(!exists(in_dir(keep)), "no temporary file is left behind");
    r = call(cb_write_file, in_dir("missing-dir/a.txt"), "bmV3", NULL, NULL);
    ok(strstr(r, "false") != NULL, "a failed save is reported as failed");
    r = call(cb_write_file, in_dir("a.txt"), "", NULL, NULL);
    ok(strstr(r, "true") && holds(in_dir("a.txt"), ""), "saving an empty file works");
#ifndef _WIN32
    {
        struct stat st;
        put(in_dir("mode.sh"), "x");
        chmod(in_dir("mode.sh"), 0750);
        if (stat(in_dir("mode.sh"), &st) == 0 && (st.st_mode & 07777) == 0750) {
            call(cb_write_file, in_dir("mode.sh"), "bmV3", NULL, NULL);
            ok(stat(in_dir("mode.sh"), &st) == 0 && (st.st_mode & 07777) == 0750, "saving keeps the file permissions");
        } else {
            printf("skip  file permissions: not supported by this file system\n");
        }
        remove(in_dir("link.txt"));
        ok(symlink("mode.sh", in_dir("link.txt")) == 0, "(create a symbolic link)");
        call(cb_write_file, in_dir("link.txt"), "dmlhIGxpbms=", NULL, NULL);
        ok(lstat(in_dir("link.txt"), &st) == 0 && S_ISLNK(st.st_mode) && holds(in_dir("mode.sh"), "via link"),
           "saving through a symbolic link keeps the link");
        if (access("/dev/full", W_OK) == 0) {
            r = call(cb_write_file, "/dev/full", "bmV3", NULL, NULL);
            ok(strstr(r, "false") != NULL, "a full disk is reported as a failed save");
        }
    }
#endif

    /* --- recovery (the home directory has a non-ASCII name) --- */
    put(in_dir(DEAD_A), "[{\"title\":\"one ] \\\" [\"}]");
    put(in_dir(DEAD_B), "[{\"title\":\"cut off");
    r = call(cb_recovery_claim, NULL, NULL, NULL, NULL);
    ok(strstr(r, "one ]") && strstr(r, "\"kept\":1"), "claim returns the good buffers and counts the damaged file");
    ok(!exists(in_dir(DEAD_A)), "a claimed file is deleted although the home path is non-ASCII");
    ok(holds(own, "[{\"title\":\"one ] \\\" [\"}]"), "claimed buffers are already in this instance's own file");
    ok(!exists(in_dir(DEAD_B)) && holds(in_dir(DEAD_B ".damaged"), "[{\"title\":\"cut off"),
       "a damaged recovery file is set aside, not deleted");
    r = call(cb_recovery_claim, NULL, NULL, NULL, NULL);
    ok(strstr(r, "one ]") && strstr(r, "\"kept\":0") && exists(own), "claiming again finds them once and keeps the own file");
    call(cb_recovery_store, "", NULL, NULL, NULL);
    ok(!exists(own), "storing nothing deletes the own file");
    r = call(cb_recovery_claim, NULL, NULL, NULL, NULL);
    ok(strstr(r, "\"tabs\":[]") != NULL, "nothing comes back on the next launch");

    /* --- moving a tab to a new Sked (this program again) --- */
    {
        char file[4096], *args[] = { "sked", "--moved", NULL, NULL };
        moved_path(file, sizeof file);
        ok(strcmp(call(cb_moved_claim, NULL, NULL, NULL, NULL), "") == 0, "a normal start brings no tab along");
        r = call(cb_move_out, "{\"text\":\"n\\u00e4 text\"}", NULL, NULL, NULL);
        ok(strstr(r, "true") != NULL, "move_out starts a new process");
        ok(strcmp(move_result(), "moved") == 0 && !exists(file), "which takes the tab over");
#ifdef _WIN32
        WaitForSingleObject(g_move_child, 5000);
        ok(!pid_is_alive((long)GetProcessId(g_move_child)), "a process that has ended is not alive, although its handle is still open");
#endif
        call(cb_move_out, "{\"text\":\"crash\"}", NULL, NULL, NULL);
        ok(strcmp(move_result(), "failed") == 0 && !exists(file), "if it ends too early the tab stays here");
        put(file, "{}");
        args[2] = file;
        g_argc = 3;
        g_argv = args;
        moved_args();
        ok(g_moved && g_argc == 1, "--moved is not taken for a file to open");
        ok(strcmp(call(cb_move_state, "1", NULL, NULL, NULL), "failed") == 0, "the old window can give up waiting");
        ok(strcmp(call(cb_moved_done, NULL, NULL, NULL, NULL), "false") == 0 &&
           strcmp(call(cb_moved_claim, NULL, NULL, NULL, NULL), "null") == 0, "then the new one does not get the tab");
        g_moved = NULL;
        snprintf(keep, sizeof keep, "x/.sked-moved-12.txt");
        args[2] = keep;
        g_argc = 3;
        moved_args();
        ok(!g_moved && g_argc == 3, "other files are never taken for a moved tab");
        put(in_dir(".sked-moved-2000000001.json"), "{}");
        put(file, "{}");
        call(cb_recovery_claim, NULL, NULL, NULL, NULL);
        ok(!exists(in_dir(".sked-moved-2000000001.json")) && exists(file), "left-over files are cleaned up, others stay");
        remove_utf8(file);
    }

    /* --- files on the command line --- */
    {
        char *args[] = { "sked", "a b.txt", NULL, NULL };
        char *full;
#ifdef _WIN32
        args[2] = "C:\\x\\y.txt";
#else
        args[2] = "/x/y.txt";
#endif
        g_argc = 3;
        g_argv = args;
        r = call(cb_startup_files, NULL, NULL, NULL, NULL);
        ok(strncmp(r, "[\"a b.txt", 9) != 0 && strstr(r, "a b.txt\",\"") && strstr(r, "y.txt\"]"),
           "files on the command line are passed on in order, with full paths");
        full = absolute_path(args[2]);
        ok(full && strcmp(full, args[2]) == 0, "a full path stays as it is");
        free(full);
    }

    /* --- started in another directory --- */
    {
        char *args[] = { "sked", "a b.txt", NULL };
        char *before = absolute_path("a b.txt"), *here, dir[PATH_MAX * 3], want[PATH_MAX * 3 + 8];
#ifdef _WIN32
        wchar_t was[PATH_MAX];
        const char *sep = "\\";
        GetCurrentDirectoryW(PATH_MAX, was);
#else
        char was[PATH_MAX];
        const char *sep = "/";
        if (!getcwd(was, sizeof was)) was[0] = '\0';
#endif
        g_argc = 2;
        g_argv = args;
        ok(enter_own_folder(), "Sked goes to the folder of its program");
        here = absolute_path("x");
        exe_dir_utf8(dir, sizeof dir);
        snprintf(want, sizeof want, "%s%sx", dir, sep);
        ok(here && dir[0] && strcmp(here, want) == 0, "and is there");
        ok(before && strcmp(before, args[1]) == 0 && strcmp(before, want) != 0, "files to open are still those where it was started");
        free(args[1]);
        free(before);
        free(here);
        g_argc = 0;
#ifdef _WIN32
        SetCurrentDirectoryW(was);
#else
        ok(chdir(was) == 0, "(back again)");
#endif
    }

    /* --- noticing that a file changed --- */
    {
        char before[STAMP_MAX];
        put(in_dir("stamp.txt"), "one");
        snprintf(before, sizeof before, "%s", call(cb_file_stamp, in_dir("stamp.txt"), NULL, NULL, NULL));
        ok(strlen(before) > 3 && strcmp(before, call(cb_file_stamp, in_dir("stamp.txt"), NULL, NULL, NULL)) == 0,
           "the stamp of a file stays the same");
        ok(strstr(call(cb_read_file, in_dir("stamp.txt"), NULL, NULL, NULL), before) != NULL,
           "read_file reports the same stamp");
        r = call(cb_write_file, in_dir("stamp.txt"), "bmV3IHRleHQ=", NULL, NULL);
        ok(strstr(r, "stamp") && !strstr(r, before), "write_file reports a new one");
        snprintf(before, sizeof before, "%s", call(cb_file_stamp, in_dir("stamp.txt"), NULL, NULL, NULL));
        ok(strstr(call(cb_read_file, in_dir("stamp.txt"), NULL, NULL, NULL), before) != NULL,
           "and it is the one the file has afterwards");
        ok(strstr(call(cb_read_file, in_dir("stamp.txt"), "8", NULL, NULL), "\"size\":8,\"data\":\"bmV3IHRleHQ=\"") != NULL,
           "read_file reads a file that is not above the limit");
        {
            size_t n = 200000;
            char *big = (char *)malloc(n + 1);
            if (big) {
                memset(big, 'a', n);
                big[n] = '\0';
                put(in_dir("big.txt"), big);
                free(big);
            }
            r = call(cb_read_file, in_dir("big.txt"), "100000", NULL, NULL);
            ok(strstr(r, "\"size\":200000,") && strlen(r) > 87000 && strlen(r) < 88000, "and only the start of a larger one");
            r = call(cb_read_file, in_dir("big.txt"), NULL, NULL, NULL);
            ok(strstr(r, "\"size\":200000,") && strlen(r) > 266000, "without a limit it reads all");
            remove_utf8(in_dir("big.txt"));
        }
        remove_utf8(in_dir("stamp.txt"));
        ok(strcmp(call(cb_file_stamp, in_dir("stamp.txt"), NULL, NULL, NULL), "") == 0, "a deleted file has none");
        ok(strcmp(call(cb_file_stamp, "", NULL, NULL, NULL), "?") == 0, "without a path nothing is claimed");
    }

    /* --- the browser that shows Sked --- */
    {
        const char *file = in_dir("pick");
        char keep[4096];
        snprintf(keep, sizeof keep, "%s", file);
        {
            char *args[] = { "sked", "--pick-engine", NULL }, *files[] = { "sked", "a.txt", NULL };
            char **argv = g_argv;
            int argc = g_argc, is, isnt;
            g_argc = 2; g_argv = args;
            is = pick_args() && g_argc == 1;
            g_argc = 2; g_argv = files;
            isnt = !pick_args() && g_argc == 2;
            g_argc = argc; g_argv = argv;
            ok(is && isnt, "--pick-engine is not taken for a file");
        }
        config_set("engine", NULL);
        memset(g_installed, 0, sizeof g_installed);
#ifndef __APPLE__ /* a Mac always has Safari */
        ok(pick("1\n", keep) == 1 && !config_get("engine") && strstr(g_said, "None of the browsers"), "without a known browser there is nothing to pick");
#endif
        g_installed[Edge] = g_installed[Firefox] = 1;
        ok(pick("\n", keep) == 0 && !config_get("engine") && strstr(g_said, "* 1  Microsoft Edge\n") && strstr(g_said, "  2  Firefox (") &&
           strstr(g_said, "as it does now") && !strstr(g_said, "Chrome"), "the installed browsers are listed, with the one in use");
        g_best = Firefox;
        ok(pick("", keep) == 0 && strstr(g_said, "* 2  Firefox"), "a running one is in use first");
        g_best = AnyBrowser;
        ok(pick("2\r\n", keep) == 0 && config_get("engine") && strcmp(config_get("engine"), "firefox") == 0, "a number picks one");
        ok(pick("\n", keep) == 0 && strstr(g_said, "* 2  Firefox") && !strstr(g_said, "as it does now") && config_get("engine"), "it is kept if nothing is entered");
        ok(pick("17\n", keep) == 1 && pick("-1\n", keep) == 1 && pick("1x\n", keep) == 1 && strcmp(config_get("engine"), "firefox") == 0, "or if there is no such number");
        g_shown = -1; g_shown_any = 0;
        show_window(1);
        ok(g_shown == Firefox && !g_shown_any, "the window opens with it");
        ok(strstr(engine_json(), "\"name\":\"Firefox\",\"how\":\"chosen\"") != NULL, "which the About box can tell");
        config_set("engine", "edge");
        ok(strstr(engine_json(), "\"name\":\"Firefox\",\"how\":\"next\",\"chosen\":\"Microsoft Edge\"") != NULL, "also what comes next");
        config_set("engine", "firefox");
        g_installed[Firefox] = 0;
        g_shown = -1;
        show_window(1);
        ok(g_shown == Edge && !g_shown_any && strstr(engine_json(), "\"name\":\"Microsoft Edge\",\"how\":\"missing\",\"chosen\":\"Firefox\""),
           "or with another one once it is gone");
        g_installed[Edge] = 0;
        g_shown = -1;
        show_window(1);
        ok(g_shown == -1 && g_shown_any == 1 && !*engine_json(), "or with whatever WebUI finds");
        g_installed[Edge] = 1;
        config_set("engine", NULL);
        show_window(1);
        ok(g_shown == Edge && strstr(engine_json(), "\"how\":\"auto\""), "or with the one that Sked chooses");
        config_set("engine", "firefox");
        ok(pick("\n", keep) == 0 && strstr(g_said, "engine = firefox, which is not available") && strstr(g_said, "* 1  Microsoft Edge"), "and the list tells that");
        ok(pick("0\n", keep) == 0 && !config_get("engine"), "0 leaves the choice to Sked again");
    }

    /* --- the clipboard (never the real one) --- */
#ifdef _WIN32
    {
        static const wchar_t text[] = L"a \"b\"\r\n\t\x00E9\x4E2D";
        webui_event_t e;
        char *t = clipboard_utf8(text, sizeof text / sizeof *text), *cut = clipboard_utf8(text, 3), *none = clipboard_utf8(L"", 0);
        memset(&e, 0, sizeof e);
        ok(t && strcmp(t, "a \"b\"\r\n\t\xC3\xA9\xE4\xB8\xAD") == 0, "the text in the clipboard becomes UTF-8");
        ok(cut && strcmp(cut, "a \"") == 0 && none && !*none, "it ends where its memory ends, and can be empty");
        return_clipboard(&e, t);
        ok(g_reply && strncmp(g_reply, "{\"ok\":true,\"text\":\"a \\\"b\\\"", 26) == 0, "the page gets it as JSON");
        return_clipboard(&e, NULL);
        ok(g_reply && strcmp(g_reply, "{\"ok\":false}") == 0, "or learns that it cannot be read");
        free(t); free(cut); free(none);
    }
#else
    {
        /* programs of our own answer instead of the real ones */
        char path[PATH_MAX * 2], *old = getenv("PATH") ? strdup(getenv("PATH")) : NULL;
        char *display = getenv("DISPLAY") ? strdup(getenv("DISPLAY")) : NULL;
        char *wayland = getenv("WAYLAND_DISPLAY") ? strdup(getenv("WAYLAND_DISPLAY")) : NULL;
        const char *names[] = { "xclip", "pbpaste" };
        int i;
        snprintf(path, sizeof path, "%s:%s", g_dir, old ? old : "");
        setenv("PATH", path, 1);
        setenv("DISPLAY", ":test", 1);
        unsetenv("WAYLAND_DISPLAY");
        for (i = 0; i < 2; i++) { put(in_dir(names[i]), "#!/bin/sh\nprintf 'a \"b\"\\n\\303\\251\\n'\n"); chmod(in_dir(names[i]), 0700); }
        ok(strcmp(call(cb_read_clipboard, NULL, NULL, NULL, NULL), "{\"ok\":true,\"text\":\"a \\\"b\\\"\\n\xC3\xA9\\n\"}") == 0, "the text in the clipboard is read, with its last line end");
        for (i = 0; i < 2; i++) { put(in_dir(names[i]), "#!/bin/sh\nhead -c 300000 /dev/zero | tr '\\0' x\n"); chmod(in_dir(names[i]), 0700); }
        ok(strlen(call(cb_read_clipboard, NULL, NULL, NULL, NULL)) > 300000, "also a long one");
        for (i = 0; i < 2; i++) { put(in_dir(names[i]), "#!/bin/sh\nexit 1\n"); chmod(in_dir(names[i]), 0700); }
        ok(strcmp(call(cb_read_clipboard, NULL, NULL, NULL, NULL), "{\"ok\":true,\"text\":\"\"}") == 0, "it can be empty");
        for (i = 0; i < 2; i++) { put(in_dir(names[i]), "#!/bin/sh\nexit 127\n"); chmod(in_dir(names[i]), 0700); }
        ok(strcmp(call(cb_read_clipboard, NULL, NULL, NULL, NULL), "{\"ok\":false}") == 0, "and it tells if it cannot be read");
        for (i = 0; i < 2; i++) remove_utf8(in_dir(names[i]));
        if (old) setenv("PATH", old, 1);
        if (display) setenv("DISPLAY", display, 1); else unsetenv("DISPLAY");
        if (wayland) setenv("WAYLAND_DISPLAY", wayland, 1);
        free(old); free(display); free(wayland);
    }
#endif

    /* --- show in folder (without opening one on Windows) --- */
    ok(strcmp(call(cb_show_in_folder, in_dir("nowhere.txt"), NULL, NULL, NULL), "gone") == 0, "a missing file is not shown in its folder");
    ok(strcmp(call(cb_show_in_folder, "", NULL, NULL, NULL), "failed") == 0, "nor nothing at all");
    ok(strcmp(call(cb_open_in_browser, in_dir("nowhere.html"), NULL, NULL, NULL), "gone") == 0, "a missing file is not opened in the browser");
    put(in_dir("a, b.txt"), "one");
#ifdef _WIN32
    {
        char uri[PATH_MAX * 3];
        wchar_t exe[PATH_MAX];
        ok(file_uri("C:\\a b\\\xC3\xA9#%.html", uri, sizeof uri) && strcmp(uri, "file:///C:/a%20b/%C3%A9%23%25.html") == 0, "a path becomes a URI");
        ok(file_uri("\\\\srv\\x\\a.html", uri, sizeof uri) && strcmp(uri, "file://srv/x/a.html") == 0, "also one on another computer");
        if (browser_path(exe, PATH_MAX)) printf("     the browser: %ls\n", wcsrchr(exe, L'\\') + 1);
    }
    {
        LPITEMIDLIST item;
        wchar_t back[MAX_PATH], want[PATH_MAX], full[PATH_MAX];
        int com = SUCCEEDED(CoInitialize(NULL));
        item = folder_item(in_dir("a, b.txt"));
        utf8_to_wide(in_dir("a, b.txt"), want, PATH_MAX);
        GetFullPathNameW(want, PATH_MAX, full, NULL);
        ok(item && SHGetPathFromIDListW(item, back) && _wcsicmp(back, full) == 0, "the shell finds a file with a comma, a space and non-ASCII in its path");
        if (item) ILFree(item);
        ok(!folder_item(in_dir("nowhere.txt")), "but not a missing one");
        if (com) CoUninitialize();
    }
    /* --- dropped files: the drop target is called as Windows does it; no window is shown --- */
    {
        LPITEMIDLIST folder = folder_item(g_dir), one = folder_item(in_dir("a, b.txt")), two;
        LPCITEMIDLIST both[2];
        IDataObject *data = NULL;
        POINTL pt = { 0, 0 };
        DWORD effect;
        char *esc = json_escape(g_dir), want[PATH_MAX];
        IDropTarget *t = &g_drop_target;
        put(in_dir("\xC3\xA9\xE4\xB8\xAD.txt"), "two");
        two = folder_item(in_dir("\xC3\xA9\xE4\xB8\xAD.txt"));
        ok(cover_create() && !IsWindowVisible(g_cover), "the window that catches drops is there, but hidden");
        both[0] = one ? ILFindLastID(one) : NULL;
        both[1] = two ? ILFindLastID(two) : NULL;
        if (folder && one && two && esc && SUCCEEDED(SHCreateDataObject(folder, 2, both, NULL, &IID_IDataObject, (void **)&data))) {
            effect = DROPEFFECT_COPY | DROPEFFECT_MOVE | DROPEFFECT_LINK;
            t->lpVtbl->DragEnter(t, data, MK_LBUTTON, pt, &effect);
            ok(effect == DROPEFFECT_COPY, "dropped files are copied, never moved");
            effect = DROPEFFECT_MOVE;
            t->lpVtbl->DragOver(t, MK_LBUTTON, pt, &effect);
            ok(effect == DROPEFFECT_NONE, "not even if nothing else is allowed");
            effect = DROPEFFECT_COPY;
            t->lpVtbl->Drop(t, data, 0, pt, &effect);
            {
                const char *at = g_script ? strstr(g_script, "a, b.txt\",\"") : NULL;
                const char *next = at ? strstr(at, "\xC3\xA9\xE4\xB8\xAD.txt\"])") : NULL;
                snprintf(want, sizeof want, "skedDropped([\"");
                ok(next && strncmp(g_script, want, strlen(want)) == 0 && strstr(g_script, ":\\\\"), "the page gets their full paths");
                if (!next) printf("      %s\n", g_script ? g_script : "(nothing)");
            }
            data->lpVtbl->Release(data);
        } else ok(0, "two files are dragged");
        call(cb_drag_entered, "no such window", NULL, NULL, NULL);
        {
            MSG msg;
            while (PeekMessageW(&msg, g_cover, 0, 0, PM_REMOVE)) DispatchMessageW(&msg);
        }
        ok(!IsWindowVisible(g_cover), "without a drag nothing is covered");
        remove_utf8(in_dir("\xC3\xA9\xE4\xB8\xAD.txt"));
        free(esc);
        if (folder) ILFree(folder);
        if (one) ILFree(one);
        if (two) ILFree(two);
        RevokeDragDrop(g_cover);
        DestroyWindow(g_cover);
        g_cover = NULL;
        OleUninitialize();
    }
#elif !defined(__APPLE__)
    {
        char uri[PATH_MAX * 3], path[PATH_MAX * 4];
        const char *old = getenv("PATH");
        ok(file_uri("/a b,c/\xC3\xA9%.txt", uri, sizeof uri) && strcmp(uri, "file:///a%20b%2Cc/%C3%A9%25.txt") == 0, "a path becomes a URI");
        /* a dbus-send of our own notes what it gets */
        put(in_dir("dbus-send"), "#!/bin/sh\necho \"$6\" > \"$HOME/asked\"\n");
        chmod(in_dir("dbus-send"), 0700);
        snprintf(path, sizeof path, "%s:%s", g_dir, old ? old : "");
        setenv("PATH", path, 1);
        r = call(cb_show_in_folder, in_dir("a, b.txt"), NULL, NULL, NULL);
        ok(strcmp(r, "ok") == 0 && exists(in_dir("asked")), "the file manager is asked to show the file");
        file_uri(in_dir("a, b.txt"), uri, sizeof uri);
        snprintf(path, sizeof path, "array:string:%s\n", uri);
        ok(holds(in_dir("asked"), path), "by its URI");
        /* and so does an xdg-open */
        put(in_dir("xdg-open"), "#!/bin/sh\necho \"$1\" > \"$HOME/opened\"\n");
        chmod(in_dir("xdg-open"), 0700);
        r = call(cb_open_in_browser, in_dir("a, b.txt"), NULL, NULL, NULL);
        for (int i = 0; i < 40 && !exists(in_dir("opened")); i++) usleep_50ms();
        usleep_50ms();
        snprintf(path, sizeof path, "%s\n", uri);
        ok(strcmp(r, "ok") == 0 && holds(in_dir("opened"), path), "the browser gets the URI of the file");
        remove_utf8(in_dir("xdg-open"));
        remove_utf8(in_dir("opened"));
        remove_utf8(in_dir("dbus-send"));
        remove_utf8(in_dir("asked"));
    }
#endif
    remove_utf8(in_dir("a, b.txt"));

    /* --- run commands (the temp path contains a space) --- */
    r = call(cb_run_filter, COPY_CMD, "abc", "0", "20");
    ok(strstr(r, "\"code\":0") && strstr(r, "\"YWJj\""), "a run command works with a space in the temp path");
    {
        time_t t0 = time(NULL);
        r = call(cb_run_filter, SLOW_CMD, "abc", "0", "1");
        ok(strstr(r, "stopped after 1 seconds") && time(NULL) - t0 < 10, "a hanging run command is stopped after the timeout");
    }
    {
        char *s = subst_paths("x ${IN} \"${OUT}\"", "/a b/in", "/a b/out");
        ok(s && strcmp(s, "x \"/a b/in\" \"/a b/out\"") == 0, "paths are quoted unless already inside quotes");
        free(s);
        s = subst_paths("x ${IN}>${OUT}", "/t/in", "/t/out");
        ok(s && strcmp(s, "x /t/in>/t/out") == 0, "plain paths stay unquoted");
        free(s);
    }
#ifndef _WIN32
    {
        char out[256];
        int code = dialog_with_name("printf %s ", "a'b $(echo HACKED) `id` \"c\".txt", "", out, sizeof out);
        ok(code == 0 && strcmp(out, "a'b $(echo HACKED) `id` \"c\".txt") == 0,
           "a file name cannot inject shell commands into the save dialog");
    }
#endif

    printf("\n%d/%d native checks passed\n", checks - failures, checks);
    return failures ? 1 : 0;
}
