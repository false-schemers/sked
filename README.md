# Sked — a Notepad-like tabbed editor with syntax coloring
### C99 + WebUI, no other dependencies to install

Sked is a portable text editor prototype:

- **Notepad-style editing**: a **New File** submenu (File → New File) that
  lists Text plus every loaded grammar — C, C++, Common Lisp, CSS, Go, Haskell,
  HTML, Java, JavaScript, Markdown, Python, Rust, Scan-11, Scheme (R7RS) and
  Standard ML out of the box — and opens the new buffer with that language preselected and its
  extension in the untitled name (`Ctrl+Shift+N`, or `Shift`+click on `+`, uses the
  language chosen last again; right-clicking `+` shows the list, too); open/save/save-as; Sked can also run with **no tabs at
  all** (it starts that way when no file is given: the empty editor area shows
  the logo with New File and Open File, and so it does after the last tab
  is closed); an **Open Recent** submenu
  (File → Open Recent) listing the 10 most recently used files — the C
  backend keeps the list in the config file, so it survives between
  sessions, re-opening an already-open file just switches tabs, and entries
  whose file has disappeared remove themselves; Reopen Closed Tab (`Ctrl+Shift+T`) is
  above them — undo/redo
  (custom per-tab
  undo history that survives tab switches; undo and redo also bring the place
  of the change into view), cut/copy/paste, find & replace,
  go-to-line, word wrap, time/date (F5), special characters (Alt+V), status bar with Ln/Col, encoding
  (UTF-8/UTF-16 LE/BE, BOM) and EOL (CRLF/LF/CR) preservation. Files that are
  not valid Unicode open as Windows-1252 and are saved back unharmed; files
  with mixed line endings are saved with the most frequent one, which the
  status bar announces. Browser "AI"
  popups on text selections (e.g. Edge's Rewrite with Copilot) are
  suppressed in the editor by default via the standard `writingsuggestions`
  attribute, and so is Edge's menu on text selected in the reference pane. Edge's offer to
  write the text, a dot at the caret with a popup, is turned off when Sked starts it.
  **View → Selection Embellishment** allows all of this again (the
  choice is saved as `selectionEmbellishment` in the config file; the dot at the caret
  follows it after a restart).
- **Safe closing without browser dialogs**: unsaved buffers are continuously
  mirrored to a recovery store — one per-instance file
  `~/.sked-recovery-<pid>.json`. Closing the window with unsaved changes
  therefore never shows the browser's own "Leave site?" confirmation and
  never loses work — the next launch restores the unsaved buffers as unsaved
  tabs. The store follows the classic claim/ownership model (vim swap files
  work the same way): at startup an instance claims only *orphaned* files,
  ones whose owning Sked is no longer running. Starting a second Sked while
  one is running never duplicates the running one's unsaved buffers (it
  says so in the status bar), and two live editors can never overwrite each
  other's recovery data. **File → Exit** (`Ctrl+Q`) closes the app through
  Sked's own dialog instead: it lists the unsaved files and offers
  Save All / Discard All / Cancel.
  Undo history (up to about 1 MB of changes per document), selection and scroll
  position come back, too. Undoing back to the text of the file clears the
  unsaved mark, as before the window was closed.
  If several windows were closed, the unsaved work of all of them comes back
  in one window. A bar above the text tells how much was recovered, the tooltip
  of a tab where it comes from. Different versions of the same file get numbers,
  and saving one of them asks first.
- **Files of the last session**: if Sked ended by the close button of its window,
  a crash or a reboot, the files that were open come back as well, in the same
  order and at the same place in the text. **File → Exit** ends the session: the
  next start is empty.
- **File → Save All** saves every document with unsaved changes and asks for a
  file name where there is none yet.
- **Show in Folder** (right-click a tab) opens the folder of the file in Explorer
  or the file manager of the desktop, with the file selected.
- **Move Tab to Separate Window** (right-click a tab) opens another Sked window
  with this tab as it is: unsaved text, undo history, selection, language and
  encoding included. The old window lets go of it only after the new one has it.
- **Files changed by other programs**: whenever the Sked window is activated,
  all open files are compared with the disk. If some were changed or deleted,
  one dialog lists them: reload or keep each of them, or all at once. A reload
  can be undone (`Ctrl+Z`); a kept text counts as unsaved work. Saving compares
  once more, and asks before it replaces what another program has written.
- **Dropped files**: all files dropped on the window open, each in its own tab. On Windows
  this is the same as opening them with `Ctrl+O`: they are saved to their place, and are in Open
  Recent. On Linux and macOS the browser does not tell where they are. If it is based on
  Chromium, they can still be saved to their place, after it has asked for permission once;
  otherwise saving asks for a file name, and so it does for files without a place of their
  own, such as those in a zip archive.
- **Binary and very large files**: Sked asks before it opens a file that does not look like
  text, or one above 10 MB, which takes seconds to open and is slow to type in. If there are
  several, for example among the files dropped, it asks once for all of them; the others open in any
  case. UTF-16 without a byte order mark counts as binary: choose Open Anyway, and then Reopen with
  Encoding. `Ctrl+Shift+T` and the files of the last session come back without a question.
- **Print** (`Ctrl+P`, File menu) opens the print dialog of the browser, which can
  also make a PDF file. It prints the whole text as it is in the tab, in the
  colors of the theme, or of `sked-light` if the theme is dark, with line numbers if the editor shows them; long
  lines are wrapped. **Print Selection** (`Ctrl+Shift+P`) prints only the
  selected part, with its original line numbers. The file name and page numbers
  need a recent browser; in others turn on headers and footers in the dialog.
- **Revert Tab to Saved** (File menu) goes back to the text in the file and
  clears the Undo history. If that text is one of the undo steps, the changes
  made after it stay in Redo. It always asks first, and says whether Redo will
  be available.
- **Copy Indented** (`Ctrl+Shift+C`, Edit menu, right-click menu) copies the
  selection with the lines after the first moved left by the column where the
  selection starts, so that Paste and Indent gives the block the same shape at
  any other column. A line that starts further left than the selection just
  loses its indentation.
- **Paste and Indent** (`Ctrl+Shift+V`, Edit menu, right-click menu) pastes a
  block with its shape: every line after the first gets as many spaces in front
  as there are columns before the first pasted character. This does not depend
  on the language. Empty lines stay empty; tabs in the block become spaces
  where the shift would change their width. Paste and Paste and Indent in the menus work without
  a question of the browser; on Linux this needs `wl-paste`, `xclip` or `xsel`.
- **Auto Indent** for all languages that come with Sked: a new line gets the least
  indentation that makes sense, so that there is rarely any to delete. It starts where the line
  before it in the same bracket does. The first line in a bracket: in Scheme two
  columns after `(` and a name, else one, but `if`, `and`, `or`, `cond` and `begin`
  align with their first operand (`indentAlign` in the grammar file), and after `[`,
  which usually starts a clause or a binding and not a call, lines align with what
  follows it; in C one indent more than the statement.
  Outside of all brackets it starts at column 0. After `if (x)` in C nothing is added,
  and after a finished statement the next line goes back to where that one started.
  In Python a line starts where the statement before it does, one indent further after
  the `:` of `def`, `if` and so on, one level back after `return`, `raise`, `break`,
  `continue` and `pass`, and at column 0 after two empty lines. In Scan-11 it starts
  below the first item of the block, with or without braces, and at column 0 after an
  empty line outside of blocks; clauses with a `|` start below the `{`.
  C++, CSS, Go, Java, JavaScript and Rust follow the rules of C, Common Lisp those of Scheme;
  Haskell and Standard ML get one indent more after `=`, `of`, `let` and the like.
  In HTML a line starts where the one before does, one indent further if that ends
  with the start tag of an element (not of `<html>`, `<head>` or `<body>`), or below
  the first attribute inside a tag; `</` typed at the start of a line moves back below
  the start tag. In Markdown it starts where the line before does.
  `Backspace` in this indentation goes back a whole level; blanks typed on top of it
  go one by one. A `}` typed at the start of a line moves back below its statement.
  `Shift+Enter` starts a line without indentation. Only the line of the caret
  changes, never other lines or pasted text. Switch it off (or on) with Auto
  Indent under `Spaces` in the status bar. Not in files above 1 MB.
- **Line comments** (Edit menu, right-click menu), for languages that have them:
  Insert Line Comment (`Ctrl+;`) puts a marker and a space in front of the
  current line or all selected lines, at their smallest indentation; where a
  marker is already, another one without a space (`; x`, `;; x`, `;;; x`).
  Remove Line Comment (`Ctrl+Shift+;`) takes one away again. Empty lines are
  skipped, and the selection stays on the same text.
- **Block comments** (same menus): Insert Block Comment (`Ctrl+Alt+;`) puts the
  selection between the markers, with a space on both sides: `#| x |#`. Without
  a selection it starts an empty comment. Remove Block Comment
  (`Ctrl+Shift+Alt+;`) takes the markers and these spaces away from the
  innermost comment around the caret or selection. Markers, and whether
  comments can be nested, come from the grammar. Nothing is inserted where the
  result would not be one whole comment, and a message says why.
- **Line numbers**: a click selects the whole line, dragging selects several
  (and scrolls at the edges), `Shift`+click extends the selection to a line.
- **Go menu**: Go to Line (`Ctrl+G`; `123` or `123:45` = line:column), Go to
  Definition (`Ctrl+.`), Go to Matching Delimiter (`Ctrl+]`).
- **Matching delimiters**: Select to Matching Delimiter (`Ctrl+Shift+]`, Selection menu) selects
  what belongs together at the caret, and Go to Matching Delimiter (`Ctrl+]`, Go menu) goes to its
  other end, and back if pressed again. A bracket beside the caret comes first, it is the one
  that is highlighted; then the string, `|symbol|` or block comment that the caret is in; then a
  block without brackets, as in Python.
- **Go to Definition** (`Ctrl+.`, Go menu, right-click menu) looks up the selected
  name, or the one at the caret, among the definitions the colorizer shows in
  bold: the nearest one above, or else below. Those inside other functions are
  left out. Pressed again, it goes on to the next definition of the same name,
  and after the last one back to where you started. It knows the current file
  only, and no parameters or `let` variables. In C, it finds functions, macros,
  global variables, `typedef` names, `struct`, `union` and `enum` tags and `enum`
  constants; prototypes, local variables and members are left out.
- **Messages** about something that could not be done pop up over the text for a
  moment, or until the next click or command, and never get in the way of typing.
- **Selection menu** (right of Edit): Select All (`Ctrl+A`), Select to
  Matching Delimiter; Convert Spaces to Tabs and
  Convert Tabs to Spaces, which change only the selection and, with the current
  tab stops (`Tabs` in the status bar), leave the text where it is on the screen
  (a single space between words stays a space); followed by commands
  configured in the `[selection]` section of the config file, enabled only
  when the selection is nonempty. Each config line has the form
  `<id>: <Menu Name> [<Shortcut>] = <definition>`, where the id is a number
  starting from 0 that sets the menu order, the optional shortcut is shown
  exactly as written and bound as that key combo (e.g. `[Ctrl+Alt+U]`), and
  the definition is either a predefined symbol — `lowercase`, `uppercase`,
  `titlecase`, `trim-eol`, `trim`, `sort-asc`, `sort-desc`, `reverse-lines` —
  or an external command: the word `run`, then the command line exactly as
  written (no quoting), e.g. `3: Reverse = run rev ${IN} > ${OUT}`. A `run`
  command must contain `${IN}` and `${OUT}` (full paths of temporary files:
  the first holds the selected text, the second is read back as the
  replacement); `${COL}` is replaced by the 0-based column of the selection
  start, as it is on the screen: a tab counts up to the next tab stop, `${TAB}` by the
  distance of the tab stops (`Tabs` in the status bar), `${MARGIN}` by the right margin column (e.g.
  `4: Fill = run fmt -w ${MARGIN} ${IN} > ${OUT}`), and `${ARGS}` — if present — makes a small *Arguments:* dialog
  appear first, whose entered text is inserted verbatim. The command is
  executed by the shell with Sked's own directory as the current directory,
  so tools placed next to the executable need no path; it is stopped after
  `selectionTimeout` seconds. The two paths are put in quotes where needed. The output file must
  be valid UTF-8 without zero bytes and no larger than `selectionOutputLimit`
  bytes; a non-zero exit code, a missing output file or invalid output leaves
  the selection untouched and a message says why. The replacement — by a
  transform or by a `run` command — is inserted as a single undo step and
  stays selected. The two default commands are written into `~/.skedrc` when the file is
  created or has no `[selection]` section — nothing is hardwired: an empty section
  yields no commands. The section is preserved
  verbatim (comments included) and hand edits show up the next time the
  menu opens, without a restart. Menus never steal the editor's keyboard
  focus, so the selection highlight stays visible while a menu is pulled
  down or used.
- **Right margin**: View → Right Margin shows or hides a dotted line, View →
  Right Margin Column… moves it (80 at first); both are in the gear menu of the
  status bar, too. The line changes nothing in the text. External commands get
  the column as `${MARGIN}`, even while the line is hidden.
- **Reference pane**: View → Reference Pane (`Ctrl+\`) shows the text of the tab a second
  time above the editor, to look at one part while editing another. It is for
  reading only and scrolls by itself, without word wrap; edits below appear in it,
  and the lines it shows stay in place when others are added or removed above
  them. Text can be selected and copied there (`Ctrl+C`, right-click menu): drag,
  double-click a word, triple-click a line, `Shift`+click extends the selection. A
  double-click on a line number, or Go to This Line in the right-click menu, takes
  the editor to that line. Drag the border below the pane to resize it; × or the
  same command closes it. Each tab has its own pane, until the tab is closed.
- **Preview pane**: View → Preview Pane (`Ctrl+Shift+\`) shows what a Markdown or HTML
  text looks like, in the place of the reference pane: a tab shows one of the two, and
  asking for the other switches. × or the same command closes it.
  - It follows your edits, saved or not, half a second after you stop typing, and what you
    edited comes into view. In very long texts it waits longer, and while text is selected
    in the pane it waits, too. If drawing takes more than a second, it does not refresh by
    itself, but the round arrow in its corner turns blue.
  - The round arrow reloads the pane, also with images and styles that have changed on the
    disk.
  - The button with two arrows makes the text and the preview scroll together, whichever of
    them you scroll. It is on (blue) at first; Sked remembers your choice.
  - View → Auto Preview, off at first, opens the pane by itself with each Markdown or HTML
    document you open, also with those of the last session. A pane you close stays closed.
  - A double-click, or Go to This Line in the right-click menu, takes the editor to that
    place in the text. Text can be selected and copied.

  Images and styles are read from the folders beside the file. Those from the internet are left
  out until you click Load images. Scripts and forms do not work, and links only tell their
  address, except those within the page. Markdown looks similar to GitHub: tables, task lists,
  alerts, footnotes, code in colors, on a light or dark page as the theme is. The font size of the editor
  makes the preview larger or smaller, too.
- **Open in Browser** (View menu) opens the saved HTML file in your default browser, scripts
  and all. A message reminds you of unsaved changes, which are not in it.
- **Insert Character**: `Alt+V` (Edit menu, right-click menu) shows characters that are not
  on the keyboard, in the font of the text, each with the key that inserts it: `Alt+V`, then
  `M` inserts an em dash.
  - `Alt` can stay down, and `Shift` makes no difference for letters.
  - The arrow keys and `Enter`, or a click, work as well; `Ctrl`+click keeps the panel open.
    The last character used is chosen already, so `Alt+V`, `Enter` repeats it.
  - `V`, `Esc` or a click elsewhere closes the panel.
  - A pair, such as quotes, goes around the selected text; if nothing is selected, the cursor
    goes between the two.
  - It works in the find bar, too.
  - At first there are dashes, quotes, math signs, arrows, some Greek letters and others. The
    characters and their keys are in the config file, see `[characters]` below.
- **White space and non-ASCII characters**: View → White Space (`Ctrl+Alt+T`)
  shows spaces as dots and tabs as arrows; View → Non-ASCII Characters
  (`Ctrl+Alt+A`) draws a thin rectangle around everything that is not ASCII, also
  around invisible characters such as no-break and zero-width spaces. Their color
  is that of the background with one third of the text color. Both only change the
  picture, never the text. A command in `[selection]` with the same
  shortcut takes precedence. Not shown with word wrap in files of more than a
  million characters, and only the first 20,000 signs around the visible part.
- **Themes**, in the Theme menu of the status bar: four light ones, `gruvbox-light`, `sked-light`,
  `solarized-light` and `vscode-light`, and six dark ones, `dracula-dark`, `monokai-dark`,
  `nord-dark`, `one-dark`, `sked-dark` and `solarized-dark`.
  More can be added, see [Adding a theme](#adding-a-theme).
- **Editor font**: any installed font whose characters all have the same width, set as
  `editorFont` in the config file, see [below](#configuration-file).
- **Menu bar**: a click opens a menu, and as long as one is open, moving the mouse along the bar
  opens the others.
- **Clickable status bar** (as in VS Code): the size of the text comes first, and its menu shows
  lines, characters and bytes and sets which of them the status bar has. Bytes are those of the
  file if it were saved now. `Ln, Col` opens Go to Line;
  the language, font size, theme and gear icons open the
  Language, Format (font size, word wrap), Theme and View menus; `Spaces` sets the
  indentation and Auto Indent, `Tabs` how wide actual tabs in the text are displayed (tab stops
  every 1, 2, 4 or 8 columns, 8 at first). The two are independent, and neither
  changes tabs already in the text. Language, Format and Theme are found only here: if the status
  bar is hidden, View → Status Bar brings it back. The encoding and line ending indicators choose how the file
  will be saved: UTF-8 with or without BOM, UTF-16 LE/BE, Windows-1252;
  CRLF, LF or CR. Changing them marks the file as unsaved.
  **Reopen with Encoding** (there and in the File menu) is for a file that Sked
  has read with the wrong encoding: it offers also Windows-1250, 1251, 1253, 1254
  and 1257, ISO 8859-2 and 8859-15, KOI8-R, CP866 and UTF-16 without BOM, with a
  preview. The file is then saved in that encoding, and clears the Undo history
  like Revert Tab to Saved. In a narrow
  window the less important indicators are hidden.
- **Code-editor conveniences**: the matching `()`/`[]`/`{}` is highlighted at
  the caret (brackets inside strings, `|pipe-quoted symbols|` and comments
  are ignored — vertical bars act as double quotes for symbols; unmatched
  brackets flagged red),
  `Ctrl+Shift+]` selects to the matching one (`Ctrl+]` jumps there and
  back), and Tab/Shift-Tab
  indent/dedent the selected lines by a configurable width (2 spaces by
  default — `Spaces` in the status bar).
- **Blocks without brackets**, in Python and Scan-11: `Ctrl+Shift+]` with the caret at the
  word that starts a block (`def`, `if`, `else`... in Python, `do`, `of`, `cond`, `handle`
  or `record` and its name in Scan-11) selects from there to its end, and `Ctrl+]` goes to
  the end; from the end, both go back to the start of the innermost block there. In Python
  the `:` counts, too, and double-clicking it selects the block. Brackets and strings at the caret
  come first. Comments behind the last line of a block are not part of it.
- **Language-sensitive double-click**: double-clicking a name, number or
  other constant selects the whole atom as the grammar of the language tokenizes
  it (in Scheme `string->number`, `#x17`, `#\newline`...), and
  double-clicking a bracket selects through its matching bracket. Which
  scopes count as atomic is declared by the grammar file (`atomScopes`); Plain Text keeps the native double-click.
  Double-clicking a string quote (opening or closing) or a vertical bar
  selects the whole string literal or `|pipe-quoted symbol|` — multiline
  literals and escaped quotes included, exactly where the colorizer detects
  their start and end — and `Ctrl+Shift+]` does the same for the literal at
  the caret (also from anywhere inside it).
  Block comments work the same way: double-clicking `#|` or `|#` selects the
  whole comment, `Ctrl+Shift+]` does so from anywhere inside it, and `Ctrl+]`
  jumps to its other end. Comments nested in it are balanced; nothing
  else inside plays any role, be it quotes, `;`, bars or brackets. The markers
  come from the `comment.block` rules of the grammar; comments nest if the rule
  includes itself.
  Expression comments, too: double-clicking `#;`, or the bracket that ends the
  expression after it, selects both; `Ctrl+Shift+]` and `Ctrl+]` treat them as
  a pair. From the opening bracket it is the expression alone.
- **Scheme** (`grammars/scheme.json`, for `.scm`, `.ss`, `.sls`, `.sld` and `.sf`): R7RS,
  see *Syntax coloring* below.
- **C** (`grammars/c.json`, for `.c` and `.h`): C99, and most of what C11, C17 and
  C23 have added (`_Generic`, `constexpr`, `0b1010`, `1'000`...). Misspelt numbers and
  unknown escapes in strings are flagged. The grammar goes line by line and knows a
  function definition by its start in the first column.
- **Python** (`grammars/python.json`, for `.py`, `.pyw` and `.pyi`): f-strings with the
  code in them, also nested; `match`, `case` and `type` where they are keywords.
  Definitions are functions, classes, and names assigned to in the first column.
- **Scan-11** (`grammars/scan11.json`, for `.s11`), the algebraic notation for Scheme:
  nested `{- -}` comments, Scheme data after `\`, and the names that `val`, `let`, `label`,
  `syntax`, `parameter` and `record` define.
- **HTML** (`grammars/html.json`, for `.html`, `.htm` and `.xhtml`): scripts and styles in
  it are JavaScript and CSS, and end at `</script>` and `</style>` whatever is open in
  them. The block commands (`Ctrl+Shift+]`, `Ctrl+]`) work for elements with an end tag,
  and Go to Definition goes from `#name` to `id="name"`.
- **Markdown** (`grammars/markdown.json`, for `.md`, `.markdown`, `.mdown` and `.mkd`), with
  what GitHub adds: tables, task lists, strikethrough, footnotes, alerts, bare addresses;
  and front matter. Code blocks with the name, an alias or a file extension of a language
  after the ` ``` ` have its colors. Go to Definition goes from `[text][name]`, `[name]` and
  `[^1]` to the address or footnote.
- **CSS** (`grammars/css.json`, for `.css`), also nested rules. Go to Definition finds
  custom properties (`--name`) and `@keyframes`.
- **Languages in others**: in a script, a style or a code block, Auto Indent and the comment
  commands follow the language at the caret.
- **C++, Common Lisp, Go, Haskell, Java, JavaScript, Rust, Standard ML**: colors, comment
  commands, brackets, Go to Definition and Auto Indent, with less care for details
  than the languages above. All but C++ are converted TextMate grammars, see
  *TextMate grammars* below. TypeScript files (`.ts`, `.tsx`) open as JavaScript,
  whose grammar knows types, too. C++ (`grammars/cpp.json`) is based on the C grammar.
  Go to Definition finds functions, classes and other types; in Haskell, functions with
  a type signature; in Go, also variables and constants declared in the first column,
  but not those in a `const ( )` or `var ( )` group.
- **Tabs**, with an undo history for each tab, dirty markers, middle-click close. If they do not all
  fit, arrows at both ends scroll them, also while held down, and so does the mouse wheel.
- **Find and replace** in a bar above the text (Ctrl+F, Ctrl+H): match case,
  whole word, regular expressions (`^`/`$` per line; `$1`, `$&`, `\n`, `\t` in the
  replacement), all matches marked in pale orange and counted. Words are
  letters, digits and `_`, plus the `wordChars` of the grammar file: in Scheme
  a whole word is a whole symbol. A grammar file without `wordChars` is asked
  instead: every character `?` for which `a?b` is colored as one atom
  (`atomScopes`) counts. `Ctrl+Left` and `Ctrl+Right` (with `Shift`: selecting)
  move by the same words, `Ctrl+Backspace` and `Ctrl+Delete` delete them; in
  Plain Text all of these work as in any browser.
- **Where the matches are**: while the find bar is open, a transparent strip
  beside the scroll bar shows how the matches are spread over the whole text.
  Matches close to each other share a line, the longer the more there are; the
  dark piece (pale in dark themes) is the current match, further right the later
  it comes among those of its line. The shaded area is the part in view. The strip
  takes no room, and the mouse works through it. Mark All (`Alt+A`) switches it
  together with the marks in the text; there is none if the whole text is in view.
- **Syntax coloring** via a small TextMate-subset engine (`ui/highlight.js`)
  driven by **data-only grammar files**, some of them converted from
  TextMate grammars — Scheme (R7RS) was just the first grammar; nothing language-specific is hard-wired in the editor.
  In Scheme, quoted data is colored as a constant from the quote through its
  matching `)`/`]`/`}`, across lines; quasiquoted (`` ` ``) data is colored the
  same way except that `,` and `,@` resume normal scopes for the unquoted
  parts; `#;` datum comments follow the whole datum, including nested lists
  and strings.
- **Portable**: a C99 + [WebUI](https://github.com/webui-dev/webui) shell uses
  the installed browser as its GUI. No Qt/GTK/Electron. The whole frontend
  is plain JS, with one library for the Markdown preview, and also runs in any plain browser.

## Repository layout

| Path | Purpose |
|---|---|
| `src/main.c` | C99. WebUI bindings only: `read_file`, `write_file`, `file_stamp`, `list_dir`, `open_dialog`, `save_dialog`, `startup_files`, `recent_files`/`recent_touch`/`recent_remove`/`recent_clear`, `get_config`/`set_setting`, `recovery_store`/`recovery_claim`, `run_filter`, `show_in_folder`, `open_in_browser`, `read_clipboard`, `drag_entered` (Windows: paths of dropped files), `move_out`/`move_state`/`moved_claim`/`moved_done`, `ui_ready`. All editor state lives in JS. |
| `src/config.c`, `src/config.h` | The user configuration file `~/.skedrc` (settings, Open Recent list, languages of file extensions, Selection menu commands, characters; adds missing sections) — pure C99, no WebUI dependency, unit-tested standalone. |
| `src/sked.rc`, `src/sked.ico` | The icon of `sked.exe` (Windows), made from `ui/logo.png`. |
| `ui/index.html`, `ui/style.css` | App shell and Notepad-ish styling. |
| `ui/logo.png` | The logo: About dialog and window icon. |
| `ui/app.js` | Tabs, editor overlay (transparent `textarea` over a colored `<pre>`), menus, find/replace, reference pane, preview, encodings, status bar. |
| `ui/bridge.js` | File-I/O abstraction: native WebUI → dev server → plain browser (File System Access API / `<input type=file>` + download). |
| `ui/search.js` | The search engine of the find bar; runs regular expressions as a Web Worker, so that a runaway one can be stopped. |
| `ui/characters.js` | The characters of Insert Character: the default set and the lines of the config file. |
| `ui/indent.js` | The rules of Auto Indent, and where blocks without brackets start and end. |
| `ui/preview.js` | The preview: Markdown with GitHub's additions, files beside the text, the frame without scripts. |
| `ui/highlight.js` | Zero-dependency tokenizer engine: `match` / `begin`+`end` rules, repository includes, capture scopes, multi-line rule stack (TextMate-style `tokenizeLine(line, ruleStack)`). Reads converted TextMate grammars by TextMate's own rules. |
| `grammars/*.json` | **The extension mechanism.** Each file = one language. Drop a new file in, restart, done. |
| `grammars/LICENSES.md` | Sources and licenses of the grammars converted from TextMate grammars. |
| `themes/*.css` | The themes: scope→color stylesheets, which can also set the colors of the window (see `nord-dark.css`). `sked-light.css` ports the palette of [textmate-scheme-support](https://github.com/false-schemers/textmate-scheme-support), `nord-dark.css` has the colors of [Nord](https://www.nordtheme.com), `vscode-light.css` those of Light 2026, the default light theme of VS Code, and the others those of the themes they are named after ([Dracula](https://draculatheme.com), [Gruvbox](https://github.com/morhetz/gruvbox), Monokai, One Dark of Atom, [Solarized](https://ethanschoonover.com/solarized)). See [Adding a theme](#adding-a-theme). |
| `vendor/webui/` | Source snapshot of [WebUI](https://github.com/webui-dev/webui) 2.4.2 (MIT) with five small patches — vendored so the project builds fully offline. See `vendor/webui/README.md`. |
| `vendor/markdown-it/` | [markdown-it](https://github.com/markdown-it/markdown-it) 14.4.1 (MIT), unchanged. Loaded when a Markdown text is previewed for the first time. |
| `tools/textmate.js`, `tools/textmate.json` | Makes a grammar file out of a TextMate grammar; what it needs to know per language. |
| `tools/devserver.js` | Optional, dependency-free Node static server so you can use/dev the editor in a normal browser. |
| `test/` | Tests of the coloring engine, grammars, search, Auto Indent, preview, Insert Character, user interface and C code, and `test.scm`, a Scheme torture-test corpus (numbers, chars, strings, vectors, datum comments). |

## Build (native app)

**No downloads needed.** WebUI, all the build depends on, is vendored as a source
snapshot in `vendor/webui/`, and the build files compile it for you. All you
need is a C compiler.

**Linux / macOS** (GNU make):

```sh
make           # compiles vendored WebUI + ./sked — fully offline
make run       # build + run
make test      # run the tests (needs node)
make clean
```

**Windows, MSVC `cl`** — from a *Developer Command Prompt for VS*:

```bat
nmake /f NMAKEFILE           & rem compiles vendored WebUI + sked.exe — fully offline
nmake /f NMAKEFILE run
nmake /f NMAKEFILE test
nmake /f NMAKEFILE SUBSYSTEM=CONSOLE   & rem keep a console for WebUI logs
```

(MSVC has no `/std:c99` switch and doesn't need one — any VS2015+ `cl` compiles
this code. MinGW also works: compile `src\main.c` together with
`vendor\webui\src\webui.c` and `vendor\webui\src\civetweb\civetweb.c` per the
flags in the Makefile.)

### Packages

`make package` (Linux, macOS) and `nmake /f NMAKEFILE package` (Windows) build
Sked and pack it into `sked-<version>.tar.gz` or `sked-<version>.zip`. The
version number comes from the file `VERSION`; change it there for a new
release.

A package needs no installation: unpack it anywhere, and start the
`sked` or `sked.exe` in the `sked-<version>` folder. Keep the folder together: the
program needs the files next to it. It contains the program, `ui/`,
`grammars/`, `themes/`, `vendor/markdown-it/`, the documentation and the licenses. Settings stay in
your home directory (see below), so a newer version unpacked next to an older
one uses the same settings. A web browser must be present. A package runs on
the kind of system it was built on: the same processor type and, on Linux, a
C library at least as new.

### Running

Sked can be started from any directory, also by "Open with", a shortcut or a
link: it finds `ui/`, `grammars/`, `themes/` and `vendor/` next to its program. Names of files
to open may be relative to the current directory:

```sh
./sked                  # starts without a document
./sked foo.scm bar.txt  # open files from the command line
./sked --pick-engine    # choose the browser that shows Sked
```

Sked shows its window with a browser that is installed: Chrome, Edge, Epic, Vivaldi, Brave,
Firefox, Yandex or Chromium. By itself it takes one that is running, or else the first of these
that it finds. `--pick-engine` opens no window; it lists the installed ones in the
terminal, marks the one in use, and reads the number of another one. The choice is kept as `engine`
in the config file and counts from the next start on; if the browser is removed later, Sked
chooses by itself again. Help → About shows the browser in use. (On Windows, where `sked.exe` has no terminal, the list appears in a console
window of its own.)

Firefox shows Sked in an ordinary window with its address bar. On a Mac the list has Safari, too,
which can only show it as an ordinary tab: it has no windows without address bar that other
programs can open. There Exit cannot close the tab, and some shortcuts may belong to Safari.

## Configuration file

Sked keeps its settings and the Open Recent list in one human-editable
file in the user's home directory — `~/.skedrc` (`%USERPROFILE%\.skedrc`
on Windows). It is created on first run and rewritten when you change
settings in the editor; to change settings by hand, edit it and restart
Sked. When the editor writes the file, unknown keys are preserved, and so are
your comments in `[extensions]`, `[selection]` and `[characters]`; comments elsewhere are
replaced. Help → About shows the exact path.

```ini
[settings]
theme = sked-light.css     # any stylesheet in themes/: sked-dark.css, one-dark.css, solarized-light.css, ...
editorFont = auto          # editor font, e.g. Cascadia Mono (see below)
fontSize = 14              # editor font size in pixels (8..40)
indentSize = 2             # Tab/Shift-Tab indent: 1, 2, 4 or 8 spaces
autoIndent = true          # indent new lines of code
tabSize = 8                # tab stops for tabs in the text: 1, 2, 4 or 8
rightMargin = 80           # right margin column (1..1000)
showRightMargin = false    # true shows a dotted line there
showWhiteSpace = false     # true shows spaces as dots, tabs as arrows
showNonAscii = false       # true marks characters that are not ASCII
wordWrap = false           # true | false
lineNumbers = true         # true | false
statusBar = true           # true | false
findCase = false           # options of the find bar: match case,
findWord = false           # whole word,
findRegexp = false         # regular expression,
findMarkAll = true         # mark all matches, in the text and beside the scroll bar
previewSync = true         # the preview pane and the text scroll together
autoPreview = false        # open the preview pane with each Markdown or HTML document
statusCount = characters   # what the status bar counts: lines, characters or bytes
newFileType = python.json  # the last choice under New File, used by Ctrl+Shift+N
engine = edge              # the browser that shows Sked, see Running; without it Sked chooses
selectionTimeout = 20      # seconds a run command may take (0 = unlimited)
selectionOutputLimit = 1048576  # max bytes read from a run command's
                          # ${OUT} file (0 = unlimited)
selectionEmbellishment = false  # true allows the browser's selection
                                # popups (e.g. Rewrite with Copilot) and,
                                # after a restart, its dot at the caret

[extensions]
# optional: languages of file extensions, if not the usual ones
.abc =                     # Plain Text
.xyz = javascript.json     # the name of a file in grammars/

[selection]
# Selection menu commands, one per line, verbatim:
#   <id>: <Menu Name> [<Shortcut>] = <symbol>
# symbols: lowercase, uppercase, titlecase,
#   trim-eol, trim, sort-asc, sort-desc, reverse-lines
# or = run <command> with ${IN}, ${OUT}, and
#   optionally ${COL}, ${TAB}, ${MARGIN} and ${ARGS} (see above)
0: Convert to lowercase = lowercase
1: Convert to UPPERCASE [Ctrl+Alt+U] = uppercase
3: Reverse = run rev ${IN} > ${OUT}

[characters]
# Edit > Insert Character (Alt+V), one per line, verbatim:
#   <key> = <character or pair> (<shown instead>)
m = —
[ = “
t = U+0009 (Tab)

' = “”
= = ≠

[recent]
# Open Recent list, one path per line, most recently used first (max 10)
C:\Users\me\notes.scm
C:\Users\me\todo.txt
```

In `[settings]` and `[extensions]` a `#` after a space starts a comment. In the other
sections a comment needs a line of its own.

`newFileType` is there only after a language has been chosen under New File; without it
`Ctrl+Shift+N` is the same as `Ctrl+N`. Text does not count as a choice, since it has `Ctrl+N`.

`[extensions]` is optional, and Sked does not add it. Each line gives an extension a language, by
the name of its file in `grammars/`, whatever the grammar files say. With nothing after the `=`
such files open as Plain Text. Changes count after a restart. Versions up to 1.1.8 remove the
section when they write the file.

`editorFont` is the name of an installed font, without quotes. `auto` is Consolas or, where that is
missing, Courier New or the system's own monospaced font. The same font is used if the one named
is not available, and for characters it does not have; a short message says so in the first case.
All characters of the font must have the same width, or the cursor would not be where the text is:
any other font counts as not available.

In `[characters]` the key is one letter, digit or sign, but not `v`, which closes the
panel, nor `#` or `;`, which start a comment. Capitals are the same as small letters; if a
key is there twice, the last line counts. After the `=` comes the character, or two for a
pair, or their codes: `U+00AB U+00BB` is `«»`. What follows in parentheses, after a space, is
shown in the panel instead, for characters one cannot see. A blank line starts a new row.
Changes count the next time the panel opens.

If the file has no section `[selection]` or `[characters]`, for example because it comes from
an older version, Sked adds the section with its default lines when it starts. A section
that is there is used as it is, even if it is empty. Versions before 1.1.6 do not know
`[characters]` and remove it when they write the file.

Before version 1.1.7 the themes `sked-light.css` and `sked-dark.css` were called
`scheme-light.css` and `scheme-dark.css`; Sked changes the old names in the config file when it starts.

If you upgraded from a version that kept the recent list in
`sked-recent.txt` next to the executable, those paths are imported once
into the new config file.

All paths — file names, the config file, the command line — are handled as
UTF-8 everywhere inside Sked. On Windows they are converted to UTF-16 only
at the Win32 API boundary (file dialogs, directory listing, file I/O), so
files and directories with non-ASCII names open, save and list correctly,
and `.skedrc` stores them as plain UTF-8.

Headless / remote use: `SKED_PORT=9090 ./sked` pins the HTTP port, and if no
browser is installed for WebUI to launch, `BROWSER=/bin/true SKED_PORT=9090
./sked` keeps the server running so you can point a browser at the URL yourself.

## Run in a plain browser (no C compiler needed)

```sh
node tools/devserver.js 8080     # no npm install needed
# open http://localhost:8080/ui/
```

The server accepts connections from this computer only, because its API can
run the configured `run` commands.

Opening/saving then uses the File System Access API in Chromium, or falls back
to an `<input type=file>` picker and downloads in other browsers.

## Adding a language (the extension mechanism)

Drop a JSON file into `grammars/`, and restart: Sked uses all `.json` files there. (On plain
static hosting this needs a server that lists the files of a folder, as many do.)

```jsonc
{
  "id": "mylang",
  "name": "My Language",
  "extensions": ["foo", "bar"],       // auto-selected for *.foo, *.bar
  "lineComment": "//",                // optional: else taken from the rule comment.line
  "expressionComment": "#;",          // optional: comments out the expression after it
  "definitionScopes": ["entity.name"],  // optional: names that Go to Definition finds
  "globalDefinitions": true,          // optional: ... wherever they are, as in C
  "textmate": true,                   // only in converted grammars: read by TextMate's own rules
  "quotes": "\"'",                    // optional: literals in these end with the line, as in C
  "indent": "braces",                 // optional: Auto Indent as in C; "lisp": as in Scheme; "lines": as in
                                      // Python and Scan-11, with more keys: see ui/indent.js
  "indentAlign": ["if", "or"],         // optional, with "lisp": what aligns with the first operand
  "aliases": ["ml"],                  // optional: more names for code blocks in Markdown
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
`include: "#name"` into the `repository`. An `end` like `(")|$` ends the rule at the
end of a line at the latest. Scopes are dotted strings; the engine
turns `constant.language.boolean.true.scheme` into cumulative CSS classes
(`tok-constant tok-constant-language tok-constant-language-boolean
tok-constant-language-boolean-true tok-constant-language-boolean-true-scheme`),
so themes can style scopes as broadly or narrowly as they like — TextMate-style.

To change the file extensions of a language just for yourself, use `[extensions]` in the
[config file](#configuration-file). To change them for good, edit `extensions` in
its grammar file and restart Sked. New files get the first one. For a converted
grammar, change them in `tools/textmate.json` as well, or the next conversion brings
the old ones back.

For grammars written for Sked, this is intentionally **not** full TextMate: regexes are
JavaScript `RegExp` (no Oniguruma), no injections, no plist. That keeps this part of
the engine at ~500 readable lines while still handling nested block comments, multi-line strings, and
context-sensitive scopes (see `grammars/scheme.json`, which implements nested
`#| |#` comments, `#;` datum comments, operator-position keywords, bold
definition names, quoted/vector/box constant contexts, shared labels, all R7RS
number forms, character literals, and pipe-quoted symbols).

### Languages in others

In a grammar with `"textmate": true`, a `begin`/`end` rule can have `"embed": "javascript"`,
the id, name, alias or file extension of the language between them, or `"$1"` for what a
group of `begin` matched, as in the code blocks of Markdown. That text is read by the
other grammar, and nothing in it can hide the `end`. See `grammars/html.json` and
`grammars/markdown.json`.

### TextMate grammars

Most languages have a TextMate grammar already, for VS Code, Sublime Text or GitHub.
`tools/textmate.js` (needs only Node) turns one into a grammar file of Sked:

```sh
node tools/textmate.js lua.tmLanguage.json lua   # writes grammars/lua.json
```

It reads JSON and XML (`.plist`, `.tmLanguage`). Good places to look are the
`extensions/*/syntaxes` folders of a VS Code installation and the collection
[tm-grammars](https://github.com/shikijs/textmate-grammars-themes), which also tells
the license of each. Colors work at once. From the folder of a VS Code extension it takes
the file extensions and comment markers as well, and languages with `{ }` get the Auto
Indent of C. For Go to Definition and corrections, add an entry to
`tools/textmate.json`, which explains itself, and convert again. The converter tells
what it had to leave out: rules with `while` and grammars included from other files. It
is no good for very large grammars with recursive patterns, such as the one for C++.
Sources and licenses of the grammars converted for Sked are in `grammars/LICENSES.md`.
The tool is part of the source code, not of the packages.

## Adding a theme

Copy a stylesheet in `themes/` under another name, change its colors and restart Sked: it is in
the Theme menu, which has all `.css` files of this folder. If the name
contains `dark`, the window with its scroll bars is dark, too, and printing uses the colors of
`sked-light`.

- `.editor-surface` has the colors of the background, the plain text and the cursor.
- `.tok-…` are the scopes of the grammars, as described above. Of rules that fit the same text
  the later one counts, so put special ones, such as `.tok-keyword-control`, after general
  ones, such as `.tok-keyword`.
- The window has colors of its own: `--ui-bg`, `--ui-text`, `--ui-accent`, `--gutter-bg` (line
  numbers) and others at the start of `ui/style.css`. A light theme sets them in `body` (see `vscode-light.css`), a dark
  one in `body.dark` (see `nord-dark.css`).
- `html.dark` in a dark theme has the colors of the Markdown preview.

## Tests

```sh
node test/run-tests.js     # 242 tokenizer/grammar checks, exits non-zero on failure
node test/search-test.js   # 38 checks of the search engine
node test/indent-test.js   # 112 checks of Auto Indent and blocks
node test/textmate-test.js # 86 checks of converted grammars and the converter
node test/preview-test.js  # 35 checks of the preview: Markdown, addresses of files
node test/characters-test.js # 27 checks of Insert Character: config lines, keys
make test                  # the above, plus the C unit tests: config file and native bindings
```

`test/test.scm` is the visual-parity corpus (same constructs as the reference
TextMate-Scheme screenshots); open it in the editor to compare.
`test/dom-smoke.js` is an optional jsdom-based end-to-end UI test (dev tooling
only; it needs `npm install jsdom` and a running dev server). The checks in
`test/ui-regression.js` are part of it and also run in a real browser: start
the dev server and open `http://localhost:8080/test/ui-regression.html`.
They reset the dev server's own settings, never `~/.skedrc`.

## Keyboard shortcuts

`Ctrl+N/O/S/Shift+S/W/Q` new text file/open/save/save-as/close tab/exit · `Ctrl+Shift+N` new file in the language chosen last · `Ctrl+P` print · `Ctrl+Shift+P` print selection · `Ctrl+Z/Y` undo/redo ·
`Ctrl+F/H` find/replace · `F3/Shift+F3` find next/prev (in the find bar also
`Enter/Shift+Enter`; `Alt+C/W/R/A` match case/whole word/regular expression/mark all) · `Ctrl+G` go to line or line:column ·
`Ctrl+.` go to definition · `Ctrl+Shift+C` copy indented · `Ctrl+Shift+V` paste and indent ·
`Ctrl+Shift+]` select to matching delimiter: a bracket, string, `|symbol|`, comment or block ·
`Ctrl+]` go to matching delimiter (press again to jump back) · `Esc` close the find bar, or go back to the text from a pane · `F5` insert time/date · `Alt+V` insert character ·
`Ctrl+;`/`Ctrl+Shift+;` insert/remove line comment ·
`Ctrl+Alt+;`/`Ctrl+Shift+Alt+;` insert/remove block comment ·
`Ctrl+=`/`Ctrl+-`, touchpad pinch or `Ctrl`+wheel font size · `Ctrl+Tab` next tab ·
`Ctrl+\`/`Ctrl+Shift+\` reference pane/preview pane · `Ctrl+Alt+T` white space · `Ctrl+Alt+A` non-ASCII characters · `Ctrl+Shift+T` reopen closed tab (right-click a tab or `+` for more) · `Tab`/`Shift+Tab`
indent/dedent selection by `indentSize` spaces (1/2/4/8, `Spaces` in the status bar);
`Shift+Enter` new line without indentation;
`Tab` without a selection inserts the same number of spaces.

## Known prototype limits (honest list)

- Coloring disables itself above 1 MB, and with it Auto Indent and the selection of
  blocks without brackets.
- Sked cannot open files above 45 MB, in a browser above 500 MB.
- Auto Indent cannot know where a Python block ends, except after `return` and the
  like: before `else:`, for example, press `Backspace` once.
- Auto Indent is weakest in Standard ML and Haskell: before `in`, `end` or `else`, for
  example, `Backspace` is often needed.
- In C++ and the languages converted from TextMate grammars, lines of more than 10,000
  characters stay without colors.
- Blocks without brackets are not highlighted at the caret, as brackets are.
- No drag-a-tab-to-reorder.
- The reference pane does not show the matches of the find bar.
- Markdown is colored line by line: the text above `===` or `---` does not look like a
  heading, bold text that goes on in the next line is a guess, and indented code is
  recognized only after an empty line and outside of lists.
- The preview shows no video, no sound and no other pages inside a page; Markdown has no
  formulas, diagrams or `:emoji:` names. Print prints the text, not the preview.
- Bracket highlighting is invisible in Plain Text mode (the highlight layer
  is off there); the matching and Ctrl+Shift+] still work.
- In files above 1 MB with word wrap on, the find bar counts and selects
  matches but cannot mark them, neither in the text nor beside the scroll bar.
- `<script src="webui.js">` 404s harmlessly when running in a plain browser.

## License

BSD 3-Clause — see [LICENSE](LICENSE). The grammars converted from TextMate grammars
have licenses of their own, see [grammars/LICENSES.md](grammars/LICENSES.md), and so has markdown-it,
see [vendor/markdown-it/LICENSE](vendor/markdown-it/LICENSE).
