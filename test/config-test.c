/*
 * config-test.c — standalone unit test for src/config.c (no WebUI needed).
 * Built and run by `make test` (see Makefile / NMAKEFILE).
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../src/config.h"

static int checks = 0, failures = 0;

static void ok(int cond, const char *desc) {
    checks++;
    printf("%s %s\n", cond ? "ok   " : "FAIL ", desc);
    if (!cond) failures++;
}

static int file_contains(const char *path, const char *needle) {
    FILE *f = fopen(path, "rb");
    char buf[8192];
    size_t n;
    int found;
    if (!f) return 0;
    n = fread(buf, 1, sizeof buf - 1, f);
    fclose(f);
    buf[n] = '\0';
    found = strstr(buf, needle) != NULL;
    return found;
}

int main(void) {
    const char *tmp = "config-test-tmp.rc";
    const char *legacy = "config-test-tmp-recent.txt";
    remove(tmp);
    remove(legacy);

    /* missing file: memory-only start */
    ok(config_init(tmp) == 0, "init on a missing file reports no existing file");
    ok(config_get("theme") == NULL, "no settings in a fresh config");
    ok(config_recent_count() == 0 && config_recent_get(0) == NULL &&
       config_recent_get(-1) == NULL, "fresh recent list is empty, get is range-safe");

    /* settings basics */
    config_set("theme", "sked-dark.css");
    config_set("fontSize", "16");
    ok(config_get("theme") && strcmp(config_get("theme"), "sked-dark.css") == 0,
       "set/get setting round-trips");
    ok(config_get("fontSize") && strcmp(config_get("fontSize"), "16") == 0,
       "second setting stored independently");
    config_set("fontSize", "18");
    ok(config_get("fontSize") && strcmp(config_get("fontSize"), "18") == 0,
       "setting an existing key overwrites the value");
    config_set("theme", NULL);
    ok(config_get("theme") == NULL, "NULL value removes the key");
    config_set("", "x"); config_set(NULL, "x");
    ok(1, "empty/NULL keys are ignored without crashing");

    /* file format: human-editable sections */
    config_set("theme", "sked-light.css");
    ok(file_contains(tmp, "[settings]"), "file has a [settings] section");
    ok(file_contains(tmp, "theme = sked-light.css"), "settings written as 'key = value'");
    ok(file_contains(tmp, "[recent]"), "file has a [recent] section");
    ok(file_contains(tmp, "# Sked configuration file"), "file starts with a comment header");

    /* recent list semantics (ported from the old recent-test) */
    config_recent_touch("/a/one.scm");
    config_recent_touch("/b/two.scm");
    config_recent_touch("/c/three.scm");
    ok(config_recent_count() == 3, "three entries after three touches");
    ok(config_recent_get(0) && strcmp(config_recent_get(0), "/c/three.scm") == 0,
       "most recent first");
    config_recent_touch("/b/two.scm");
    ok(config_recent_count() == 3 &&
       config_recent_get(0) && strcmp(config_recent_get(0), "/b/two.scm") == 0,
       "re-touch moves to front without duplicating");
    config_recent_touch(NULL); config_recent_touch("");
    ok(config_recent_count() == 3, "empty paths are ignored");
    ok(file_contains(tmp, "/b/two.scm"), "recent paths land in the file");

    /* cap */
    {
        int i; char buf[64];
        for (i = 0; i < 15; i++) { sprintf(buf, "/f/%d.txt", i); config_recent_touch(buf); }
    }
    ok(config_recent_count() == SKED_RECENT_MAX, "list capped at 10");
    ok(config_recent_get(0) && strcmp(config_recent_get(0), "/f/14.txt") == 0 &&
       config_recent_get(9) && strcmp(config_recent_get(9), "/f/5.txt") == 0,
       "newest kept, oldest dropped");

    /* everything survives a reload */
    config_set("indentSize", "4");
    ok(config_init(tmp) == 1, "re-init reports an existing file");
    ok(config_get("indentSize") && strcmp(config_get("indentSize"), "4") == 0 &&
       config_get("theme") && strcmp(config_get("theme"), "sked-light.css") == 0,
       "settings survive a reload");
    ok(config_recent_count() == 10 &&
       config_recent_get(0) && strcmp(config_recent_get(0), "/f/14.txt") == 0 &&
       config_recent_get(9) && strcmp(config_recent_get(9), "/f/5.txt") == 0,
       "recent list survives a reload, order preserved");

    /* remove / clear */
    config_recent_remove("/f/14.txt");
    ok(config_recent_count() == 9 &&
       config_recent_get(0) && strcmp(config_recent_get(0), "/f/13.txt") == 0,
       "remove deletes the entry");
    config_recent_remove("/not/there.txt"); config_recent_remove(NULL);
    ok(config_recent_count() == 9, "removing a missing path is a no-op");

    /* hand editing: comments, CRLF, spacing, duplicates, unknown sections */
    {
        FILE *f = fopen(tmp, "wb");
        fputs("# my own comment\r\n"
              "[settings]\r\n"
              "  theme=sked-dark.css  \r\n"
              "customKey = custom Value With Spaces\r\n"
              "theme = sked-light.css\r\n"
              "[unknown-section]\r\n"
              "junk = ignored\r\n"
              "[recent]\r\n"
              "/x/a.scm\r\n"
              "\r\n"
              "/x/b.scm\n"
              "/x/a.scm\n", f);
        fclose(f);
    }
    config_init(tmp);
    ok(config_get("theme") && strcmp(config_get("theme"), "sked-light.css") == 0,
       "hand-edited file: spaces around = tolerated, duplicate key, last wins");
    ok(config_get("customKey") && strcmp(config_get("customKey"), "custom Value With Spaces") == 0,
       "hand-edited file: unknown keys with spaces in the value kept");
    ok(config_recent_count() == 2 &&
       config_recent_get(0) && strcmp(config_recent_get(0), "/x/a.scm") == 0 &&
       config_recent_get(1) && strcmp(config_recent_get(1), "/x/b.scm") == 0,
       "hand-edited file: CRLF, blank and duplicate recent lines handled");
    config_set("wordWrap", "true"); /* forces a rewrite */
    ok(file_contains(tmp, "customKey = custom Value With Spaces"),
       "unknown hand-added key survives an editor rewrite");
    ok(!file_contains(tmp, "junk"), "unknown section is dropped on rewrite");

    /* JSON */
    config_recent_clear();
    config_recent_touch("C:\\dir\\quote\"d.scm");
    {
        char *j = config_recent_json();
        ok(j && strcmp(j, "[\"C:\\\\dir\\\\quote\\\"d.scm\"]") == 0,
           "recent JSON escapes backslashes and quotes");
        free(j);
    }
    {
        char *j = config_settings_json();
        ok(j && j[0] == '{' && strstr(j, "\"theme\":\"sked-light.css\"") != NULL &&
           strstr(j, "\"wordWrap\":\"true\"") != NULL && j[strlen(j) - 1] == '}',
           "settings JSON is an object of strings");
        free(j);
    }

    /* clear, persisted */
    config_recent_clear();
    ok(config_recent_count() == 0, "clear empties the list");
    config_init(tmp);
    ok(config_recent_count() == 0, "clear is persisted");

    /* legacy sked-recent.txt import (migration path) */
    {
        FILE *f = fopen(legacy, "wb");
        fputs("/old/first.scm\n/old/second.scm\r\n\n/old/third.scm\n", f);
        fclose(f);
    }
    config_recent_clear();
    ok(config_import_recent_file(legacy) == 3, "legacy import adds three paths");
    ok(config_recent_count() == 3 &&
       config_recent_get(0) && strcmp(config_recent_get(0), "/old/first.scm") == 0 &&
       config_recent_get(2) && strcmp(config_recent_get(2), "/old/third.scm") == 0,
       "legacy import preserves most-recent-first order");
    ok(config_import_recent_file(legacy) == 0 && config_recent_count() == 3,
       "importing the same legacy file again adds nothing");

    /* non-ASCII paths and values: kept as UTF-8 in memory and in the file */
    {
        /* документ.scm and C:/Users/Jörg/文档/test.scm, as UTF-8 bytes */
        const char *jp = "/home/user/\xD0\xB4\xD0\xBE\xD0\xBA\xD1\x83\xD0\xBC\xD0\xB5\xD0\xBD\xD1\x82.scm";
        const char *up = "C:\\Users\\J\xC3\xB6rg\\\\\\\\\\xE6\x96\x87\xE6\xA1\x88\\test.scm";
        const char *th = "th\xC3\xA8me.css";
        FILE *f;
        config_recent_clear();
        config_recent_touch(jp);
        config_recent_touch(up);
        config_set("theme", th);
        ok(config_recent_count() == 2 && config_recent_get(0) &&
           strcmp(config_recent_get(0), up) == 0 && strcmp(config_recent_get(1), jp) == 0,
           "non-ASCII paths round-trip in memory");
        ok(file_contains(tmp, jp) && file_contains(tmp, up),
           "non-ASCII paths stored as raw UTF-8 bytes in the file");
        config_init(tmp);
        ok(config_recent_get(0) && strcmp(config_recent_get(0), up) == 0 &&
           config_get("theme") && strcmp(config_get("theme"), th) == 0,
           "non-ASCII paths and settings survive a reload");
        /* UTF-8 BOM, as added by some Windows editors on save */
        f = fopen(tmp, "wb");
        fputs("\xEF\xBB\xBF# saved by an editor that adds a BOM\n[settings]\ntheme = bom-ok.css\n[recent]\n/with-bom.scm\n", f);
        fclose(f);
        config_init(tmp);
        ok(config_get("theme") && strcmp(config_get("theme"), "bom-ok.css") == 0 &&
           config_recent_count() == 1 && config_recent_get(0) &&
           strcmp(config_recent_get(0), "/with-bom.scm") == 0,
           "UTF-8 BOM at the start of a hand-edited file is tolerated");
    }

    /* [selection] section: verbatim, ordered, first-run defaults */
    {
        FILE *f;
        char *js;
        remove(tmp);
        ok(config_init(tmp) == 0, "first run: no config file yet");
        config_add_missing_sections();
        f = fopen(tmp, "rb");
        ok(f != NULL, "first run creates the config file");
        if (f) {
            char buf[8192];
            size_t n = fread(buf, 1, sizeof buf - 1, f);
            fclose(f);
            buf[n] = 0;
            ok(strstr(buf, "\n[characters]\n") != NULL, "with all sections");
            ok(strstr(buf, "[selection]") != NULL &&
               strstr(buf, "0: Convert to lowercase = lowercase") != NULL &&
               strstr(buf, "1: Convert to UPPERCASE = uppercase") != NULL,
               "generated first-run file configures the two defaults in the id: name = symbol format");
        }
        config_init(tmp); /* reload from disk */
        js = config_selection_json();
        ok(js && strcmp(js, "[\"0: Convert to lowercase = lowercase\",\"1: Convert to UPPERCASE = uppercase\"]") == 0,
           "selection lines survive a reload in order");
        free(js);
        /* hand-edit: comments, shortcuts, quoted command line, UTF-8, order */
        f = fopen(tmp, "wb");
        fputs("[settings]\ntheme = x.css\n\n[selection]\n"
              "# my commands\n"
              "0: Klein [Ctrl+Alt+K] = lowercase\n"
              "1: Sort \xC3\x84-Z = sort-asc\n"
              "\n"
              "2: Reverse = run rev ${IN} > ${OUT}\n"
              "\n[recent]\n/a.scm\n", f);
        fclose(f);
        config_init(tmp);
        js = config_selection_json();
        ok(js && strcmp(js,
               "[\"# my commands\",\"0: Klein [Ctrl+Alt+K] = lowercase\",\"1: Sort \xC3\x84-Z = sort-asc\",\"2: Reverse = run rev ${IN} > ${OUT}\"]") == 0,
           "hand-written [selection] lines kept verbatim: comments, shortcut, run command, UTF-8, order");
        free(js);
        config_set("fontSize", "15"); /* forces a full rewrite of the file */
        config_init(tmp);
        js = config_selection_json();
        ok(js && strcmp(js,
               "[\"# my commands\",\"0: Klein [Ctrl+Alt+K] = lowercase\",\"1: Sort \xC3\x84-Z = sort-asc\",\"2: Reverse = run rev ${IN} > ${OUT}\"]") == 0,
           "[selection] survives an editor rewrite verbatim (comments included)");
        free(js);
        /* live re-read: a hand edit on disk is picked up without config_init */
        f = fopen(tmp, "wb");
        fputs("[settings]\ntheme = x.css\n\n[selection]\n"
              "# my commands\n"
              "0: Klein [Ctrl+Alt+K] = lowercase\n"
              "1: Sort \xC3\x84-Z = sort-asc\n"
              "2: Reverse = run rev ${IN} > ${OUT}\n"
              "3: Added later = uppercase\n"
              "\n[recent]\n/a.scm\n", f);
        fclose(f);
        config_reload_sections();
        js = config_selection_json();
        ok(js && strstr(js, "3: Added later = uppercase") != NULL,
           "config_reload_sections() picks up a hand edit on disk without a full reload");
        free(js);
        /* an existing config WITHOUT [selection] gets the default one; an empty one stays */
        f = fopen(tmp, "wb");
        fputs("[settings]\ntheme = y.css\n[recent]\n/b.scm\n", f);
        fclose(f);
        config_init(tmp);
        config_add_missing_sections();
        js = config_selection_json();
        ok(js && strstr(js, "0: Convert to lowercase = lowercase") && file_contains(tmp, "\n[selection]\n0: Convert") &&
           file_contains(tmp, "theme = y.css") && file_contains(tmp, "/b.scm"),
           "existing config without [selection]: the default commands are added");
        free(js);
        f = fopen(tmp, "wb");
        fputs("[settings]\ntheme = y.css\n[selection]\n[characters]\nm = -\n", f);
        fclose(f);
        config_init(tmp);
        config_add_missing_sections();
        js = config_selection_json();
        ok(js && strcmp(js, "[]") == 0, "an empty [selection] stays empty");
        free(js);
        ok(!file_contains(tmp, "# Sked configuration"), "a file with all sections is not written at startup");
    }

    /* [characters]: a default set if the section is missing, else as it is */
    {
        FILE *f = fopen(tmp, "wb");
        char *js;
        fputs("[settings]\ntheme = y.css\n[selection]\n0: A = lowercase\n[recent]\n/b.scm\n", f);
        fclose(f);
        config_init(tmp);
        js = config_characters_json();
        ok(js && strcmp(js, "[]") == 0, "no [characters] in the file: none yet");
        free(js);
        config_add_missing_sections();
        ok(file_contains(tmp, "\n[characters]\nm = \xE2\x80\x94\nn = ") && file_contains(tmp, "\nt = U+0009 (Tab)\n\n' = \xE2\x80\x9C\xE2\x80\x9D\n"),
           "at startup the default set is added to the file, with its rows");
        ok(file_contains(tmp, "theme = y.css") && file_contains(tmp, "0: A = lowercase") && file_contains(tmp, "/b.scm"),
           "the other sections stay");

        f = fopen(tmp, "wb");
        fputs("[characters]\n# mine\nm = -\n\n\n[ = \xE2\x80\x9C\n; no key\n] = [x]\n\n[recent]\n/c.scm\n", f);
        fclose(f);
        config_init(tmp);
        config_add_missing_sections();
        config_set("fontSize", "15");
        config_set("fontSize", "16");
        config_init(tmp);
        js = config_characters_json();
        ok(js && strcmp(js, "[\"# mine\",\"m = -\",\"\",\"\",\"[ = \xE2\x80\x9C\",\"; no key\",\"] = [x]\"]") == 0,
           "a section that is there is used as it is and kept: comments, blank lines, the key [");
        free(js);
        ok(config_recent_count() == 1, "the next section is found");

        f = fopen(tmp, "wb");
        fputs("[characters]\nq = ?\n", f);
        fclose(f);
        config_reload_sections();
        js = config_characters_json();
        ok(js && strcmp(js, "[\"q = ?\"]") == 0, "a hand edit is picked up without a restart");
        free(js);

        f = fopen(tmp, "wb");
        fputs("[characters]\n\n[settings]\ntheme = z.css\n", f);
        fclose(f);
        config_init(tmp);
        config_add_missing_sections();
        config_set("fontSize", "17");
        config_init(tmp);
        config_add_missing_sections();
        js = config_characters_json();
        ok(js && strcmp(js, "[]") == 0 && file_contains(tmp, "[characters]"), "an empty section stays empty");
        free(js);
    }

    /* [extensions]: optional, so it is never added, but kept as it is */
    {
        FILE *f = fopen(tmp, "wb");
        char *js;
        fputs("[settings]\ntheme = y.css\n", f);
        fclose(f);
        config_init(tmp);
        config_add_missing_sections();
        js = config_extensions_json();
        ok(js && strcmp(js, "[]") == 0 && file_contains(tmp, "\n[selection]\n") && !file_contains(tmp, "\n[extensions]\n"),
           "[extensions] is not added to a file without it");
        free(js);
        f = fopen(tmp, "wb");
        fputs("[extensions]\n.abc =  # none\n\n# mine\n.xyz = javascript.json\n\n[selection]\n[characters]\n", f);
        fclose(f);
        config_init(tmp);
        config_set("fontSize", "18");
        config_init(tmp);
        js = config_extensions_json();
        ok(js && strcmp(js, "[\".abc =  # none\",\"\",\"# mine\",\".xyz = javascript.json\"]") == 0 && config_get("fontSize"),
           "its lines are kept as written, with their comments");
        free(js);
    }

    /* inline comments after a value, as in the README example */
    {
        FILE *f = fopen(tmp, "wb");
        fputs("[settings]\ntheme = sked-dark.css   # any stylesheet\nwordWrap = true\t# true | false\n"
              "empty = # nothing\nhash = a#b\n", f);
        fclose(f);
        config_init(tmp);
        ok(config_get("theme") && strcmp(config_get("theme"), "sked-dark.css") == 0 &&
           config_get("wordWrap") && strcmp(config_get("wordWrap"), "true") == 0,
           "inline # comments are not part of a setting's value");
        ok(config_get("empty") && !*config_get("empty") &&
           config_get("hash") && strcmp(config_get("hash"), "a#b") == 0,
           "only a # after whitespace starts a comment");
    }

    /* a long [selection] section survives a rewrite completely */
    {
        FILE *f = fopen(tmp, "wb");
        char *js;
        int i;
        fputs("[selection]\n", f);
        for (i = 0; i < 200; i++) fprintf(f, "%d: cmd%d = lowercase\n", i, i);
        fclose(f);
        config_init(tmp);
        config_set("fontSize", "15");
        config_init(tmp);
        js = config_selection_json();
        ok(js && strstr(js, "\"0: cmd0 =") && strstr(js, "\"64: cmd64 =") && strstr(js, "\"199: cmd199 ="),
           "more than 64 [selection] lines are kept");
        free(js);
    }

    /* sked --pick-engine changes the file while another Sked is running */
    {
        FILE *f = fopen(tmp, "wb");
        fputs("[settings]\nengine = edge\nfontSize = 14\n", f);
        fclose(f);
        config_init(tmp);
        f = fopen(tmp, "wb");
        fputs("[settings]\nengine = firefox # mine\nfontSize = 14\n", f);
        fclose(f);
        config_set("fontSize", "15");
        config_init(tmp);
        ok(config_get("engine") && strcmp(config_get("engine"), "firefox") == 0 && strcmp(config_get("fontSize"), "15") == 0,
           "a browser picked meanwhile is not overwritten");
        config_set("engine", "chrome");
        config_init(tmp);
        ok(config_get("engine") && strcmp(config_get("engine"), "chrome") == 0, "a new choice is saved");
        config_set("engine", NULL);
        config_init(tmp);
        ok(!config_get("engine"), "and can be removed");
    }

    /* memory-only mode */
    config_init(NULL);
    config_set("theme", "x");
    config_recent_touch("/mem/only.scm");
    ok(config_recent_count() == 1 && config_get("theme") != NULL,
       "memory-only mode works without a store file");
    ok(config_path() != NULL && config_path()[0] == '\0', "config_path is empty in memory-only mode");

    remove(tmp);
    remove(legacy);
    printf("\n%d/%d config checks passed\n", checks - failures, checks);
    return failures ? 1 : 0;
}
