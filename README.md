# Sked — a Notepad-like tabbed editor with syntax coloring
### C99 + WebUI, zero other dependencies

Sked is a portable text editor prototype:

- **Notepad-style editing**: new/open/save/save-as, undo/redo, cut/copy/paste,
  find & replace, go-to-line, word wrap, time/date (F5), status bar with
  Ln/Col, encoding (UTF-8/UTF-16 LE/BE, BOM) and EOL (CRLF/LF) preservation.
- **Tabs**, with per-tab native undo history, dirty markers, middle-click close.
- **Syntax coloring** via a small TextMate-subset engine (`ui/highlight.js`)
  driven by **data-only grammar files** — Scheme (R7RS) is just the first
  grammar; nothing language-specific is hard-wired in the editor.
- **Portable**: a C99 + [WebUI](https://github.com/webui-dev/webui) shell uses
  the installed browser as its GUI. No Qt/GTK/Electron. The whole frontend
  is dependency-free JS and also runs in any plain browser.

## Repository layout

| Path | Purpose |
|---|---|
| `src/main.c` | ~400 lines of C99. WebUI bindings only: `read_file`, `write_file`, `list_dir`, `open_dialog`, `save_dialog`, `startup_files`. All editor state lives in JS. |
| `ui/index.html`, `ui/style.css` | App shell and Notepad-ish styling. |
| `ui/app.js` | Tabs, editor overlay (transparent `textarea` over a colored `<pre>`), menus, find/replace, encodings, status bar. |
| `ui/bridge.js` | File-I/O abstraction: native WebUI → dev server → plain browser (File System Access API / `<input type=file>` + download). |
| `ui/highlight.js` | Zero-dependency tokenizer engine: `match` / `begin`+`end` rules, repository includes, capture scopes, multi-line rule stack (TextMate-style `tokenizeLine(line, ruleStack)`). |
| `grammars/*.json` | **The extension mechanism.** Each file = one language. Drop a new file in, restart, done. |
| `themes/*.css` | Scope→color stylesheets (`scheme-light.css` ports the palette of [textmate-scheme-support](https://github.com/false-schemers/textmate-scheme-support)). Drop a file in, it appears in the Theme menu. |
| `vendor/webui/` | Unmodified source snapshot of [WebUI](https://github.com/webui-dev/webui) 2.4.2 (MIT) — the editor's only dependency, vendored so the project builds fully offline. See `vendor/webui/README.md`. |
| `tools/devserver.js` | Optional, dependency-free Node static server so you can use/dev the editor in a normal browser. |
| `test/` | Node unit tests for the engine + grammar, and `test.scm`, a Scheme torture-test corpus (numbers, chars, strings, vectors, datum comments). |

## Build (native app)

**No downloads needed.** WebUI — the only dependency — is vendored as a source
snapshot in `vendor/webui/`, and the build files compile it for you. All you
need is a C compiler.

**Linux / macOS** (GNU make):

```sh
make           # compiles vendored WebUI + ./sked — fully offline
make run       # build + run
make test      # run the tokenizer/grammar unit tests (needs node)
make clean
```

Optional: `make webui` downloads a *prebuilt* WebUI static library for your
platform into `./webui/` (from the [WebUI releases](https://github.com/webui-dev/webui/releases));
when present, `make` links against it instead of compiling the vendored source
— slightly faster builds. `make WEBUI_DIR=/path/to/webui` understands both the
unpacked-release layout and a source checkout's `dist/` layout.

**Windows, MSVC `cl`** — from a *Developer Command Prompt for VS*:

```bat
nmake /f NMAKEFILE           & rem compiles vendored WebUI + sked.exe — fully offline
nmake /f NMAKEFILE run
nmake /f NMAKEFILE test
nmake /f NMAKEFILE SUBSYSTEM=CONSOLE   & rem keep a console for WebUI logs
nmake /f NMAKEFILE webui     & rem optional: use a downloaded prebuilt WebUI instead
```

(MSVC has no `/std:c99` switch and doesn't need one — any VS2015+ `cl` compiles
this code. MinGW also works: compile `src\main.c` together with
`vendor\webui\src\webui.c` and `vendor\webui\src\civetweb\civetweb.c` per the
flags in the Makefile, or use a prebuilt MinGW release via `-lwebui-2-static`.)

Run from the repository root (the app serves `ui/index.html` and discovers
`grammars/` and `themes/` from the working directory):

```sh
./sked                  # starts with a demo buffer
./sked foo.scm bar.txt  # open files from the command line
```

Headless / remote use: `SKED_PORT=9090 ./sked` pins the HTTP port, and if no
browser is installed for WebUI to launch, `BROWSER=/bin/true SKED_PORT=9090
./sked` keeps the server running so you can point a browser at the URL yourself.

## Run in a plain browser (no C compiler needed)

```sh
node tools/devserver.js 8080     # no npm install needed
# open http://localhost:8080/ui/
```

Opening/saving then uses the File System Access API in Chromium, or falls back
to an `<input type=file>` picker and downloads in other browsers.

## Adding a language (the extension mechanism)

Drop a JSON file into `grammars/`. It is auto-discovered at startup (native and
dev-server modes; on plain static hosting add its name to `grammars/index.json`).

```jsonc
{
  "id": "mylang",
  "name": "My Language",
  "extensions": ["foo", "bar"],       // auto-selected for *.foo, *.bar
  "lineComment": "//",
  "brackets": [["(", ")"]],
  "patterns": [ { "include": "#comment" }, { "include": "#string" } ],
  "repository": {
    "comment": { "match": "//.*$", "name": "comment.line.mylang" },
    "string":  { "begin": "\"", "end": "\"", "name": "string.quoted.double.mylang",
                 "patterns": [ { "match": "\\\\.", "name": "constant.character.escape.mylang" } ] }
  }
}
```

Rule forms: `match` (single regex + optional `captures`), `begin`/`end`
(regexes + nested `patterns`, multi-line state carried across lines), and
`include: "#name"` into the `repository`. Scopes are dotted strings; the engine
turns `constant.language.boolean.true.scheme` into cumulative CSS classes
(`tok-constant tok-constant-language tok-constant-language-boolean
tok-constant-language-boolean-true tok-constant-language-boolean-true-scheme`),
so themes can style scopes as broadly or narrowly as they like — TextMate-style.

This is intentionally **not** full TextMate: regexes are JavaScript `RegExp`
(no Oniguruma), no injections, no plist. That keeps the engine at ~400 readable
lines while still handling nested block comments, multi-line strings, and
context-sensitive scopes (see `grammars/scheme.json`, which implements nested
`#| |#` comments, `#;` datum comments, operator-position keywords, bold
definition names, quoted/vector/box constant contexts, shared labels, all R7RS
number forms, character literals, and pipe-quoted symbols).

## Tests

```sh
node test/run-tests.js     # 60 tokenizer/grammar checks, exits non-zero on failure
```

`test/test.scm` is the visual-parity corpus (same constructs as the reference
TextMate-Scheme screenshots); open it in the editor to compare.
`test/dom-smoke.js` is an optional jsdom-based end-to-end UI test (dev tooling
only; it needs `npm install jsdom` and a running dev server).

## Keyboard shortcuts

`Ctrl+N/O/S/Shift+S/W` new/open/save/save-as/close · `Ctrl+F/H` find/replace ·
`F3/Shift+F3` find next/prev · `Ctrl+G` go to line · `F5` insert time/date ·
`Ctrl+=`/`Ctrl+-` font size · `Ctrl+Tab` next tab · `Tab` inserts two spaces.

## Known prototype limits (honest list)

- Full re-render of the highlight layer per keystroke (fast in practice:
  ~15 ms for 170 KB); coloring disables itself above 1 MB.
- No incremental "tokenize only changed lines" cache in the UI yet, though the
  engine is line-based and ready for it (`tokenizeLine(line, state)`).
- No print, no zoom, no drag-a-tab-to-reorder, no session restore.
- Find does not highlight all matches (selection-based navigation only).
- `<script src="webui.js">` 404s harmlessly when running in a plain browser.

## License

BSD 3-Clause — see [LICENSE](LICENSE).
