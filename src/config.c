/*
 * config.c — the Sked configuration file (see config.h).
 *
 * The whole file is small, so it is loaded into memory at startup and
 * rewritten in full after every change. Hand edits therefore take effect
 * at the next launch; comments in the file are replaced by a fresh header
 * when the editor writes it, but unknown [settings] keys are preserved
 * (kept in load order), so custom values survive.
 */
#ifdef _MSC_VER
#define _CRT_SECURE_NO_WARNINGS /* fopen/sprintf/... are fine C99 here */
#endif

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "config.h"
#include "utf8file.h"

#define CONFIG_PATH_MAX 4096

typedef struct { char *key; char *value; } setting_t;

static setting_t g_settings[64];
static int g_nsettings = 0;

static char *g_recent[SKED_RECENT_MAX];
static int g_nrecent = 0;

#define SKED_SELECTION_MAX 64
/* Raw [selection] lines, stored verbatim (comments included) and in order,
 * so hand-written command definitions and their comments survive rewrites. */
static char *g_selection[SKED_SELECTION_MAX];
static int g_nselection = 0;

static char g_store[CONFIG_PATH_MAX] = "";

/* ---------------- small helpers ---------------- */

static char *rdup(const char *s) {
    size_t n = strlen(s) + 1;
    char *p = (char *)malloc(n);
    if (p) memcpy(p, s, n);
    return p;
}

static int same_path(const char *a, const char *b) {
#ifdef _WIN32
    /* _stricmp lives in <string.h> on every MSVC; MinGW has it too */
    return _stricmp(a, b) == 0;
#else
    return strcmp(a, b) == 0;
#endif
}

/* trim leading/trailing whitespace in place; returns s */
static char *trim(char *s) {
    char *e;
    while (*s == ' ' || *s == '\t') s++;
    e = s + strlen(s);
    while (e > s && (e[-1] == ' ' || e[-1] == '\t' || e[-1] == '\n' || e[-1] == '\r')) *--e = '\0';
    return s;
}

static int setting_find(const char *key) {
    int i;
    for (i = 0; i < g_nsettings; i++)
        if (strcmp(g_settings[i].key, key) == 0) return i;
    return -1;
}

static int recent_find(const char *path) {
    int i;
    for (i = 0; i < g_nrecent; i++)
        if (same_path(g_recent[i], path)) return i;
    return -1;
}

static void clear_all(void) {
    int i;
    for (i = 0; i < g_nsettings; i++) { free(g_settings[i].key); free(g_settings[i].value); }
    g_nsettings = 0;
    for (i = 0; i < g_nrecent; i++) free(g_recent[i]);
    g_nrecent = 0;
    for (i = 0; i < g_nselection; i++) free(g_selection[i]);
    g_nselection = 0;
}

/* ---------------- save / load ---------------- */

static void save(void) {
    FILE *f;
    int i;
    if (!g_store[0]) return; /* memory-only mode */
    f = fopen_utf8(g_store, "rb");
    if (f) { fclose(f); config_reload_selection(); } /* never clobber hand edits */
    f = fopen_utf8(g_store, "wb");
    if (!f) return;          /* persistence is best-effort, never fatal */
    fputs("# Sked configuration file\n"
          "#\n"
          "# Sked reads this file at startup and rewrites it when you change\n"
          "# settings in the editor. To change settings by hand, edit the\n"
          "# values below and restart Sked. Unknown keys are preserved when\n"
          "# the editor writes the file; hand-written comments are not —\n"
          "# except inside [selection], which is kept exactly as written.\n"
          "#\n"
          "# [settings] keys (all values are strings):\n"
          "#   theme        file name of a stylesheet in themes/\n"
          "#                (scheme-light.css, scheme-dark.css, ...)\n"
          "#   fontSize     editor font size in pixels (8..40)\n"
          "#   indentSize   spaces per indent for Tab/Shift-Tab (2, 4 or 8)\n"
          "#   wordWrap     true | false\n"
          "#   lineNumbers  true | false\n"
          "#   statusBar    true | false\n"
          "#   selectionEmbellishment  true | false (allow the browser's\n"
          "#                selection popups, e.g. Rewrite with Copilot)\n"
          "#   selectionTimeout  reserved (run commands execute via system()\n"
          "#                and are not currently interrupted)\n"
          "#   selectionOutputLimit  max bytes read from a run command's\n"
          "#                ${OUT} file (default 1048576, 0 = unlimited)\n"
          "#\n"
          "# [selection] configures the Selection menu, one command per line\n"
          "# (this section is preserved verbatim, comments included):\n"
          "#   <id>: <Menu Name> [<Shortcut>] = <definition>\n"
          "# The id is a number starting from 0 and sets the menu order;\n"
          "# the shortcut is optional, shown as written and bound as that\n"
          "# key combo, e.g. [Ctrl+Alt+U]; the definition is either a\n"
          "# predefined symbol — lowercase, uppercase, titlecase, trim-eol,\n"
          "# trim, sort-asc, sort-desc, reverse-lines — or an external\n"
          "# command: the word run, then the command line as written (no\n"
          "# quoting): the selection goes into the file ${IN}, the command\n"
          "# writes the replacement to ${OUT}; ${COL} is the 0-based column\n"
          "# of the selection start and ${ARGS} asks the user for text to\n"
          "# insert before running. Example:\n"
          "#   2: Reverse = run rev ${IN} > ${OUT}\n"
          "#\n"
          "# [recent] holds the Open Recent list, one path per line,\n"
          "# most recently used first (at most 10); the editor manages it.\n"
          "\n", f);
    fputs("[settings]\n", f);
    for (i = 0; i < g_nsettings; i++)
        fprintf(f, "%s = %s\n", g_settings[i].key, g_settings[i].value);
    fputs("\n[selection]\n", f);
    for (i = 0; i < g_nselection; i++)
        fprintf(f, "%s\n", g_selection[i]);
    fputs("\n[recent]\n", f);
    for (i = 0; i < g_nrecent; i++)
        fprintf(f, "%s\n", g_recent[i]);
    fclose(f);
}

/* Re-read ONLY the [selection] section from the store file. Hand edits to
 * the section therefore show up live (the UI re-reads the config whenever
 * the Selection menu opens), and a settings/recent rewrite can never
 * clobber freshly hand-written command lines. If the file cannot be read,
 * what is in memory stays (e.g. the first-run seeds before the file
 * exists); a file without a [selection] section yields an empty list. */
void config_reload_selection(void) {
    FILE *f;
    char line[CONFIG_PATH_MAX];
    int section = 0, first = 1, n = 0, i;
    char *tmp[SKED_SELECTION_MAX];
    if (!g_store[0]) return;
    f = fopen_utf8(g_store, "rb");
    if (!f) return;
    while (fgets(line, (int)sizeof line, f)) {
        char *s = line;
        if (first) {
            first = 0;
            if ((unsigned char)s[0] == 0xEF && (unsigned char)s[1] == 0xBB &&
                (unsigned char)s[2] == 0xBF) s += 3;
        }
        s = trim(s);
        if (!*s) continue;
        if (*s == '[') {
            if (strcmp(s, "[settings]") == 0) section = 1;
            else if (strcmp(s, "[recent]") == 0) section = 2;
            else if (strcmp(s, "[selection]") == 0) section = 3;
            else section = 0;
            continue;
        }
        if (section == 3 && n < SKED_SELECTION_MAX) {
            char *copy = rdup(s);
            if (!copy) break;
            tmp[n++] = copy;
        }
    }
    fclose(f);
    for (i = 0; i < g_nselection; i++) free(g_selection[i]);
    for (i = 0; i < n; i++) g_selection[i] = tmp[i];
    g_nselection = n;
}

static int load(void) {
    FILE *f;
    char line[CONFIG_PATH_MAX];
    int section = 0; /* 0 = none yet, 1 = settings, 2 = recent, 3 = selection */
    int first = 1;
    clear_all();
    if (!g_store[0]) return 0;
    f = fopen_utf8(g_store, "rb");
    if (!f) return 0;
    while (fgets(line, (int)sizeof line, f)) {
        char *s = line;
        /* tolerate a UTF-8 BOM (some Windows editors add one on save) */
        if (first) {
            first = 0;
            if ((unsigned char)s[0] == 0xEF && (unsigned char)s[1] == 0xBB &&
                (unsigned char)s[2] == 0xBF) s += 3;
        }
        s = trim(s);
        if (!*s) continue;
        if (*s == '[') {
            if (strcmp(s, "[settings]") == 0) section = 1;
            else if (strcmp(s, "[recent]") == 0) section = 2;
            else if (strcmp(s, "[selection]") == 0) section = 3;
            else section = 0; /* unknown section: ignored on read */
            continue;
        }
        if (*s == '#' || *s == ';') {
            /* comments are dropped everywhere except inside [selection],
               which the editor preserves verbatim */
            if (section == 3 && g_nselection < SKED_SELECTION_MAX) {
                char *copy = rdup(s);
                if (!copy) break;
                g_selection[g_nselection++] = copy;
            }
            continue;
        }
        if (section == 1) {
            char *eq = strchr(s, '=');
            if (eq) {
                char *key, *value;
                *eq = '\0';
                key = trim(s);
                value = trim(eq + 1);
                if (*key && g_nsettings < (int)(sizeof g_settings / sizeof g_settings[0])) {
                    int i = setting_find(key);
                    if (i >= 0) { /* last one wins, like hand editors expect */
                        free(g_settings[i].value);
                        g_settings[i].value = rdup(value);
                    } else {
                        g_settings[g_nsettings].key = rdup(key);
                        g_settings[g_nsettings].value = rdup(value);
                        g_nsettings++;
                    }
                }
            }
        } else if (section == 2) {
            if (g_nrecent < SKED_RECENT_MAX && recent_find(s) < 0) {
                char *copy = rdup(s);
                if (!copy) break;
                g_recent[g_nrecent++] = copy;
            }
        } else if (section == 3) {
            /* stored verbatim, comments included, order preserved */
            if (*s && g_nselection < SKED_SELECTION_MAX) {
                char *copy = rdup(s);
                if (!copy) break;
                g_selection[g_nselection++] = copy;
            }
        }
    }
    fclose(f);
    return 1;
}

/* ---------------- public API ---------------- */

/* First run (no config file yet): seed the [selection] section with the
 * two default transforms and create the file. The defaults live in the
 * GENERATED FILE only — the editor itself hardwires nothing: an existing
 * config without a [selection] section gets an empty Selection menu. */
void config_defaults_first_run(void) {
    if (g_nselection == 0 && g_nsettings == 0 && g_nrecent == 0) {
        g_selection[g_nselection++] = rdup("0: Convert to lowercase = lowercase");
        g_selection[g_nselection++] = rdup("1: Convert to UPPERCASE = uppercase");
        save();
    }
}

int config_init(const char *store_path) {
    if (store_path && *store_path) {
        snprintf(g_store, sizeof g_store, "%s", store_path);
    } else {
        g_store[0] = '\0';
    }
    return load();
}

const char *config_path(void) {
    return g_store;
}

const char *config_get(const char *key) {
    int i;
    if (!key || !*key) return NULL;
    i = setting_find(key);
    return i >= 0 ? g_settings[i].value : NULL;
}

void config_set(const char *key, const char *value) {
    int i;
    if (!key || !*key) return;
    i = setting_find(key);
    if (!value) { /* remove */
        if (i >= 0) {
            free(g_settings[i].key); free(g_settings[i].value);
            for (; i < g_nsettings - 1; i++) g_settings[i] = g_settings[i + 1];
            g_nsettings--;
        }
        save();
        return;
    }
    if (i >= 0) {
        if (strcmp(g_settings[i].value, value) == 0) return; /* unchanged: no write */
        free(g_settings[i].value);
        g_settings[i].value = rdup(value);
    } else {
        if (g_nsettings >= (int)(sizeof g_settings / sizeof g_settings[0])) return;
        g_settings[g_nsettings].key = rdup(key);
        g_settings[g_nsettings].value = rdup(value);
        g_nsettings++;
    }
    save();
}

int config_recent_count(void) {
    return g_nrecent;
}

const char *config_recent_get(int i) {
    if (i < 0 || i >= g_nrecent) return NULL;
    return g_recent[i];
}

void config_recent_touch(const char *path) {
    int i;
    char *copy;
    if (!path || !*path) return;
    i = recent_find(path);
    if (i == 0) return; /* already most recent: nothing to do */
    if (i > 0) {
        copy = g_recent[i];
        for (; i > 0; i--) g_recent[i] = g_recent[i - 1];
        g_recent[0] = copy;
    } else {
        copy = rdup(path);
        if (!copy) return;
        if (g_nrecent == SKED_RECENT_MAX) { /* drop the oldest */
            free(g_recent[g_nrecent - 1]);
            g_nrecent--;
        }
        for (i = g_nrecent; i > 0; i--) g_recent[i] = g_recent[i - 1];
        g_recent[0] = copy;
        g_nrecent++;
    }
    save();
}

void config_recent_remove(const char *path) {
    int i;
    if (!path || !*path) return;
    i = recent_find(path);
    if (i < 0) return;
    free(g_recent[i]);
    for (; i < g_nrecent - 1; i++) g_recent[i] = g_recent[i + 1];
    g_nrecent--;
    save();
}

void config_recent_clear(void) {
    while (g_nrecent > 0) {
        g_nrecent--;
        free(g_recent[g_nrecent]);
    }
    save();
}

int config_import_recent_file(const char *path) {
    FILE *f;
    char line[CONFIG_PATH_MAX];
    int added = 0;
    /* collect first (the file is most-recent-first), then touch oldest
     * first so the stored order is preserved */
    char *lines[SKED_RECENT_MAX * 2];
    int n = 0, i;
    if (!path || !*path) return 0;
    f = fopen_utf8(path, "rb");
    if (!f) return 0;
    while (n < (int)(sizeof lines / sizeof lines[0]) && fgets(line, (int)sizeof line, f)) {
        char *s = trim(line);
        char *copy;
        if (!*s) continue;
        if (recent_find(s) >= 0) continue;
        copy = rdup(s);
        if (!copy) break;
        lines[n++] = copy;
    }
    fclose(f);
    for (i = n - 1; i >= 0; i--) { /* oldest first -> prepends restore order */
        if (recent_find(lines[i]) < 0) { config_recent_touch(lines[i]); added++; }
        free(lines[i]);
    }
    return added;
}

/* ---------------- JSON ---------------- */

/* JSON-escape into a malloc'd buffer (same rules as main.c). */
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

/* append escaped string to a growing buffer */
static int jappend(char **out, size_t *used, size_t *cap, const char *s) {
    size_t elen = strlen(s);
    while (*used + elen + 2 > *cap) {
        char *n = (char *)realloc(*out, *cap * 2);
        if (!n) return 0;
        *out = n; *cap *= 2;
    }
    memcpy(*out + *used, s, elen);
    *used += elen;
    return 1;
}

char *config_settings_json(void) {
    size_t cap = 128, used = 1;
    char *out = (char *)malloc(cap);
    int i;
    if (!out) return NULL;
    out[0] = '{';
    for (i = 0; i < g_nsettings; i++) {
        char *ek = json_escape(g_settings[i].key);
        char *ev = json_escape(g_settings[i].value);
        int ok_;
        if (!ek || !ev) { free(ek); free(ev); free(out); return NULL; }
        if (i > 0 && !jappend(&out, &used, &cap, ",")) { free(ek); free(ev); free(out); return NULL; }
        ok_ = jappend(&out, &used, &cap, "\"") && jappend(&out, &used, &cap, ek) &&
              jappend(&out, &used, &cap, "\":\"") && jappend(&out, &used, &cap, ev) &&
              jappend(&out, &used, &cap, "\"");
        free(ek); free(ev);
        if (!ok_) { free(out); return NULL; }
    }
    if (!jappend(&out, &used, &cap, "}")) { free(out); return NULL; }
    out[used] = '\0';
    return out;
}

char *config_selection_json(void) {
    size_t cap = 128, used = 1;
    char *out = (char *)malloc(cap);
    int i;
    if (!out) return NULL;
    out[0] = '[';
    for (i = 0; i < g_nselection; i++) {
        char *esc = json_escape(g_selection[i]);
        int ok_;
        if (!esc) { free(out); return NULL; }
        if (i > 0 && !jappend(&out, &used, &cap, ",")) { free(esc); free(out); return NULL; }
        ok_ = jappend(&out, &used, &cap, "\"") && jappend(&out, &used, &cap, esc) &&
              jappend(&out, &used, &cap, "\"");
        free(esc);
        if (!ok_) { free(out); return NULL; }
    }
    if (!jappend(&out, &used, &cap, "]")) { free(out); return NULL; }
    out[used] = '\0';
    return out;
}

char *config_recent_json(void) {
    size_t cap = 128, used = 1;
    char *out = (char *)malloc(cap);
    int i;
    if (!out) return NULL;
    out[0] = '[';
    for (i = 0; i < g_nrecent; i++) {
        char *esc = json_escape(g_recent[i]);
        int ok_;
        if (!esc) { free(out); return NULL; }
        if (i > 0 && !jappend(&out, &used, &cap, ",")) { free(esc); free(out); return NULL; }
        ok_ = jappend(&out, &used, &cap, "\"") && jappend(&out, &used, &cap, esc) &&
              jappend(&out, &used, &cap, "\"");
        free(esc);
        if (!ok_) { free(out); return NULL; }
    }
    if (!jappend(&out, &used, &cap, "]")) { free(out); return NULL; }
    out[used] = '\0';
    return out;
}
