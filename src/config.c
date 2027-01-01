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

#if !defined(_WIN32) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L /* utf8file.h: lstat/fsync/fileno */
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

/* The default lines of the sections below. Those of [characters] are in UTF-8
 * whatever the compiler takes the source for: a copy of DEFAULTS in
 * ui/characters.js, compared by test/characters-test.js. */
static const char *const SELECTION[] = {
    "0: Convert to lowercase = lowercase",
    "1: Convert to UPPERCASE = uppercase"
};
static const char *const CHARACTERS[] = {
    "m = \342\200\224",
    "n = \342\200\223",
    ". = \342\200\246",
    "b = \342\200\242",
    "s = \302\247",
    "k = U+00A0 (nbsp)",
    "t = U+0009 (Tab)",
    "",
    "' = \342\200\234\342\200\235",
    "q = \342\200\230\342\200\231",
    "f = \302\253\302\273",
    "[ = \342\200\234",
    "] = \342\200\235",
    "` = \342\200\230",
    ", = \342\200\231",
    "",
    "x = \303\227",
    "/ = \303\267",
    "= = \342\211\240",
    "- = \342\210\222",
    "p = \302\261",
    "l = \342\211\244",
    "g = \342\211\245",
    "w = \342\211\210",
    "i = \342\210\236",
    "r = \342\210\232",
    "z = \342\210\221",
    "j = \342\210\253",
    "o = \302\260",
    "",
    "4 = \342\206\220",
    "6 = \342\206\222",
    "8 = \342\206\221",
    "2 = \342\206\223",
    "a = \316\261",
    "d = \316\224",
    "3 = \317\200",
    "u = \302\265",
    "e = \342\202\254",
    "c = \302\251"
};

/* Sections whose lines are stored as written (comments included) and in order,
 * so that hand-written lines survive rewrites. One that the file does not have
 * is added with its default lines at startup, see config_add_missing_sections();
 * so a new section only needs an entry here. One without default lines is
 * optional and not added. One that is there stays as it is, even if it is empty. */
typedef struct {
    const char *header;
    int blanks;                   /* are blank lines kept? */
    const char *const *defaults;
    int ndefaults;
    char **lines;
    int n;
    int present;                  /* in the file, or added */
} section_t;

#define LINES(list) list, (int)(sizeof list / sizeof list[0])
enum { SEC_EXTENSIONS, SEC_SELECTION, SEC_CHARACTERS, SECTIONS };
static section_t g_sections[SECTIONS] = { /* in the order they are written */
    { "[extensions]", 1, NULL, 0, NULL, 0, 0 }, /* optional: never added */
    { "[selection]", 0, LINES(SELECTION), NULL, 0, 0 },
    { "[characters]", 1, LINES(CHARACTERS), NULL, 0, 0 } /* a blank line starts a new row */
};

static char g_store[CONFIG_PATH_MAX] = "";

/* The setting that another program run changes, sked --pick-engine. A Sked that
 * is running must not write back the one it has read at its start. */
#define ENGINE_KEY "engine"
static int g_engine_set = 0; /* being changed here just now */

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

/* Append a copy of s to a growing string list; returns 0 on out-of-memory. */
static int list_push(char ***list, int *n, const char *s) {
    char *copy;
    if (*n % 32 == 0) { /* capacity always is the next multiple of 32 */
        char **bigger = (char **)realloc(*list, sizeof(char *) * (size_t)(*n + 32));
        if (!bigger) return 0;
        *list = bigger;
    }
    copy = rdup(s);
    if (!copy) return 0;
    (*list)[(*n)++] = copy;
    return 1;
}

static void list_free(char ***list, int *n) {
    int i;
    for (i = 0; i < *n; i++) free((*list)[i]);
    free(*list);
    *list = NULL;
    *n = 0;
}

/* cut an inline comment off a [settings] value: a '#' at the start or
 * after whitespace, up to the end of the line */
static void strip_comment(char *s) {
    char *p;
    for (p = s; *p; p++) {
        if (*p == '#' && (p == s || p[-1] == ' ' || p[-1] == '\t')) { *p = '\0'; return; }
    }
}

static int setting_find(const char *key) {
    int i;
    for (i = 0; i < g_nsettings; i++)
        if (strcmp(g_settings[i].key, key) == 0) return i;
    return -1;
}

/* Change a setting in memory; a NULL value removes it. Returns 1 if anything changed. */
static int setting_put(const char *key, const char *value) {
    int i = setting_find(key);
    if (!value) {
        if (i < 0) return 0;
        free(g_settings[i].key); free(g_settings[i].value);
        for (; i < g_nsettings - 1; i++) g_settings[i] = g_settings[i + 1];
        g_nsettings--;
        return 1;
    }
    if (i >= 0) {
        if (strcmp(g_settings[i].value, value) == 0) return 0;
        free(g_settings[i].value);
        g_settings[i].value = rdup(value);
        return 1;
    }
    if (g_nsettings >= (int)(sizeof g_settings / sizeof g_settings[0])) return 0;
    g_settings[g_nsettings].key = rdup(key);
    g_settings[g_nsettings].value = rdup(value);
    g_nsettings++;
    return 1;
}

static int recent_find(const char *path) {
    int i;
    for (i = 0; i < g_nrecent; i++)
        if (same_path(g_recent[i], path)) return i;
    return -1;
}

/* What is read after a line with a header: settings, recent, an entry of
 * g_sections, or an unknown section, which is ignored. */
enum { IN_UNKNOWN = -1, IN_SETTINGS = -2, IN_RECENT = -3, NO_HEADER = -4 };

/* Which section starts with this line, or NO_HEADER: it is a line of the
 * current one. (The key [ is allowed in [characters].) */
static int section_of(const char *s, int current) {
    int i;
    if (*s != '[' || (current == SEC_CHARACTERS && strchr(s, '='))) return NO_HEADER;
    if (strcmp(s, "[settings]") == 0) return IN_SETTINGS;
    if (strcmp(s, "[recent]") == 0) return IN_RECENT;
    for (i = 0; i < SECTIONS; i++)
        if (strcmp(s, g_sections[i].header) == 0) return i;
    return IN_UNKNOWN;
}

/* blank lines at the end only separate the section from the next one */
static void drop_blank_end(char **list, int *n) {
    while (*n > 0 && !*list[*n - 1]) free(list[--*n]);
}

static void clear_all(void) {
    int i;
    for (i = 0; i < g_nsettings; i++) { free(g_settings[i].key); free(g_settings[i].value); }
    g_nsettings = 0;
    for (i = 0; i < g_nrecent; i++) free(g_recent[i]);
    g_nrecent = 0;
    for (i = 0; i < SECTIONS; i++) {
        list_free(&g_sections[i].lines, &g_sections[i].n);
        g_sections[i].present = 0;
    }
}

/* ---------------- save / load ---------------- */

static int jappend(char **out, size_t *used, size_t *cap, const char *s);

static void save(void) {
    FILE *f;
    int i, k, good;
    size_t cap = 8192, used = 0;
    char *out;
    if (!g_store[0]) return; /* memory-only mode */
    f = fopen_utf8(g_store, "rb");
    if (f) { fclose(f); config_reload_sections(); } /* never clobber hand edits */
    out = (char *)malloc(cap);
    if (!out) return;        /* persistence is best-effort, never fatal */
    good = jappend(&out, &used, &cap,
          "# Sked configuration file\n"
          "#\n"
          "# Sked reads this file at startup and rewrites it when you change\n"
          "# settings in the editor. To change settings by hand, edit the\n"
          "# values below and restart Sked. Unknown keys are preserved when\n"
          "# the editor writes the file; hand-written comments are not —\n"
          "# except inside [extensions], [selection] and [characters], which\n"
          "# are kept as written.\n"
          "#\n"
          "# [settings] keys (all values are strings):\n"
          "#   theme        file name of a stylesheet in themes/\n"
          "#                (sked-light.css, sked-dark.css, ...)\n"
          "#   editorFont   name of a font whose characters all have the same\n"
          "#                width, e.g. Cascadia Mono; auto, or a font that\n"
          "#                is not available: Consolas or a similar one\n"
          "#   fontSize     editor font size in pixels (8..40)\n"
          "#   indentSize   spaces per indent for Tab/Shift-Tab (1, 2, 4 or 8)\n"
          "#   autoIndent   true | false (indent new lines of code)\n"
          "#   tabSize      tab stops for displaying tabs that are in the\n"
          "#                text (1, 2, 4 or 8, default 8)\n"
          "#   rightMargin  right margin column (1..1000, default 80)\n"
          "#   showRightMargin  true | false (a dotted line there)\n"
          "#   showWhiteSpace  true | false (dots for spaces, arrows for tabs)\n"
          "#   showNonAscii    true | false (mark non-ASCII characters)\n"
          "#   wordWrap     true | false\n"
          "#   lineNumbers  true | false\n"
          "#   statusBar    true | false\n"
          "#   findCase, findWord, findRegexp, findMarkAll\n"
          "#                options of the find bar, true | false\n"
          "#   previewSync  true | false (preview and text scroll together)\n"
          "#   autoPreview  true | false (open the preview pane with each\n"
          "#                Markdown or HTML document)\n"
          "#   statusCount  lines | characters | bytes (what the status bar\n"
          "#                shows of them)\n"
          "#   newFileType  the language last chosen under New File, which\n"
          "#                Ctrl+Shift+N uses again: a file name in grammars/\n"
          "#   engine       the browser that shows Sked: chrome, edge, epic,\n"
          "#                vivaldi, brave, firefox, yandex, chromium, or safari\n"
          "#                on a Mac; sked --pick-engine sets it. Without it\n"
          "#                Sked chooses\n"
          "#   selectionEmbellishment  true | false (allow the browser's\n"
          "#                selection popups, e.g. Rewrite with Copilot)\n"
          "#   selectionTimeout  seconds a run command may take before it is\n"
          "#                stopped (default 20, 0 = unlimited)\n"
          "#   selectionOutputLimit  max bytes read from a run command's\n"
          "#                ${OUT} file (default 1048576, 0 = unlimited)\n"
          "#\n"
          "# [extensions] is optional: which language the files with an\n"
          "# extension have, if not the usual one, one per line:\n"
          "#   .<extension> = <file name in grammars/>\n"
          "# Nothing after the = means Plain Text. A comment may follow.\n"
          "# Examples:\n"
          "#   .xyz = javascript.json\n"
          "#   .abc =\n"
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
          "# of the selection start, ${TAB} the distance of the tab stops,\n"
          "# ${MARGIN} the right margin column, and ${ARGS} asks the user\n"
          "# for text to insert before running.\n"
          "# Example:\n"
          "#   2: Reverse = run rev ${IN} > ${OUT}\n"
          "#\n"
          "# A missing section [selection] or [characters] is added with its\n"
          "# default lines when Sked starts.\n"
          "#\n"
          "# [characters] configures Edit > Insert Character (Alt+V), one\n"
          "# character per line (also preserved verbatim):\n"
          "#   <key> = <character or pair> (<what the panel shows instead>)\n"
          "# The key is a letter, digit or sign, but not v, # or ;. Capitals\n"
          "# are the same as small letters. A character can also be written\n"
          "# as its code, e.g. U+2014. Two characters are a pair: they go\n"
          "# around the selected text, or the cursor goes between them. The\n"
          "# part in parentheses is optional. A blank line starts a new row.\n"
          "#\n"
          "# [recent] holds the Open Recent list, one path per line,\n"
          "# most recently used first (at most 10); the editor manages it.\n"
          "\n[settings]\n");
    for (i = 0; i < g_nsettings && good; i++)
        good = jappend(&out, &used, &cap, g_settings[i].key) &&
               jappend(&out, &used, &cap, " = ") &&
               jappend(&out, &used, &cap, g_settings[i].value) &&
               jappend(&out, &used, &cap, "\n");
    for (k = 0; k < SECTIONS; k++) {
        const section_t *sec = &g_sections[k];
        if (!sec->present) continue;
        good = good && jappend(&out, &used, &cap, "\n") && jappend(&out, &used, &cap, sec->header) &&
               jappend(&out, &used, &cap, "\n");
        for (i = 0; i < sec->n && good; i++)
            good = jappend(&out, &used, &cap, sec->lines[i]) &&
                   jappend(&out, &used, &cap, "\n");
    }
    good = good && jappend(&out, &used, &cap, "\n[recent]\n");
    for (i = 0; i < g_nrecent && good; i++)
        good = jappend(&out, &used, &cap, g_recent[i]) &&
               jappend(&out, &used, &cap, "\n");
    if (good) write_file_safe(g_store, out, used);
    free(out);
}

/* Re-read ONLY the sections of g_sections from the store file. Hand edits to
 * them therefore show up live (the UI re-reads the config whenever the
 * Selection menu or the character panel opens), and a settings/recent rewrite
 * can never clobber freshly hand-written lines. If the file cannot be read, or
 * does not have a section, what is in memory stays. */
void config_reload_sections(void) {
    FILE *f;
    char line[CONFIG_PATH_MAX], engine[64] = "";
    int section = IN_UNKNOWN, first = 1, good = 1, next, i;
    struct { char **lines; int n; int present; } found[SECTIONS];
    if (!g_store[0]) return;
    f = fopen_utf8(g_store, "rb");
    if (!f) return;
    memset(found, 0, sizeof found);
    while (good && fgets(line, (int)sizeof line, f)) {
        char *s = line;
        if (first) {
            first = 0;
            if ((unsigned char)s[0] == 0xEF && (unsigned char)s[1] == 0xBB &&
                (unsigned char)s[2] == 0xBF) s += 3;
        }
        s = trim(s);
        next = section_of(s, section);
        if (next != NO_HEADER) {
            section = next;
            if (section >= 0) found[section].present = 1;
        } else if (section >= 0 && (*s || g_sections[section].blanks)) {
            good = list_push(&found[section].lines, &found[section].n, s);
        } else if (section == IN_SETTINGS && *s != '#' && *s != ';') {
            char *eq = strchr(s, '=');
            if (!eq) continue;
            *eq = '\0';
            if (strcmp(trim(s), ENGINE_KEY) != 0) continue;
            strip_comment(eq + 1);
            snprintf(engine, sizeof engine, "%s", trim(eq + 1));
        }
    }
    if (ferror(f)) good = 0;
    fclose(f);
    if (good && !g_engine_set) setting_put(ENGINE_KEY, *engine ? engine : NULL);
    for (i = 0; i < SECTIONS; i++) {
        if (!good || !found[i].present) { list_free(&found[i].lines, &found[i].n); continue; }
        drop_blank_end(found[i].lines, &found[i].n);
        list_free(&g_sections[i].lines, &g_sections[i].n);
        g_sections[i].lines = found[i].lines;
        g_sections[i].n = found[i].n;
        g_sections[i].present = 1;
    }
}

static int load(void) {
    FILE *f;
    char line[CONFIG_PATH_MAX];
    int section = IN_UNKNOWN, first = 1, next, i;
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
        next = section_of(s, section);
        if (next != NO_HEADER) {
            section = next;
            if (section >= 0) g_sections[section].present = 1;
            continue;
        }
        if (section >= 0) { /* as written, comments included */
            section_t *sec = &g_sections[section];
            if ((*s || sec->blanks) && !list_push(&sec->lines, &sec->n, s)) break;
            continue;
        }
        if (!*s || *s == '#' || *s == ';') continue; /* these comments are dropped */
        if (section == IN_SETTINGS) {
            char *eq = strchr(s, '=');
            if (eq) {
                char *key, *value;
                *eq = '\0';
                key = trim(s);
                strip_comment(eq + 1);
                value = trim(eq + 1);
                if (*key && g_nsettings < (int)(sizeof g_settings / sizeof g_settings[0])) {
                    i = setting_find(key);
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
        } else if (section == IN_RECENT) {
            if (g_nrecent < SKED_RECENT_MAX && recent_find(s) < 0) {
                char *copy = rdup(s);
                if (!copy) break;
                g_recent[g_nrecent++] = copy;
            }
        }
    }
    fclose(f);
    for (i = 0; i < SECTIONS; i++) drop_blank_end(g_sections[i].lines, &g_sections[i].n);
    return 1;
}

/* ---------------- public API ---------------- */

/* The defaults live in the FILE only: what the user removes from a section, or
 * all of it, stays away. */
void config_add_missing_sections(void) {
    int i, k, added = 0;
    for (i = 0; i < SECTIONS; i++) {
        section_t *sec = &g_sections[i];
        if (sec->present || !sec->defaults) continue;
        for (k = 0; k < sec->ndefaults; k++)
            if (!list_push(&sec->lines, &sec->n, sec->defaults[k])) break;
        sec->present = added = 1;
    }
    if (added) save();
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
    if (!key || !*key) return;
    if (!setting_put(key, value) && value) return; /* unchanged: no write */
    g_engine_set = strcmp(key, ENGINE_KEY) == 0;
    save();
    g_engine_set = 0;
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

static char *list_json(char **list, int n) {
    size_t cap = 128, used = 1;
    char *out = (char *)malloc(cap);
    int i;
    if (!out) return NULL;
    out[0] = '[';
    for (i = 0; i < n; i++) {
        char *esc = json_escape(list[i]);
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

char *config_extensions_json(void) { return list_json(g_sections[SEC_EXTENSIONS].lines, g_sections[SEC_EXTENSIONS].n); }
char *config_selection_json(void) { return list_json(g_sections[SEC_SELECTION].lines, g_sections[SEC_SELECTION].n); }
char *config_characters_json(void) { return list_json(g_sections[SEC_CHARACTERS].lines, g_sections[SEC_CHARACTERS].n); }
char *config_recent_json(void) { return list_json(g_recent, g_nrecent); }
