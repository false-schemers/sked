# Editor features: done and planned

Ordered by how much work they take, easiest first. `[x]` = done.

## Done before this list

- [x] Find and replace bar: whole word, match case, regular expressions, all matches marked
- [x] Clickable status bar: size, position, indentation, tab stops, encoding, line endings,
  language, font, theme, view
- [x] Welcome screen instead of an empty document
- [x] Unsaved work comes back after closing or a crash, also from several windows at once
  and with its undo history

## 1. Small

- [x] Tooltip on tabs with the full path
- [x] Copy Full Path, Copy File Name (right-click a tab)
- [x] Save All (File menu)
- [x] Reopen closed tab (Ctrl+Shift+T, or right-click `+`); files only, not unsaved documents
- [x] Go to Line also accepts `123:45` (line:column)
- [x] Dialog buttons that say what they do: Save / Discard / Cancel instead of OK / Cancel
- [x] Go menu: Go to Line and Go to Matching Delimiter moved there from Edit
- [x] Open all dropped files
- [x] File > Print (Ctrl+P), Print Selection (Ctrl+Shift+P), with the browser's print dialog
- [x] File > Revert Tab to Saved: back to the text in the file, after asking; clears Undo, and
  keeps Redo if that text is among the undo steps
- [x] Copy Indented (Ctrl+Shift+C): takes the column of the selection off the lines after the
  first, for Paste and Indent
- [x] Paste and Indent (Ctrl+Shift+V): the pasted block keeps its shape, starting at the caret
  (instead of auto-indent, which came later)
- [x] Right-click a tab: Show in Folder
- [x] Tab stops for tabs in the text (`Tabs` in the status bar), separate from indentation
- [x] Ctrl+Left, Ctrl+Right, Ctrl+Backspace, Ctrl+Delete use the words of the language, as the
  search does
- [x] Selection > Convert Spaces to Tabs, Convert Tabs to Spaces

## 2. Moderate

- [x] Right-click menu on tabs: Close, Close Others
- [x] Move Tab to Separate Window, with unsaved text and undo history (right-click a tab)
- [x] Right-click menu in the text, from the Edit and Selection menus: what applies to the
  selection, or to the bracket or string at the caret
- [x] Insert Line Comment (Ctrl+;), Remove Line Comment (Ctrl+Shift+;)
- [x] Block comments, nested ones too, are selected and jumped over like brackets: double-click
  on a marker, Ctrl+Shift+], Ctrl+]
- [x] Expression comments (#;) are selected and jumped over as a whole: double-click on #; or
  the closing bracket, Ctrl+Shift+], Ctrl+]
- [x] Insert Block Comment (Ctrl+Alt+;), Remove Block Comment (Ctrl+Shift+Alt+;): markers and
  nesting from the grammar
- [x] Right margin: a dotted line at a chosen column, or hidden; column and visibility can be
  set from the status bar, too; external commands get the column as `${MARGIN}`
- [x] Clicking or dragging over the line numbers selects whole lines, Shift+click extends
- [x] View > White Space (Ctrl+Alt+T): dots and arrows, also from the status bar
- [x] View > Non-ASCII Characters (Ctrl+Alt+A): a grey rectangle around them, only on the
  screen; also from the status bar
- [x] Go > Go to Definition (Ctrl+.): the nearest definition shown in bold, up from the caret,
  then the others, then back to the start
- [x] Messages about what could not be done pop up for a moment
- [x] Find: a strip beside the scroll bar shows where in the text the matches are and which
  part is in view (instead of a minimap)

## 3. Larger

- [x] Files changed on disk by other programs: when the window is activated, ask what to do
  with each changed or deleted file, or with all of them
- [x] Check for such changes again when saving (the file may change while Sked's window stays
  active)
- [x] Reopen with Encoding (File menu, status bar), with a preview; saving keeps the encoding
- [x] Reopen the files of the last session if it ended suddenly: by the close button of the
  window or a reboot, not by File > Exit
- [x] C99 grammar for .c and .h, with the easy parts of C11, C17 and C23
- [x] View > Reference Pane (Ctrl+\): a read-only view of the same text above the editor, with its
  own scrolling (instead of a split view with editing in both parts)
- [x] Auto Indent, first for Scheme and C: the least indentation that makes sense, and easy to switch
  off (`Spaces` in the status bar); which rules a language follows is in its grammar file
- [x] Python and Scan-11: coloring, definitions, comments, brackets, Auto Indent
- [x] Select blocks without brackets in Python and Scan-11, or go to their other end, with the
  commands for matching delimiters
- [x] C++, Common Lisp, Go, Haskell, Java, JavaScript, Rust and Standard ML, and a converter
  that makes grammar files out of TextMate grammars
- [x] HTML, CSS and Markdown (as on GitHub), with the scripts, styles and code blocks in them
  in the colors of their languages
- [x] View > Preview Pane (Ctrl+Shift+\): what a Markdown or HTML text looks like, in the
  place of the reference pane; without scripts, and with images from the internet only on
  request; a double-click goes to that line of the text
- [x] The preview follows the edits by itself, with a Reload button for changed images and styles
- [x] The text and the preview scroll together (a button in the pane, on at first)
- [x] View > Auto Preview: open the preview pane with each Markdown or HTML document (off at first)
- [x] View > Open in Browser: the saved HTML file as it really is
- [x] Edit > Insert Character (Alt+V): dashes, quotes, math signs and others, by key or mouse;
  characters, pairs and their keys are set in the config file
- [x] More themes: Nord (dark) and Light 2026 of VS Code; a theme can color the whole window,
  and dark themes have dark scroll bars
- [x] The editor font can be set in the config file (`editorFont`)
- [x] Config files of older versions get the sections they do not have yet, with the default lines
- [x] Undo and redo put the caret where the change was and bring it into view

- [x] Arrows instead of a scroll bar when the tabs do not all fit; the active tab is in view after
  a restart
- [x] One command for brackets, strings, symbols, comments and blocks: Select to Matching Delimiter
  (Ctrl+Shift+]), Go to Matching Delimiter (Ctrl+])
- [x] New file in the language chosen last (Ctrl+Shift+N, Shift+click on `+`); right-click `+` for
  all languages; Reopen Closed Tab also under Open Recent
- [x] Lines, characters or bytes in the status bar
- [x] Languages of file extensions can be changed in the config file (`[extensions]`)
- [x] Grammars and themes are found by looking into their folders, without lists to keep up to date
- [x] Six more themes: Dracula, Monokai, One Dark, Solarized (dark and light), Gruvbox (light)
- [x] Dropped files are saved to their place: Windows tells Sked their paths, and elsewhere browsers
  based on Chromium let it write to them
- [x] Paste in the menus: the browser does not ask for permission any more
- [x] While a menu of the menu bar is open, moving the mouse along the bar opens the others
- [x] Edge's offer to write the text, at the caret, is off along with its popups on selections
- [x] `sked --pick-engine`: choose the browser that shows Sked, on a Mac also Safari; the About box shows which one it is
- [x] Typed text shows at once, also in long files: only the lines around it are drawn again

## Set aside

- Current line highlight
- Reorder tabs by dragging; move a tab to a separate window by dragging it out
- Auto-close brackets and quotes
- Right-click a tab: Close to the Right
- More languages, converted from TextMate grammars (`tools/textmate.js`)
- Code folding and multiple cursors: the browser's text field supports neither, so they
  would need a new editing core

