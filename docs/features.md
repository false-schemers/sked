# Editor features: done and planned

Ordered by how much work they take, easiest first. `[x]` = done.

## Done before this list

- [x] Find and replace bar: whole word, match case, regular expressions, all matches marked
- [x] Clickable status bar: indentation, encoding, line endings, language, font, theme
- [x] Welcome screen instead of an empty document
- [x] Unsaved work comes back after closing or a crash, also from several windows at once

## 1. Small

- [x] Tooltip on tabs with the full path
- [x] Copy Full Path, Copy File Name (right-click a tab)
- [x] Save All (File menu)
- [x] Reopen closed tab (Ctrl+Shift+T, or right-click `+`); files only, not unsaved documents
- [ ] Open all dropped files (now only the first one)
- [ ] Auto-indent: Enter keeps the indentation of the line above

## 2. Moderate

- [ ] Right-click menu on tabs
  - [x] Close, Close Others
  - [ ] Close to the Right, Show in Explorer
- [x] Move Tab to Separate Window, with unsaved text and undo history (right-click a tab)
  - [ ] The same by dragging the tab out of the window (goes with reordering tabs)
- [x] Right-click menu in the text, from the Edit and Selection menus: what applies to the
  selection, or to the bracket or string at the caret
- [ ] Line commands: move up/down, duplicate, delete, join
- [ ] Toggle comment (Ctrl+/)
- [ ] Auto-close brackets and quotes, optional
- [ ] Reorder tabs by dragging
- [ ] Show whitespace
- [ ] Current line highlight, column ruler

## 3. Larger

- [ ] Files changed on disk by other programs
  - [x] When the window is activated, ask what to do with each changed or deleted file,
    or with all of them
  - [ ] Check again when saving (the file may change while Sked's window stays active)
- [ ] Reopen the files of the last session
- [ ] Reopen with another encoding
- [ ] Scheme-aware indentation, with rules in the grammar file
- [ ] More languages: C, JavaScript, JSON, Markdown

## 4. Hard

- [ ] Split view with two different documents
- [ ] Split view of the same document
- Not planned: code folding and multiple cursors. The browser's text field
  supports neither, so they would need a new editing core.

## Suggested order

1. The rest of the tab features
2. Files changed on disk
3. Text: right-click menu, auto-indent, line commands, toggle comment
4. Display: whitespace, current line, ruler
5. Split view
