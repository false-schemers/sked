/*
 * config.h — the Sked configuration file (~/.skedrc).
 *
 * Pure C99, no WebUI dependency: main.c tells the module where the file
 * lives and binds these functions to the UI; everything else is plain
 * parsing/list logic so it can be unit-tested standalone
 * (test/config-test.c).
 *
 * File format (UTF-8, INI-flavored, meant to be edited by hand):
 *
 *   # comment lines are allowed (they are rewritten when the editor
 *   # saves settings, but unknown keys are preserved)
 *   [settings]
 *   theme = sked-light.css     # a comment may follow a value
 *   fontSize = 14
 *   indentSize = 2
 *   wordWrap = false
 *   lineNumbers = true
 *   statusBar = true
 *
 *   [extensions]               <- optional
 *   .xyz = javascript.json
 *
 *   [selection]                <- see the README, as for [characters]
 *   [characters]
 *   m = —
 *
 *   [recent]
 *   C:\Users\me\foo.scm        <- one path per line, most recent first
 *
 * Settings are stored and returned as strings; the UI coerces types.
 * The recent list keeps at most SKED_RECENT_MAX paths, deduplicated
 * (case-insensitive on Windows), and is written back after every change,
 * so it survives between sessions. A NULL or empty store path keeps
 * everything in memory only.
 */
#ifndef SKED_CONFIG_H
#define SKED_CONFIG_H

#define SKED_RECENT_MAX 10

/* Set the storage file and load it. Returns 1 if the file existed (and
 * was read), 0 if it did not exist or no path was given. Calling
 * config_init() again re-loads from the store file. */
int config_init(const char *store_path);
const char *config_path(void);

/* [settings] section */
const char *config_get(const char *key);              /* NULL if absent */
void config_set(const char *key, const char *value);  /* NULL value removes; saves */

/* [recent] section (MRU list, most recent first) */
int config_recent_count(void);
const char *config_recent_get(int i);        /* NULL when i is out of range */
void config_recent_touch(const char *path);  /* insert / move to front, save */
void config_recent_remove(const char *path); /* no-op if absent, save */
void config_recent_clear(void);              /* empty the list, save */

/* Migration helper: read a legacy store file (one path per line, the old
 * sked-recent.txt format) and append its paths to the recent list in
 * order. Returns how many entries were newly added. */
int config_import_recent_file(const char *path);

/* JSON, malloc'd, caller frees:
 *   config_settings_json()     -> {"theme":"...","fontSize":"14",...}
 *   config_recent_json()       -> ["path",...]
 */
char *config_settings_json(void);
char *config_recent_json(void);
char *config_extensions_json(void);  /* raw [extensions] lines, verbatim */
char *config_selection_json(void);   /* raw [selection] lines, verbatim */
char *config_characters_json(void);  /* the same of [characters], with blank lines */

/* At startup, with or without a config file: add the sections [selection] and
 * [characters] with their default lines if the file does not have them. A
 * section that is there is used as it is, even if it is empty. */
void config_add_missing_sections(void);

/* Re-read only these sections from the store file (live hand edits; called by
 * the UI's get_config and before every file rewrite). */
void config_reload_sections(void);

#endif /* SKED_CONFIG_H */
