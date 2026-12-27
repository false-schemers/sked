# Editor features: done and planned

Ordered by how much work they take, easiest first. `[x]` = done.

## Done before this list

- [x] Find and replace bar: whole word, match case, regular expressions, all matches marked
- [x] Clickable status bar: indentation, encoding, line endings, language, font, theme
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
- [x] Go menu: Go to Line, Matching Bracket and Matching Quote moved there from Edit
- [ ] Open all dropped files (now only the first one)
- [x] File > Print (Ctrl+P), Print Selection (Ctrl+Shift+P), with the browser's print dialog
- [x] File > Revert Tab to Saved: back to the text in the file, after asking; clears Undo, and
  keeps Redo if that text is among the undo steps
- [x] Copy Indented (Ctrl+Shift+C): takes the column of the selection off the lines after the
  first, for Paste and Indent
- [x] Paste and Indent (Ctrl+Shift+V): the pasted block keeps its shape, starting at the caret
  (instead of auto-indent)
- [ ] Right-click a tab: Close to the Right, Show in Explorer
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
  on a marker, Ctrl+Shift+[, Ctrl+[
- [x] Expression comments (#;) are selected and jumped over as a whole: double-click on #; or
  the closing bracket, Ctrl+Shift+], Ctrl+]
- [x] Insert Block Comment (Ctrl+Alt+;), Remove Block Comment (Ctrl+Shift+Alt+;): markers and
  nesting from the grammar
- [ ] Line commands: move up/down, duplicate, delete, join
- [ ] Current line highlight
- [x] Right margin: a dotted line at a chosen column, or hidden; column and visibility can be
  set from the status bar, too; external commands get the column as `${MARGIN}`
- [x] Clicking or dragging over the line numbers selects whole lines, Shift+click extends
- [x] View > White Space (Ctrl+Alt+T): dots and arrows, also from the status bar
- [x] View > Non-ASCII Characters (Ctrl+Alt+A): a grey rectangle around them, only on the
  screen; also from the status bar
- [x] Go > Go to Definition (Ctrl+.): the nearest definition shown in bold, up from the caret,
  then the others, then back to the start
- [x] Messages about what could not be done pop up for a moment
- [ ] Reorder tabs by dragging
- [ ] Auto-close brackets and quotes, optional

## 3. Larger

- [x] Files changed on disk by other programs: when the window is activated, ask what to do
  with each changed or deleted file, or with all of them
- [ ] Check for such changes again when saving (the file may change while Sked's window stays
  active)
- [ ] Reopen with another encoding
- [ ] Reopen the files of the last session
- [ ] Split the current document horizontally, the upper part for reading only: scroll, select,
  copy
- [ ] More languages: C, JavaScript, JSON, Markdown
- [ ] Scheme-aware indentation, with rules in the grammar file

## 4. Hard

- [ ] Move a tab to a separate window by dragging it out (after reordering tabs)
- [ ] Split view of the same document with editing in both parts
- [ ] Split view with two different documents
- Not planned: code folding and multiple cursors. The browser's text field
  supports neither, so they would need a new editing core.

## Suggested order

1. Line commands
2. Split with a read-only upper part
