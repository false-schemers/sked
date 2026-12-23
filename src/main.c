/*
 * main.c — C99 + WebUI shell for the Sked editor.
 *
 * Deliberately minimal: all editing state lives in JavaScript.
 * This file only provides native file operations as WebUI bindings:
 *   read_file(path)            -> {"ok":true,"data":"<base64>"}
 *   write_file(path, base64)   -> {"ok":true}
 *   list_dir(path)             -> ["name1","name2",...]
 *   open_dialog()              -> "/chosen/path" or ""
 *   save_dialog(suggested)     -> "/chosen/path" or ""
 *   startup_files()            -> ["argv1","argv2",...]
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

#ifdef _WIN32
#include <windows.h>
#include <commdlg.h>
#else
#include <dirent.h>
#include <sys/stat.h>
#endif

#ifndef PATH_MAX
#define PATH_MAX 4096
#endif

static int g_argc = 0;
static char **g_argv = NULL;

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
        unsigned int a = i < len ? data[i++] : 0;
        unsigned int b = i < len ? data[i++] : 0;
        unsigned int c = i < len ? data[i++] : 0;
        unsigned int n = (a << 16) | (b << 8) | c;
        int rem = (int)(len - (i - 3));
        out[j++] = tbl[(n >> 18) & 63];
        out[j++] = tbl[(n >> 12) & 63];
        out[j++] = rem > 1 ? tbl[(n >> 6) & 63] : '=';
        out[j++] = rem > 0 ? tbl[n & 63] : '=';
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
    f = fopen(path, "rb");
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
    f = fopen(path, "wb");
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
        char pattern[PATH_MAX];
        WIN32_FIND_DATAA fd;
        HANDLE h;
        snprintf(pattern, sizeof pattern, "%s\\*", path);
        h = FindFirstFileA(pattern, &fd);
        if (h != INVALID_HANDLE_VALUE) {
            do {
                char *esc;
                size_t elen;
                if (strcmp(fd.cFileName, ".") == 0 || strcmp(fd.cFileName, "..") == 0) continue;
                if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
                esc = json_escape(fd.cFileName);
                if (!esc) continue;
                elen = strlen(esc);
                while (used + elen + 4 > cap) { cap *= 2; out = (char *)realloc(out, cap); }
                if (used > 1) out[used++] = ',';
                out[used++] = '"';
                memcpy(out + used, esc, elen); used += elen;
                out[used++] = '"';
                free(esc);
            } while (FindNextFileA(h, &fd));
            FindClose(h);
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

/* ---------------- native file dialogs ---------------- */

#ifdef _WIN32
static void cb_open_dialog(webui_event_t *e) {
    char file[PATH_MAX] = "";
    OPENFILENAMEA ofn;
    memset(&ofn, 0, sizeof ofn);
    ofn.lStructSize = sizeof ofn;
    ofn.lpstrFile = file;
    ofn.nMaxFile = sizeof file;
    ofn.lpstrFilter = "All Files\0*.*\0Scheme\0*.scm;*.ss;*.sch\0Text\0*.txt\0";
    ofn.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST;
    webui_return_string(e, GetOpenFileNameA(&ofn) ? file : "");
}

static void cb_save_dialog(webui_event_t *e) {
    const char *suggested = webui_get_string_at(e, 0);
    char file[PATH_MAX] = "";
    OPENFILENAMEA ofn;
    memset(&ofn, 0, sizeof ofn);
    ofn.lStructSize = sizeof ofn;
    ofn.lpstrFile = file;
    ofn.nMaxFile = sizeof file;
    ofn.lpstrFilter = "All Files\0*.*\0";
    ofn.lpstrDefExt = "txt";
    ofn.Flags = OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST;
    if (suggested && *suggested) snprintf(file, sizeof file, "%s", suggested);
    webui_return_string(e, GetSaveFileNameA(&ofn) ? file : "");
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
        char *esc = json_escape(g_argv[i]);
        size_t elen;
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

    win = webui_new_window();
    webui_set_size(win, 900, 650);
    /* (webui_set_minimum_size exists only in WebUI >= 2.5; skipped so this
       builds against the stable 2.4.2 release) */

    /* Optional: pin the HTTP port (useful for headless or remote use):
         SKED_PORT=9090 ./sked */
    {
        const char *port = getenv("SKED_PORT");
        if (port && *port) webui_set_port(win, (size_t)atoi(port));
    }

    webui_bind(win, "read_file", cb_read_file);
    webui_bind(win, "write_file", cb_write_file);
    webui_bind(win, "list_dir", cb_list_dir);
    webui_bind(win, "open_dialog", cb_open_dialog);
    webui_bind(win, "save_dialog", cb_save_dialog);
    webui_bind(win, "startup_files", cb_startup_files);

    /* Served from the current working directory (the repository root):
       the UI page is ui/index.html; grammars/ and themes/ (the extension
       mechanism) are one level up, reachable via relative URLs. */
    webui_show(win, "ui/index.html");
    webui_wait();
    webui_clean();
    return 0;
}
