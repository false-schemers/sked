# Design: the Selection menu

> **Since version 1.1.9** Select to Matching Bracket and Select String or |Symbol| are one
> command, Select to Matching Delimiter (`Ctrl+Shift+]`), and the Go menu is between Selection
> and View. The text below is the original design.

> **Phase 2 as implemented (supersedes §2 below):** external commands are
> recognized by the **prefix word `run`** — `2: Reverse = run rev ${IN} > ${OUT}`
> — not by double-quoting (quoting plus backslash escaping was rejected as
> error-prone; a definition starting with a double quote is refused with the
> advice to write `run <command>`). The command line is executed by
> **`system()` with Sked's executable directory as the current directory**
> (`cd "<exe dir>" && <command>`; `cd /d` on Windows), so co-located tools
> need no path. Substitutions: **`${IN}`** and **`${OUT}`** (both required —
> the parser warns and skips the line otherwise) are replaced with full paths
> of temporary files; the selection (UTF-8, internal `\n`) is written to
> `${IN}` before the run and `${OUT}` is read back afterwards. **`${COL}`**
> becomes the 0-based column of the selection start, **`${MARGIN}`** the right
> margin column (`rightMargin`, shown or not). **`${ARGS}`**, when
> present, opens a small *Arguments:* dialog first; the entered text replaces
> it verbatim ("sanitation is not performed"); Cancel aborts. Output
> validation: non-zero exit code, no output file, zero bytes in the output,
> invalid UTF-8, or output larger than the `[settings]` key
> `selectionOutputLimit` (default 1048576 bytes, 0 = unlimited) all leave
> the selection untouched with an explanatory status message; otherwise
> `\r\n` → `\n` and the replacement lands as **one undo step** with the
> result selected. Editing the buffer while the command runs discards the
> result. A command that runs longer than `selectionTimeout` seconds (default
> 20, 0 = unlimited) is stopped together with everything it started.
> Native binding `run_filter(cmdline, input, limit, timeout)` ↔ dev-server endpoint
> `POST /api/run_filter` share the same JSON reply shape
> `{ok, code, data(base64)|null}` / `{ok:false, error, size}`. The %col%
> placeholder model, pipes+fork plumbing and stderr capture sketched in §2
> were superseded by this design.

> **Config syntax (supersedes §3 below):** each `[selection]` line is
> `<id>: <Menu Name> [<Shortcut as written>] = <definition>` — the id is a
> number starting from 0 and sets the menu order; the optional shortcut is
> displayed exactly as written and parsed into a real key binding (e.g.
> `[Ctrl+Alt+U]`), refused with a warning if unparseable or conflicting
> with a built-in; the definition is a predefined symbol (lowercase,
> uppercase, titlecase, trim-eol, trim, sort-asc, sort-desc, reverse-lines)
> or an external command line in double quotes (parsed and listed now,
> executed in phase 2). Duplicate ids: last line wins, with a warning.
> Legacy phase-1 lines (bare symbol, `transform id = label`) are still
> accepted and auto-numbered after the explicit ids. The native backend
> re-reads the section from disk whenever the Selection menu opens
> (config_reload_selection), so hand edits apply without a restart and can
> never be clobbered by settings rewrites.

> **Status: agreed and being implemented in phases.** Decisions taken:
> Select All moves out of Edit into Selection, together with Select to
> Matching Bracket and Select String or |Symbol|; the lowercase/uppercase
> defaults are written into the first-run `~/.skedrc` (never hardwired —
> an empty section yields no commands); the external-command timeout is a
> single `selectionTimeout` key in `[settings]` (default 20, 0 = unlimited);
> Phase 1 (menu + transforms + `[selection]` config) and Phase 2 (external
> `run` commands, see the note above) are implemented.

A **Selection** menu placed immediately to the right of **Edit**:

    File  Edit  Selection  Format  Language  Theme  View  Help

Contents, top to bottom:

    Select All                       Ctrl+A     (fixed, always first)
    ─────────────────────────────────────────
    Convert to lowercase                        ┐ predefined transforms,
    Convert to UPPERCASE                        │ enabled only when the
    Sort Lines Ascending                       │ selection is nonempty
    ...                                         ┘ (menu order = config order)
    ─────────────────────────────────────────
    Sort (numeric)                              ┐ external commands, same
    Scheme Indent                               │ enablement rule
    ...                                         ┘

The dropdown is rebuilt every time it opens (like Format/View), so
enablement is always live: **Select All** is enabled whenever a tab is
open; every other item is enabled exactly when the active selection is
nonempty (`selectionStart != selectionEnd`), grayed otherwise.

## 1. Predefined transforms (pure JavaScript — work in every mode)

A registry in app.js maps an id to a label and a text function. Initial
set:

| id             | default label                     |
|----------------|-----------------------------------|
| `lowercase`    | Convert to lowercase              |
| `uppercase`    | Convert to UPPERCASE              |
| `titlecase`    | Convert to Title Case             |
| `trim-eol`     | Trim Trailing Spaces              |
| `trim`         | Trim Leading and Trailing Spaces  |
| `sort-asc`     | Sort Lines Ascending              |
| `sort-desc`    | Sort Lines Descending             |
| `reverse-lines`| Reverse Line Order                |

A transform receives the selected text (with `\n` line breaks — the
editor's internal form) and returns the replacement. The replacement is
inserted as **one undo step** and the result stays selected, so commands
can be chained. Available everywhere, including plain static hosting.

Shipped default when the config has no `[selection]` section: `lowercase`
and `uppercase` only (a clean menu out of the box; the rest are one config
line away).

## 2. External commands (the classic editor "filter" model)

Semantics — deliberately the same as Unix edit filters (`vim !cmd`, `sam`,
Notepad++'s "Run filter"):

* The **selected text is sent to the command's standard input** (UTF-8,
  `\n` line endings, exactly as selected).
* The command's **standard output replaces the selection**
  (`\r\n` in the output is normalized to `\n`).
* **Exit code 0** → replace; the new text becomes one undo step and stays
  selected. Empty output with exit 0 deletes the selection (a legitimate
  filter result).
* **Non-zero exit code** → the selection is left untouched and the status
  bar shows the exit code plus the beginning of stderr.
* While running, the status bar shows `Running: <label>…`; the UI stays
  responsive (the command runs on the backend binding thread).

### Placeholders in the command template

| token   | substituted with                                        |
|---------|---------------------------------------------------------|
| `%col%` | 1-based column of the selection start                   |
| `%line%`| 1-based line number of the selection start              |
| `%path%`| full path of the current file (empty if untitled)       |
| `%dir%` | directory part of `%path%` (empty if untitled)          |
| `%name%`| file name, or the untitled tab title                    |
| `%sel%` | the selected text as **one properly quoted argument**   |

The selection is *always* sent on stdin; `%sel%` is sugar for tools that
insist on an argument instead. Substitution and quoting happen in the C
backend's platform-specific code — per Sked's standing rule, everything is
UTF-8 internally and converted only at the Win32 boundary (the child is
started with `CreateProcessW` on Windows, `fork`/`exec /bin/sh -c` on
POSIX).

### Execution plumbing

* **Native app**: a new binding `run_filter(template, sel, col, line,
  path, name)` returns `{ok, code, out, err}`. `popen()` cannot carry both
  stdin and stdout, so the backend uses real pipes: pipe+fork+dup2 on
  POSIX, CreateProcessW with redirected handles on Windows.
* **Dev server**: `/api/run_filter` via `child_process` — keeps browser
  development and the test suites fully end-to-end.
* **Static hosting**: external commands are shown grayed with an
  explanatory status message; transforms still work.
* **Timeout**: default guard of 20 seconds, overridable per command
  (`timeout = 60`, `0` = unlimited). A timed-out child is killed and the
  selection untouched. (Open question — see below.)

**Security model**: commands come only from the user's own `~/.skedrc` and
run with the user's privileges — exactly the trust level of the config
file itself. README will say so explicitly.

## 3. Configuration: a new `[selection]` section in ~/.skedrc

Hand-editable, ordered (menu order = file order), preserved verbatim when
the editor rewrites the file (like `[recent]`; `config.c` currently drops
unknown sections, so it learns to carry `[selection]` lines through).
Labels and templates are UTF-8 like everything else.

```ini
[selection]
# predefined transforms: bare id, or "transform <id> = <Menu Label>"
lowercase
uppercase
transform sort-asc = Sort Lines A→Z

# external commands: "command <Menu Label> = <template>"
command Sort (numeric) = sort -n
command Scheme Indent = C:\Tools\pretty-scheme.exe --start-col %col%
command JSON Format = python -m json.tool
command Reverse Lines = rev          timeout = 5
```

Parsing (done in JS; C only preserves the lines):

* blank lines and `#` comments are ignored;
* `transform <id> [= <label>]` → predefined command; an unknown id is
  skipped with a one-time status-bar warning at startup;
* `command <label> = <template>` → external command; label = text up to
  the first `=`, template = the rest; an optional trailing `timeout = N`
  sets that command's timeout;
* anything else is ignored (forward compatibility);
* missing or empty `[selection]` → the shipped defaults (lowercase,
  uppercase).

Edits to the section apply on the next launch, consistent with all other
hand-edited settings.

## 4. Interaction details

* **Undo**: every command — transform or external — is exactly one undo
  step; Ctrl+Z restores the previous text and reselects the replaced
  region.
* **Result selection**: after a command, the inserted text is selected
  (ready for the next command in a chain). *(Alternative: caret at end.)*
* **Untitled buffers**: `%path%`/`%dir%` substitute to the empty string,
  `%name%` to the tab title. Documented.
* **No tab open**: the menu still opens; Select All and everything else are
  grayed.
* CSS gains a style for disabled dropdown buttons (light and dark).

## 5. Affected files / effort sketch

| file | change |
|------|--------|
| `ui/index.html`  | Selection menu skeleton between Edit and Format |
| `ui/app.js`      | transform registry, config-line parsing, menu builder, selection replace helper (one undo step, keep selected), external-filter command |
| `ui/bridge.js`   | `runFilter()` → native binding / dev-server endpoint / null in static mode |
| `ui/style.css`   | disabled menu-item styles (light + dark) |
| `src/config.c`   | `[selection]` section carried verbatim through load/rewrite; exposed via `get_config` |
| `src/main.c`     | `run_filter` binding: substitution+quoting, pipes, timeout, UTF-8→UTF-16 at the Win32 boundary (**the main C work, ~150 lines per platform**) |
| `tools/devserver.js` | `/api/run_filter`, `[selection]` in state |
| tests            | dom-smoke (menu order, enablement, transforms+undo, real filters through the dev server, placeholder substitution, failure path); config-test (`[selection]` preserved verbatim, UTF-8 labels); native-e2e (a real `/bin` filter through the native binding, `[selection]` from `~/.skedrc`); Windows branch reviewed, not compiled |

Can be delivered in two phases — **Phase 1**: menu + transforms + config
parsing (UI-side plus `config.c` only); **Phase 2**: external commands
(`run_filter` in C and the dev server). Or all at once.

## 6. Open choices (to decide before implementing)

1. **Select All / existing selection commands** — move Select All from
   Edit to Selection (spec), or keep it in *both* menus for muscle memory?
   Likewise: move `Select to Matching Bracket` and `Select String or
   |Symbol|` from Edit into Selection, or leave Edit as is?
2. **Default transforms** — only lowercase + UPPERCASE enabled out of the
   box, or a bigger default set (title case, trim, sort)?
3. **External-command timeout** — 20 s default with per-command override
   (proposed), no timeout at all, or a global `[settings]` key?
4. **Scope** — implement everything in one go, or Phase 1 first?
