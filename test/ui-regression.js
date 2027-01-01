/* ui-regression.js — UI checks for bugs that once existed. They only need a
 * window running the editor against the dev server, so the same code runs
 * under jsdom (test/dom-smoke.js) and in a real browser
 * (test/ui-regression.html), where layout and scrolling are checked too.
 *
 * env: { ok(cond, description), launch(query) -> Promise<window of a new editor>;
 *        query: '' or what follows index.html in its address } */
(function (global) {
  'use strict';
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  async function uiRegression(env) {
    const ok = env.ok;
    let w, d;
    const q = s => d.querySelector(s);
    const qa = s => Array.from(d.querySelectorAll(s));
    const ta = () => q('.editor-surface.active textarea');
    const key = (el, k, o) => {
      const e = new w.KeyboardEvent('keydown', Object.assign({ key: k, bubbles: true, cancelable: true }, o));
      el.dispatchEvent(e);
      return e;
    };
    const ctrl = k => key(w, k, { ctrlKey: true });
    const type = v => { ta().value = v; ta().dispatchEvent(new w.Event('input', { bubbles: true })); };
    const newTab = v => { ctrl('n'); type(v); };
    const titles = () => qa('.tab .title').map(e => e.textContent);
    const texts = () => qa('.editor-surface textarea').map(t => t.value);
    const dirty = () => !!q('.tab.active .dirty');
    const dialogs = () => qa('.sked-dialog').length;
    const button = label => qa('.sked-dialog-buttons button').find(b => b.textContent === label);
    const menu = async (name, cmd) => {
      q('.menu[data-menu=' + name + '] > button').click();
      await sleep(150);
      q('.menu[data-menu=' + name + '] button[data-cmd="' + cmd + '"]').click();
      await sleep(30);
    };
    const api = async (p, body) => (await w.fetch('/api/' + p,
      body === undefined ? undefined : { method: 'POST', body: body })).json();
    const start = async recovery => {
      w = await env.launch();
      await api('config/reset');
      w.localStorage.removeItem('sked.settings');
      if (recovery) await api('recovery', JSON.stringify(recovery));
      w = await env.launch();
      d = w.document;
      if (!recovery) ctrl('n');
    };

    // --- a recovered buffer stays unsaved until it is saved ---
    await start([{ title: 'rec.txt', path: null, text: 'recovered', encoding: 'UTF-8', eol: 'LF' }]);
    type('recoveredx');
    type('recovered');
    ok(dirty(), 'recovered buffer stays unsaved after typing and deleting a character');
    await sleep(900);
    let rec = (await api('recovery')).data;
    ok(rec && rec.length === 1 && rec[0].text === 'recovered', 'recovered buffer stays in the recovery store');

    ok(!q('#recoverybar').hidden && /^Recovered 1 unsaved document from the last session\.$/.test(q('#recoverybar span').textContent),
       'a bar tells about it');
    ok(rec[0].window && rec[0].changed > Date.now() - 60000, 'with its window and the time of the last change');

    // --- undo reaches the recovery store ---
    type('one');
    await sleep(700); // quick edits would become one undo step
    type('two');
    await sleep(900);
    ctrl('z');
    await sleep(900);
    rec = (await api('recovery')).data;
    ok(rec && rec[0].text === 'one', 'undo is mirrored to the recovery store');

    // --- the welcome screen ---
    await api('recovery', '');
    w = await env.launch();
    d = w.document;
    const welcome = () => !q('#welcome').hidden;
    ok(!q('.tab') && welcome() && d.title === 'Sked', 'without files Sked starts bare, on the welcome screen');
    ctrl('f');
    ok(!q('#findbar').classList.contains('visible'), 'there is nothing to search there');
    q('#welcome [data-cmd=new]').click();
    ok(titles().join() === 'untitled-1' && !welcome() && d.activeElement === ta(), 'New File there starts a document');
    ctrl('w');
    ok(!q('.tab') && welcome(), 'closing the last tab returns to it');
    let picked = 0;
    w.showOpenFilePicker = async () => { picked++; return [{ name: 'p.txt', getFile: async () => ({ name: 'p.txt',
      arrayBuffer: async () => new Uint8Array([104, 105]).buffer }) }]; };
    q('#welcome [data-cmd=open]').click();
    await sleep(200);
    ok(picked === 1 && titles().join() === 'p.txt' && texts()[0] === 'hi' && !welcome(), 'Open File there opens one');

    // --- closing tabs ---
    await start();
    newTab('A'); newTab('B'); newTab('C');
    qa('.tab')[2].click();
    ctrl('w');
    await sleep(20);
    ok(qa('.sked-dialog-buttons button').map(b => b.textContent).join() === 'Cancel,Discard,Save' && d.activeElement === button('Save'),
       'closing an unsaved document offers Cancel, Discard and Save');
    key(button('Save'), 'w', { ctrlKey: true });
    ctrl('q'); ctrl('n');
    await sleep(20);
    ok(dialogs() === 1 && qa('.tab').length === 4, 'shortcuts do nothing while a dialog is open');
    button('Discard').click();
    await sleep(20);
    ok(texts().indexOf('B') === -1 && texts().indexOf('A') !== -1 && texts().indexOf('C') !== -1,
       'closing a tab removes that tab only');
    ctrl('w');
    await sleep(20);
    let n = qa('.tab').length;
    button('Cancel').focus();
    key(button('Cancel'), 'Enter');
    await sleep(20);
    ok(!dialogs() && qa('.tab').length === n, 'Enter on the focused Cancel button cancels');
    ctrl('w');
    await sleep(20);
    key(button('Discard'), 'Enter');
    await sleep(20);
    ok(qa('.tab').length === n - 1, 'Enter on the Discard button discards');

    // --- Save while closing ---
    await start();
    const written = [];
    let result = null;
    w.Bridge.saveFile = async (name, b) => { written.push(new w.TextDecoder().decode(b)); return result; };
    newTab('keep'); newTab('behind'); newTab('front');
    const closeBehind = async label => {
      const t = qa('.tab').find((t, i) => qa('.editor-surface textarea')[i].value === 'behind');
      t.querySelector('.close').click();
      await sleep(20);
      button(label).click();
      await sleep(50);
    };
    await closeBehind('Save');
    ok(written.join() === 'behind' && ta().value === 'behind' && !dialogs(), 'no file name chosen: the tab stays open and is shown');
    qa('.tab')[3].click();
    result = { path: '/x/new.txt', name: 'new.txt', stamp: 's' };
    await closeBehind('Save');
    ok(written.length === 2 && texts().join() === ',keep,front' && ta().value === 'front', 'saved: it is closed, and the front tab stays in front: ' + texts().join());
    ok(!titles().some(t => t === 'new.txt'), 'the right one is gone');

    // --- Go to Line ---
    const goTo = async v => {
      ctrl('g');
      await sleep(20);
      const shown = q('.sked-dialog-input').value;
      q('.sked-dialog-input').value = v;
      button('Go').click();
      await sleep(30);
      return shown;
    };
    const where = () => q('#st-pos').textContent;
    newTab('one\ntwo three\n\u{1F600}x\nlast');
    await goTo('2');
    ok(where() === 'Ln 2, Col 1', 'Go to Line');
    await goTo('2:5');
    ok(where() === 'Ln 2, Col 5' && ta().selectionStart === 8, 'with a column');
    ok(await goTo(' 4 : 3 ') === '2:5' && where() === 'Ln 4, Col 3', 'it starts with the current position; spaces do not matter');
    await goTo('2:99');
    ok(where() === 'Ln 2, Col 10', 'beyond the end of the line: its end');
    await goTo('99:1');
    ok(where() === 'Ln 4, Col 5', 'beyond the last line: the end of the text');
    await goTo('3:2');
    ok(where() === 'Ln 3, Col 1', 'never into the middle of a character');
    await goTo('1:');
    ok(where() === 'Ln 1, Col 1', 'a colon without a column');
    await goTo('abc');
    ok(where() === 'Ln 1, Col 1' && /Not a line number: abc/.test(q('#st-msg').textContent), 'anything else is refused with a message');
    ok(qa('#menubar .menu > button').map(b => b.textContent).join() === 'File,Edit,Selection,Go,View,Help' &&
       qa('.menu[data-menu=go] [data-cmd]').map(b => b.dataset.cmd).join() === 'goto,definition,jumpmatch' &&
       !q('.menu[data-menu=edit] [data-cmd=goto]'), 'the Go menu has all of them');

    // --- encodings and line endings survive open + save ---
    await start();
    let saved = null;
    w.showSaveFilePicker = async () => ({ name: 'out.txt', createWritable: async () => ({
      write: async b => { saved = Array.from(b); }, close: async () => {} }) });
    const openRecent = async p => {
      await api('recent/touch?path=' + encodeURIComponent(p));
      q('.menu[data-menu=file] > button').click();
      await sleep(200);
      qa('#recent-list button').find(b => b.textContent === p).click();
      await sleep(300);
    };
    const save = async () => { saved = null; ctrl('s'); await sleep(100); };
    const latin1 = [0x63, 0x61, 0x66, 0xE9, 0x20, 0x6E, 0x61, 0xEF, 0x76, 0x65, 0x20, 0x80];
    await openRecent('test/latin1.txt');
    ok(ta().value === 'caf\u00E9 na\u00EFve \u20AC' && /Windows-1252/.test(q('#st-enc').textContent),
       'a file that is not UTF-8 opens as Windows-1252');
    ok(/not UTF-8/.test(q('#st-msg').textContent), 'the status bar says so');

    // --- tab menus ---
    const context = el => el.dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 }));
    const items = () => qa('#context-menu button').map(b => b.textContent + (b.disabled ? '-' : ''));
    const choose = async s => { qa('#context-menu button').find(b => b.textContent.indexOf(s) === 0).click(); await sleep(50); };
    let copied = '';
    Object.defineProperty(w.navigator, 'clipboard', { configurable: true, value: { writeText: async s => { copied = s; } } });
    ok(q('.tab.active').title === 'test/latin1.txt', 'the tooltip of a tab shows the full path');
    ok(!context(q('.tab.active')) && items().join() === 'CloseCtrl+W,Close Others-,Move Tab to Separate Window-,Copy Full Path,Copy File Name,Show in Folder-',
       'a tab has its own right-click menu');
    await choose('Copy Full Path');
    const full = copied;
    ok(!q('#context-menu') && full === 'test/latin1.txt', 'Copy Full Path');
    context(q('.tab.active'));
    await choose('Copy File Name');
    ok(copied === 'latin1.txt', 'Copy File Name');
    context(q('.tab.active'));
    key(q('#context-menu'), 'ArrowDown');
    key(ta(), 'x');
    ok(q('#context-menu button').className === 'current', 'arrow keys work in the menu');
    key(q('#context-menu'), 'Escape');
    ok(!q('#context-menu') && d.activeElement === ta(), 'Escape closes it');
    newTab('unsaved');
    ok(/not saved/.test(q('.tab.active').title), 'an unsaved document says so in its tooltip');
    ctrl('n');
    const first = () => qa('.tab')[0];
    context(first());
    await choose('Close Others');
    ok(dialogs() === 1 && ta().value === 'unsaved', 'Close Others asks about unsaved changes, showing the document');
    button('Cancel').click();
    await sleep(50);
    ok(qa('.tab').length === 3 && ta().value === 'unsaved', 'Cancel stops it');
    context(first());
    await choose('Close Others');
    button('Discard').click();
    await sleep(50);
    ok(titles().join() === 'latin1.txt' && q('.tab.active'), 'otherwise only the chosen tab remains');
    context(q('#newtab'));
    ok(items()[0] === 'Reopen Closed TabCtrl+Shift+T-' && items()[1] === 'TextCtrl+N' && items().indexOf('Python') > 1 && q('#context-menu').children[1].className === 'sep',
       'the + button has a menu too, with nothing to reopen yet, and with the languages');
    key(q('#context-menu'), 'Escape');
    ta().setSelectionRange(3, 5);
    ctrl('w');
    ok(!q('.tab'), 'the file is closed');
    key(w, 'T', { ctrlKey: true, shiftKey: true });
    await sleep(300);
    ok(titles().join() === 'latin1.txt' && ta().selectionStart === 3 && ta().selectionEnd === 5,
       'Ctrl+Shift+T reopens it with the selection it had');
    ctrl('w');
    context(q('#newtab'));
    await choose('Reopen');
    await sleep(300);
    ok(titles().join() === 'latin1.txt', 'so does the menu');
    key(w, 'T', { ctrlKey: true, shiftKey: true });
    ok(/No closed file/.test(q('#st-msg').textContent), 'then there is nothing left to reopen');

    n = qa('.tab').length;
    await openRecent('test/latin1.txt');
    ok(qa('.tab').length === n, 'opening the same file again switches to its tab');
    await save();
    ok(String(saved) === String(latin1), 'saving it writes the original bytes');
    type('\u03BB');
    await save();
    ok(!saved && dialogs() === 1, 'a character it cannot store asks before converting');
    button('Cancel').click();
    await sleep(50);
    ok(!saved && dirty(), 'Cancel does not save');
    await save();
    button('Save as UTF-8').click();
    await sleep(100);
    ok(String(saved) === '206,187' && !dirty(), 'Save as UTF-8 does');
    const drop = async bytes => {
      const e = new w.Event('drop', { bubbles: true, cancelable: true });
      e.dataTransfer = { files: [{ name: 'd.txt', arrayBuffer: async () => new Uint8Array(bytes).buffer }] };
      w.dispatchEvent(e);
      await sleep(50);
    };
    const codes = s => Array.from(s).map(c => c.charCodeAt(0));
    await drop(codes('a\nb\r\nc\nd'));
    ok(/LF.*mixed/.test(q('#st-eol').textContent) && /mixed line endings/.test(q('#st-msg').textContent),
       'mixed line endings are announced');
    await save();
    ok(String(saved) === String(codes('a\nb\nc\nd')), 'they become the most frequent one');
    await drop(codes('a\rb\r'));
    await save();
    ok(String(saved) === String(codes('a\rb\r')), 'CR line endings are preserved');
    const all = [];
    for (let i = 0; i < 256; i++) if (i !== 13) all.push(i);
    await drop(all);
    button('Open Anyway').click(); // it has a zero byte
    await sleep(50);
    await save();
    ok(String(saved) === String(all), 'every byte value round-trips');

    // --- clickable status bar ---
    const bar = name => q('#statusbar .menu[data-menu=' + name + ']');
    const labels = m => Array.from(m.querySelectorAll('.menu-dropdown button')).map(b => b.className + ':' + b.textContent);
    const pick = async (name, cmd) => {
      bar(name).querySelector('button').click();
      await sleep(100);
      bar(name).querySelector('button[data-cmd="' + cmd + '"]').click();
      await sleep(30);
    };
    await drop(codes('a\r\nb'));
    await save();
    ok(!dirty(), 'a saved file is clean');
    await pick('eol', 'eol:LF');
    ok(dirty() && /LF/.test(q('#st-eol').textContent), 'choosing other line endings makes the file unsaved');
    await pick('eol', 'eol:CRLF');
    ok(!dirty(), 'choosing the old ones again makes it clean');
    await pick('eol', 'eol:LF');
    await save();
    ok(String(saved) === String(codes('a\nb')) && !dirty(), 'the chosen line endings are saved');
    for (const [name, bytes] of [['UTF-8 BOM', [0xEF, 0xBB, 0xBF, 0xC3, 0xA9]], ['UTF-16 LE BOM', [0xFF, 0xFE, 0xE9, 0]],
                                 ['UTF-16 BE BOM', [0xFE, 0xFF, 0, 0xE9]], ['Windows-1252', [0xE9]], ['UTF-8', [0xC3, 0xA9]]]) {
      type('\u00E9');
      await pick('encoding', 'enc:' + name);
      await save();
      ok(String(saved) === String(bytes) && q('#st-enc').textContent === name && !dirty(), 'saves as ' + name);
    }
    type('\u03BB');
    await pick('encoding', 'enc:Windows-1252');
    ok(/cannot store/.test(q('#st-msg').textContent), 'an encoding that cannot store the text is announced');
    await pick('encoding', 'enc:UTF-8');
    await drop(codes('a\nb\r\nc\nd'));
    await pick('eol', 'eol:LF');
    ok(dirty() && !/mixed/.test(q('#st-eol').textContent), 'mixed line endings can be made uniform');
    ctrl('n');
    await pick('eol', 'eol:CR');
    ok(!dirty(), 'an empty new buffer does not become unsaved');
    type('x');
    {
      const name = 'view';
      const top = q('#menubar .menu[data-menu=' + name + ']');
      top.querySelector('button').click();
      await sleep(100);
      const a = labels(top).join('|');
      bar(name).querySelector('button').click();
      await sleep(100);
      ok(a && a === labels(bar(name)).join('|') && qa('.menu.open').length === 1, 'the status bar has the ' + name + ' menu');
    }
    ok(['count', 'format', 'language', 'theme'].every(n => bar(n) && !q('#menubar [data-menu=' + n + ']')),
       'the Size, Format, Language and Theme menus are in the status bar only');
    bar('format').querySelector('button').click();
    ok(!/Indent|Tab Stops/.test(labels(bar('format')).join()) && !/Theme|Encoding/.test(labels(bar('format')).join()), 'none repeats what another one has');
    key(ta(), 'Escape');
    ok(!q('.menu.open'), 'Escape closes a menu');
    const themesSeen = [], themeBefore = q('#theme-link').href.replace(/.*\//, '');
    for (const name of ['dracula-dark', 'monokai-dark', 'nord-dark', 'one-dark', 'sked-dark', 'solarized-dark',
                        'gruvbox-light', 'solarized-light', 'vscode-light', 'sked-light']) {
      const loaded = new Promise(r => q('#theme-link').addEventListener('load', r, { once: true }));
      await pick('theme', 'theme:' + name + '.css');
      await Promise.race([loaded, sleep(3000)]);
      const paper = w.getComputedStyle(q('.editor-surface.active')).backgroundColor, light = paper.match(/\d+/g).every(x => x > 180);
      const printed = q('#print-theme-link').href.replace(/.*\//, '');
      ok(light === /light/.test(name) && d.body.classList.contains('dark') === !light && /light/.test(printed),
         'the theme ' + name + ' colors the text, and is printed in light colors');
      ok(/dark/.test(w.getComputedStyle(ta()).colorScheme) === !light || !d.body.offsetWidth, 'so are its scroll bars (' + name + ')');
      themesSeen.push(paper + w.getComputedStyle(q('#menubar')).backgroundColor);
    }
    ok(new Set(themesSeen).size === 10 && labels(bar('theme')).length === 10, 'each theme has a window of its own');
    await pick('theme', 'theme:' + themeBefore);
    await pick('indent', 'indent:1');
    type('a\nb');
    ta().setSelectionRange(0, 3);
    key(ta(), 'Tab');
    const indented = ta().value;
    key(ta(), 'Tab', { shiftKey: true });
    ok(indented === ' a\n b' && ta().value === 'a\nb', 'Tab and Shift+Tab can use a single space');
    await sleep(100);
    const cfgIndent = (await api('config')).settings.indentSize;
    const restarted = await env.launch();
    ok(cfgIndent === '1' && restarted.document.getElementById('st-indent').textContent === 'Spaces: 1',
       'and it is remembered after a restart');
    w = restarted;
    d = w.document;
    newTab('x');
    await pick('indent', 'indent:8');
    ok(q('#st-indent').textContent === 'Spaces: 8', 'the indentation indicator sets it');
    const line = () => w.getComputedStyle(q('.editor-surface.active .margin-layer')).display !== 'none';
    const setMargin = async (where, value) => {
      await pick(where, 'margincolumn');
      const was = q('.sked-dialog-input').value;
      q('.sked-dialog-input').value = value;
      button('Set').click();
      await sleep(30);
      return was;
    };
    ok(!line(), 'the right margin is hidden at first');
    await pick('view', 'margin');
    ok(line(), 'the status bar shows it');
    ok(await setMargin('view', '72') === '80', 'its column is 80 at first');
    ok(await setMargin('view', '0') === '72' && /Not a column/.test(q('#st-msg').textContent), 'column 0 is refused');
    ok(await setMargin('view', '7x') === '72' && await setMargin('view', '1001') === '72' &&
       await setMargin('view', '') === '72', 'so are other wrong columns');
    await sleep(100);
    const cfgMargin = (await api('config')).settings;
    ok(cfgMargin.rightMargin === '72' && cfgMargin.showRightMargin === 'true', 'the margin is saved');
    w = await env.launch();
    d = w.document;
    newTab('x');
    ok(line() && w.getComputedStyle(d.documentElement).getPropertyValue('--right-margin').trim() === '72',
       'and is there again after a restart');
    await menu('view', 'margin');
    ok(!line(), 'the View menu hides it');
    const tabStops = () => ['textarea', 'pre', '.marks', '.signs'].map(s => w.getComputedStyle(q('.editor-surface.active ' + s)).tabSize).join();
    ok(q('#st-tabs').textContent === 'Tabs: 8' && (/^8,8,8,8$/.test(tabStops()) || !w.document.body.offsetWidth), 'tab stops are every 8 columns at first (' + tabStops() + ')');
    type('\tx');
    await pick('tabs', 'tabsize:4');
    ok(q('#st-tabs').textContent === 'Tabs: 4' && q('#st-indent').textContent === 'Spaces: 8', 'they are set apart from the indentation');
    ok(ta().value === '\tx', 'and leave the text alone');
    await pick('indent', 'indent:2');
    await sleep(100);
    const cfgTabs = (await api('config')).settings;
    ok(cfgTabs.tabSize === '4' && cfgTabs.indentSize === '2', 'both are saved');
    w = await env.launch();
    d = w.document;
    newTab('x');
    ok(q('#st-tabs').textContent === 'Tabs: 4' && (/^4,4,4,4$/.test(tabStops()) || !w.document.body.offsetWidth), 'and are there again after a restart');
    // --- editorFont in the config file ---
    const withFont = async name => {
      await w.Bridge.setSetting('editorFont', name);
      await sleep(100);
      w = await env.launch();
      d = w.document;
      const note = q('#popup').hidden ? '' : q('#popup').textContent; // a key press closes it
      newTab('x');
      return { family: w.getComputedStyle(ta()).fontFamily, note: note };
    };
    const autoFont = w.getComputedStyle(ta()).fontFamily;
    const courier = await withFont('Courier New');
    ok(/^"?Courier New"?, Consolas/.test(courier.family) && !courier.note || /not available/.test(courier.note) || !d.body.offsetWidth,
       'editorFont sets the font of the text (' + courier.family + ')');
    const noFont = await withFont('No Such Font');
    ok(noFont.family === autoFont && /No Such Font is not available/.test(noFont.note) || !d.body.offsetWidth, 'a missing font: the usual one, and a message');
    const wideFont = await withFont('Arial');
    ok(wideFont.family === autoFont && /Arial (has|is not)/.test(wideFont.note) || !d.body.offsetWidth, 'so with a font whose characters have different widths');
    ok((await api('config')).settings.editorFont === 'Arial', 'the setting itself stays as written');
    const usualFont = await withFont('auto');
    ok(usualFont.family === autoFont && !usualFont.note, 'auto is the usual font');
    // converting between spaces and tabs: tab stops are every 4 columns here
    const convert = async (text, a, b, cmd) => {
      type(text);
      ta().setSelectionRange(a, b === undefined ? text.length : b);
      await menu('selection', cmd);
      return ta().value;
    };
    const conversions = [
      ['tabify', '        x', '\t\tx'], ['tabify', '      x', '\t  x'], ['tabify', '   x', '   x'],
      ['tabify', 'ab  cd  e', 'ab\tcd\te'], ['tabify', 'abc d', 'abc d'], ['tabify', 'abc  d', 'abc\t d'],
      ['tabify', '  \tx \ty', '\tx\ty'], ['tabify', 'a\n    b\n\n    ', 'a\n\tb\n\n\t'],
      ['untabify', '\tx\ty', '    x   y'], ['untabify', 'abc\td', 'abc d'], ['untabify', 'a  b', 'a  b'],
      ['untabify', ' \t\tx\n\ty', '        x\n    y'], ['untabify', '\u00E9\u03BB\tx', '\u00E9\u03BB  x'],
      // only the selection changes, but what is before it counts
      ['tabify', '    ab  c   d', '    ab\tc   d', 4, 9], ['untabify', '\tab\tc\td', '\tab  c\td', 1, 5],
      ['tabify', 'x\nabc     d', 'x\nabc \td', 6, 10], ['untabify', '\n\tx', '\n    x', 0]
    ];
    const wrong = [];
    for (const [cmd, text, want, a, b] of conversions) {
      const got = await convert(text, a || 0, b, cmd);
      if (got !== want) wrong.push(JSON.stringify([cmd, text, got]));
    }
    ok(!wrong.length, 'spaces and tabs are converted at their columns ' + wrong.join(' '));
    await convert('x\ty\tz', 0, 3, 'untabify');
    ok(ta().value === 'x   y\tz' && ta().selectionStart === 0 && ta().selectionEnd === 5, 'the result stays selected');
    ctrl('z');
    ok(ta().value === 'x\ty\tz', 'one undo step brings the tabs back');
    await convert('plain', 0, 5, 'tabify');
    ok(/No spaces/.test(q('#st-msg').textContent), 'nothing to convert is reported');
    ta().setSelectionRange(0, 0);
    q('.menu[data-menu=selection] > button').click();
    await sleep(150);
    ok(['tabify', 'untabify'].every(c => q('#menubar [data-cmd=' + c + ']').disabled), 'without a selection both are disabled');
    key(ta(), 'Escape');
    type('\nabc');
    ta().setSelectionRange(0, 1);
    key(ta(), 'Tab');
    ok(ta().value === '  \nabc', 'Tab indents a selected empty first line');
    await pick('tabs', 'tabsize:8');
    ok(q('#st-tabs').textContent === 'Tabs: 8', 'and back to 8');
    await pick('language', 'lang:scheme');
    ok(/Scheme/.test(q('#st-lang').textContent), 'the language indicator sets the language');
    await pick('format', 'fontbigger');
    ok(q('#st-font').textContent === '15 px', 'the font size indicator follows');
    await pick('format', 'fontsmaller');
    q('#st-pos').click();
    ok(dialogs() === 1, 'Ln/Col opens Go to Line');
    button('Cancel').click();
    await sleep(30);
    if (q('#st-view').offsetWidth) { // with layout only
      for (const m of qa('#statusbar .menu')) {
        m.querySelector('button').click();
        await sleep(100);
        const r = m.querySelector('.menu-dropdown').getBoundingClientRect();
        ok(r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= w.innerWidth + 1 &&
           r.bottom <= m.getBoundingClientRect().top + 1, 'the ' + m.dataset.menu + ' menu opens upwards inside the window');
      }
      key(ta(), 'Escape');
    }

    // --- white space and non-ASCII characters ---
    const signs = c => qa('.editor-surface.active .signs span' + (c || ''));
    const ctrlAlt = (k, o) => key(w, k, Object.assign({ ctrlKey: true, altKey: true }, o));
    const odd = 'a  b\tc\u00E9\u03BB d\u00A0e\u200Bf <&>';
    newTab(odd);
    ok(!signs().length, 'no signs at first');
    ok(ctrlAlt('t').defaultPrevented && signs('.sp').length === 3 && signs('.ht').length === 1 && !signs('.na').length,
       'Ctrl+Alt+T shows spaces and tabs');
    ok(signs('.sp')[0].dataset.dots === '\u00B7\u00B7', 'one dot for each space');
    ctrlAlt('a');
    ok(signs('.na').map(e => e.textContent).join() === '\u00E9\u03BB,\u00A0,\u200B' && signs().length === 7,
       'Ctrl+Alt+A marks non-ASCII characters, invisible ones too');
    ctrlAlt('a', { repeat: true });
    ctrlAlt('\u0105'); // AltGr+A in Polish
    ok(signs('.na').length === 3, 'a held key or a letter typed with AltGr changes nothing');
    ok(ta().value === odd, 'the text stays as it was');
    const signLayer = w.getComputedStyle(q('.editor-surface.active .signs'));
    ok(Math.abs(signLayer.opacity - 1 / 3) < 0.001 && signLayer.color === w.getComputedStyle(q('.editor-surface.active')).color,
       'signs are drawn in (2 * background + text) / 3');
    await sleep(100);
    const cfgSigns = (await api('config')).settings;
    ok(cfgSigns.showWhiteSpace === 'true' && cfgSigns.showNonAscii === 'true', 'both settings are saved');
    w = await env.launch();
    d = w.document;
    newTab('x \u00E9');
    await sleep(60);
    ok(signs('.sp').length === 1 && signs('.na').length === 1, 'and are there again after a restart');
    type('x \u00E9 \u00E9');
    await sleep(60);
    ok(signs().length === 4, 'the signs follow typing');
    newTab('y');
    ok(!signs().length, 'each tab has its own');
    q('.tab.active').previousElementSibling.click();
    await sleep(30);
    ok(signs().length === 4, 'also after switching back');
    await pick('view', 'whitespace');
    ok(!signs('.sp').length && signs('.na').length === 2, 'the status bar switches white space off');
    await menu('view', 'nonascii');
    ok(!signs().length, 'the View menu the other one');
    await api('selection', JSON.stringify(['0: Up [Ctrl+Alt+T] = uppercase']));
    q('.menu[data-menu=selection] > button').click();
    await sleep(150);
    key(ta(), 'Escape');
    ta().setSelectionRange(0, 1);
    ctrlAlt('t');
    ok(ta().value.charAt(0) === 'X' && !signs().length, 'a configured command keeps its shortcut');

    // --- Ctrl+Left and Ctrl+Right ---
    ctrl('n');
    await pick('language', 'lang:scheme');
    const code1 = '(set-car! x->y  "a b")\n\n  list->string \u00E9t\u00E9 \uD83D\uDE00\uD83D\uDE00 end';
    type(code1);
    const walk = (k, from, o) => {
      ta().setSelectionRange(from, from);
      const at = [];
      for (let i = 0; i < 40; i++) {
        const was = ta().selectionStart + ',' + ta().selectionEnd;
        key(ta(), k, Object.assign({ ctrlKey: true }, o));
        if (was === ta().selectionStart + ',' + ta().selectionEnd) break;
        at.push(k === 'ArrowLeft' ? ta().selectionStart : ta().selectionEnd);
      }
      return at;
    };
    const stopsAt = ['set-car!', 'x->y', '"a', 'a b', 'b"', '")', '\n\n', '\n  list', 'list->', '\u00E9t', '\uD83D', 'end'].map(s => code1.indexOf(s));
    const goRight = walk('ArrowRight', 0), goLeft = walk('ArrowLeft', code1.length);
    ok(goRight.join() === stopsAt.concat(code1.length).join(), 'Ctrl+Right moves by Scheme symbols (' + goRight + ')');
    ok(goLeft.join() === [0].concat(stopsAt).reverse().join(), 'Ctrl+Left stops at the same places (' + goLeft + ')');
    ta().setSelectionRange(3, 3);
    key(ta(), 'ArrowRight', { ctrlKey: true, shiftKey: true });
    const grown = [ta().selectionStart, ta().selectionEnd].join();
    key(ta(), 'ArrowLeft', { ctrlKey: true, shiftKey: true });
    key(ta(), 'ArrowLeft', { ctrlKey: true, shiftKey: true });
    ok(grown === '3,10' && ta().selectionStart === 0 && ta().selectionEnd === 3 && ta().selectionDirection === 'backward',
       'with Shift they extend and shrink the selection on either side');
    key(ta(), 'ArrowRight', { ctrlKey: true });
    ok(ta().selectionStart === 1 && ta().selectionEnd === 1 && /Col 2$/.test(q('#st-pos').textContent), 'without Shift it goes on from the caret');
    const removed = [];
    for (const [k, before, after] of [
      ['Backspace', '(set-car!|', '(|'], ['Backspace', 'x list->string  |', 'x |'], ['Backspace', 'x->|y z', '|y z'],
      ['Backspace', 'a, (|', 'a, |'], ['Backspace', 'ab\n|cd', 'ab|cd'], ['Backspace', 'ab\n  |cd', 'ab\n|cd'],
      ['Backspace', 'ab\n\n|cd', 'ab\n|cd'], ['Backspace', '  |x', '|x'], ['Backspace', '|x', '|x'],
      ['Delete', '|set-car! x', '|x'], ['Delete', 's|et-car!  x', 's|x'], ['Delete', '|((a->b', '|a->b'],
      ['Delete', 'ab|\n  cd', 'ab|cd'], ['Delete', 'ab|\n\ncd', 'ab|\ncd'], ['Delete', 'ab|', 'ab|']]) {
      const p = before.indexOf('|');
      type(before.replace('|', ''));
      ta().setSelectionRange(p, p);
      key(ta(), k, { ctrlKey: true });
      const v = ta().value, got = v.slice(0, ta().selectionStart) + '|' + v.slice(ta().selectionEnd);
      if (got !== after) removed.push(JSON.stringify([k, before, got]));
    }
    ok(!removed.length, 'Ctrl+Backspace and Ctrl+Delete delete whole symbols ' + removed.join(' '));
    type('(set-car! x)');
    ta().setSelectionRange(9, 9);
    key(ta(), 'Backspace', { ctrlKey: true });
    ok(ta().value === '( x)', '(a symbol is deleted)');
    ctrl('z');
    ok(ta().value === '(set-car! x)', 'one undo step brings it back');
    ta().setSelectionRange(1, 3);
    ok(!key(ta(), 'Backspace', { ctrlKey: true }).defaultPrevented, 'a selection is left to the browser');
    await pick('language', 'lang:plain');
    ta().setSelectionRange(1, 1);
    ok(!['ArrowRight', 'Backspace', 'Delete'].some(k => key(ta(), k, { ctrlKey: true }).defaultPrevented), 'in Plain Text the browser does all of this');

    // --- line commands and Ctrl+Alt shortcuts ---
    await api('selection', JSON.stringify(['0: Sort = sort-asc', '1: Down = sort-desc', '2: Reverse = reverse-lines',
                                           '3: Up [Ctrl+Alt+G] = uppercase']));
    const lines = async i => {
      newTab('c\na\nb\nrest');
      ta().setSelectionRange(0, 6);
      q('.menu[data-menu=selection] > button').click();
      await sleep(150);
      q('button[data-cmd="sel:' + i + '"]').click();
      return ta().value;
    };
    ok(await lines(0) === 'a\nb\nc\nrest', 'sorting whole lines keeps the final newline in place');
    ok(await lines(1) === 'c\nb\na\nrest', 'descending too');
    ok(await lines(2) === 'b\na\nc\nrest', 'reversing too');
    ta().setSelectionRange(0, 1);
    key(w, 'g', { ctrlKey: true, altKey: true });
    ok(ta().value === 'B\na\nc\nrest' && !dialogs(), 'Ctrl+Alt+G runs the configured command, not Go to Line');
    await api('selection', JSON.stringify(['0: Margin = run echo m${MARGIN}m ${IN}> ${OUT}']));
    const external = async i => {
      const before = await lines(i);
      for (let t = 0; t < 100 && ta().value === before; t++) await sleep(50);
      return ta().value;
    };
    const filled = await external(0);
    ok(/^m72m /.test(filled) && !line(), 'external commands get the margin column, even while the line is hidden (' + filled.slice(0, 12) + ')');
    await api('selection', JSON.stringify(['0: Place = run echo c${COL}t${TAB}x ${IN}> ${OUT}']));
    const startsAt = async (text, at, size) => { // what a command gets for the selection from at to the end
      await pick('tabs', 'tabsize:' + size);
      newTab(text);
      ta().setSelectionRange(at, text.length);
      q('.menu[data-menu=selection] > button').click();
      await sleep(150);
      q('button[data-cmd="sel:0"]').click();
      for (let t = 0; t < 100 && ta().value === text; t++) await sleep(50);
      return ta().value.slice(at).split(' ')[0];
    };
    const starts = [await startsAt('\t(a)', 1, 8), await startsAt('x\n\t  (a)', 5, 4), await startsAt('ab\t(a)', 3, 8), await startsAt('x\n  (a\n\tb)', 4, 8)];
    ok(starts.join() === 'c8t8x,c6t4x,c8t8x,c2t8x', 'and the column on the screen, with the tab stops (' + starts.join() + ')');

    // --- right-click menu of the text ---
    const parts = () => { // the parts between the lines, joined
      const p = [''];
      qa('#context-menu > *').forEach(e => {
        if (e.className === 'sep') p.push('');
        else p[p.length - 1] += (p[p.length - 1] && ',') + e.firstChild.data + (e.disabled ? '-' : '');
      });
      return p;
    };
    await api('config/reset');
    ctrl('n');
    ok(!context(ta()) && parts().join('|') === 'Undo-,Redo-,Paste,Paste and Indent,Insert Character…,Insert Time/Date|Select All-|Go to Line…',
       'right-click in an empty text (' + parts().join('|') + ')');
    key(w, 'Escape');
    type('one two');
    ta().focus();
    ta().setSelectionRange(0, 3);
    context(ta());
    await sleep(150);
    ok(parts().length === 2 && parts()[0] === 'Undo,Redo-,Cut,Copy,Paste,Copy Indented,Paste and Indent,Insert Character…,Find…,Replace…' &&
       parts()[1] === 'Select All,Convert to lowercase,Convert to UPPERCASE', 'and on a selection (' + parts().join('|') + ')');
    key(w, 'Escape');
    type('a  b\tc d');
    const converts = (a, b) => { ta().setSelectionRange(a, b); context(ta()); const s = (parts()[1].match(/Convert (Spaces|Tabs)/g) || []).join(); key(w, 'Escape'); return s; };
    ok(converts(0, 4) === 'Convert Spaces' && converts(3, 6) === 'Convert Tabs' && converts(0, 6) === 'Convert Spaces,Convert Tabs' && !converts(5, 8),
       'converting spaces or tabs is offered where there are any');
    type('one two');
    ta().setSelectionRange(0, 3);
    context(ta());
    await sleep(150);
    ok(d.activeElement === ta() && ta().selectionEnd === 3, 'the text keeps the keyboard, so the selection stays visible');
    key(ta(), 'ArrowUp');
    key(ta(), 'Enter');
    ok(ta().value === 'ONE two' && !q('#context-menu'), 'its commands work');
    q('.menu[data-menu=file] > button').click();
    await sleep(150);
    q('button[data-cmd="new:scheme"]').click();
    type('(f "a\nb" x)');
    await sleep(150);
    const offered = async p => { ta().setSelectionRange(p, p); context(ta()); const s = parts().join('|'); key(w, 'Escape'); return s; };
    const offers = [await offered(0), await offered(4), await offered(6), await offered(9)];
    const paired = /\|Select All,Select to Matching Delimiter\|Go to Line…,(Go to Definition,)?Go to Matching Delimiter$/;
    ok(paired.test(offers[0]), 'beside a bracket it offers the matching one');
    ok(paired.test(offers[1]) && paired.test(offers[2]), 'inside a string its ends, also over several lines');
    ok(!/Matching/.test(offers[3]), 'elsewhere neither');
    ok(q('#st-pos').textContent === 'Ln 2, Col 4', 'the status bar follows the right button (' + q('#st-pos').textContent + ')');
    ta().setSelectionRange(6, 6);
    context(ta());
    await choose('Select to Matching');
    ok(ta().value.slice(ta().selectionStart, ta().selectionEnd) === '"a\nb"', 'Select to Matching Delimiter selects all of a string');

    // --- line comments ---
    ctrl('n');
    await pick('language', 'lang:scheme');
    // [ and ] or | show the selection or caret
    const marked = () => {
      const v = ta().value, s = ta().selectionStart, e = ta().selectionEnd;
      return s === e ? v.slice(0, s) + '|' + v.slice(s) : v.slice(0, s) + '[' + v.slice(s, e) + ']' + v.slice(e);
    };
    const mark = s => {
      const a = s.search(/[[|]/), sel = s[a] === '[', b = sel ? s.indexOf(']') - 1 : a;
      type(s.replace(/[[\]|]/g, ''));
      ta().setSelectionRange(a, b);
    };
    const comment = () => key(ta(), ';', { ctrlKey: true }), uncomment = () => key(ta(), ':', { ctrlKey: true, shiftKey: true });
    const faults = [];
    const step = (what, run, before, after) => {
      if (before) mark(before);
      run();
      if (marked() !== after) faults.push(what + ' ' + JSON.stringify([before, marked()]));
    };
    step('caret', comment, 'a\n  (f |x)\nb', 'a\n  ; (f |x)\nb');
    step('second', comment, '', 'a\n  ;; (f |x)\nb');
    step('third', comment, '', 'a\n  ;;; (f |x)\nb');
    step('one back', uncomment, '', 'a\n  ;; (f |x)\nb');
    step('two back', uncomment, '', 'a\n  ; (f |x)\nb');
    step('all back', uncomment, '', 'a\n  (f |x)\nb');
    step('nothing left', uncomment, '', 'a\n  (f |x)\nb');
    step('indent', comment, '  (a\n [   b\n\n   c\n]d', '  (a\n [  ;  b\n\n   ; c\n]d');
    step('indent back', uncomment, '', '  (a\n [   b\n\n   c\n]d');
    step('deeper', comment, '[  a\n    b\n      ; c]', '[  ; a\n  ;   b\n  ;     ; c]');
    step('deeper back', uncomment, '', '[  a\n    b\n      ; c]');
    step('mixed', comment, '[; a\nb]', '[;; a\n; b]');
    step('mixed back', uncomment, '', '[; a\nb]');
    step('mixed off', uncomment, '', '[a\nb]');
    step('in a line', comment, 'x [y] z', '; x [y] z');
    step('in a line back', uncomment, '', 'x [y] z');
    step('without space', uncomment, ';x|', 'x|');
    step('marker, space, marker', uncomment, '; ; x|', '; x|');
    step('in the marker', uncomment, '  ;| x', '  |x');
    step('empty line', comment, 'a\n  |\nb', 'a\n  ; |\nb');
    step('empty line back', uncomment, '', 'a\n  |\nb');
    step('not at the start', uncomment, 'x ; y|', 'x ; y|');
    step('tabs', comment, '[\tx\n        y]', '[\t; x\n        ; y]');
    ok(!faults.length, 'line comments are inserted and removed one by one ' + faults.join(' '));
    mark('[a\nb]');
    ta().setSelectionRange(0, 3, 'backward');
    comment();
    ok(ta().selectionDirection === 'backward' && ta().value === '; a\n; b', 'the selection keeps its direction');
    ctrl('z');
    ok(ta().value === 'a\nb', 'one undo step takes all of it back');
    mark('(f "one\ntw|o")');
    comment();
    ok(marked() === '(f "one\ntw|o")' && /inside a string/.test(q('#st-msg').textContent), 'nothing is inserted into a string');
    mark('[(f "one\ntwo")]');
    comment();
    ok(ta().value === '; (f "one\n; two")', 'but a string can be commented out as a whole');
    await menu('edit', 'uncomment');
    ok(ta().value === '(f "one\ntwo")', 'and back, from the Edit menu');
    const both = () => { context(ta()); const s = (parts().join().match(/(Insert|Remove) Line/g) || []).join(); key(w, 'Escape'); return s; };
    mark('a|\n; b');
    const at1 = both();
    ta().setSelectionRange(5, 5);
    ok(at1 === 'Insert Line' && both() === 'Insert Line,Remove Line', 'the right-click menu offers what applies');
    mark('|x');
    key(ta(), '\u0436', { ctrlKey: true, code: 'Semicolon' }); // Russian keyboard
    ok(ta().value === '; x', 'the shortcut works on a keyboard with other letters');
    await pick('language', 'lang:plain');
    comment();
    q('.menu[data-menu=edit] > button').click();
    await sleep(100);
    ok(ta().value === '; x' && ['comment', 'uncomment'].every(c => q('#menubar [data-cmd=' + c + ']').disabled), 'Plain Text has no comments');
    key(ta(), 'Escape');

    // --- block comments as brackets ---
    ctrl('n');
    await pick('language', 'lang:scheme');
    const misses = [];
    const dbl = () => ta().dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
    const selCom = () => key(ta(), '}', { ctrlKey: true, shiftKey: true, code: 'BracketRight' });
    const jumpCom = () => key(ta(), ']', { ctrlKey: true, code: 'BracketRight' });
    // text with < > around what must get selected, from each of the offsets
    const selects = (run, name, s, offsets, width) => {
      const from = s.indexOf('<'), to = s.indexOf('>') - 1, text = s.replace(/[<>]/g, '');
      if (ta().value !== text) type(text);
      offsets.forEach(o => {
        ta().setSelectionRange(o, o + (width || 0));
        run();
        if (ta().selectionStart !== from || ta().selectionEnd !== to) misses.push(name + ' ' + s + ' at ' + o + ': ' + ta().selectionStart + '-' + ta().selectionEnd);
      });
    };
    selects(dbl, 'double-click', 'a <#| (b "c |#> d', [2, 3, 11, 12], 1);
    selects(dbl, 'double-click', '<#| a\n#| b |#\nc |#>', [0, 1, 15, 16], 1);
    selects(dbl, 'double-click', '#| a\n<#| b |#>\nc |#', [5, 6, 10, 11], 1);
    selects(selCom, 'select', '<#| a\n#| b |#\nc |#>', [0, 1, 2, 4, 13, 15, 16, 17]);
    selects(selCom, 'select', '#| a\n<#| b |#>\nc |#', [5, 6, 8, 10, 11, 12]);
    selects(selCom, 'select', '#| a |#<#| b |#>', [7, 9]);
    selects(selCom, 'a string', '<"#| a">', [0, 3, 7]);
    ok(!misses.length, 'a block comment is selected as a whole, nested or not ' + misses.join('; '));
    // inside, nothing but its own two markers plays any role
    misses.length = 0;
    [
      '<#| "#| x |#" |#> y |#',        // in quotes they count
      '<#| " |#> " |#',
      '<#| ; #| x |#\n |#> y |#',      // after ; too
      '<#| ; |#> x\n |#',
      '<#| |a #| b| |# |#> |#',        // in bars
      '<#| #\\#| x |# |#> |#',         // after #\
      '<#| #\\|#> |#',
      '<#| #;#| x |# |#> |#',          // after #;
      '<#| "a\\" ( [ { |#> ) " |#'     // unpaired quotes and brackets
    ].forEach(s => {
      const end = s.indexOf('>') - 1;
      selects(dbl, 'double-click', s, [0, 1, end - 2, end - 1], 1);
      selects(selCom, 'select', s, [0, 1, 2, end - 2, end - 1]);
    });
    ok(!misses.length, 'quotes, bars, ; #\\ #; and brackets mean nothing inside a block comment ' + misses.join('; '));
    type('#| a #| ( |# " |#');
    const jumps = (from, to) => {
      ta().setSelectionRange(from, from);
      jumpCom();
      const there = ta().selectionStart;
      jumpCom();
      return there === to && ta().selectionStart === from;
    };
    ok(jumps(0, 15) && jumps(15, 0) && jumps(17, 0) && jumps(5, 10) && jumps(10, 5) && jumps(3, 15), 'Ctrl+] jumps to the other marker and back');
    selects(selCom, 'bracket before string', '<("a")>', [0, 1, 4, 5]);
    selects(selCom, 'string in brackets', '(<"a b">)', [2, 4]);
    selects(selCom, 'an open bracket', '<"a">)', [3]);
    selects(selCom, 'the old key', 'a <>"b c"', []);
    ta().setSelectionRange(5, 5);
    ok(!misses.length && !key(ta(), '[', { ctrlKey: true, shiftKey: true, code: 'BracketLeft' }).defaultPrevented && ta().selectionEnd === 5,
       'brackets beside the caret come before strings, and Ctrl+Shift+[ is free ' + misses.join('; '));
    type('(a b)  c');
    ta().setSelectionRange(4, 7);
    dbl();
    ok(ta().selectionStart === 0 && ta().selectionEnd === 5, 'a bracket is found also if the browser selects the spaces behind it');
    type('#| a #| b |#');
    ta().setSelectionRange(0, 0);
    selCom();
    ok(ta().selectionEnd === 0 && /no end marker/.test(q('#st-msg').textContent), 'one that does not end is not selected');
    ta().setSelectionRange(0, 1);
    dbl();
    ok(ta().selectionEnd === 1, 'nor by a double-click');
    type('; #| a\n"#|" b |c|');
    ta().setSelectionRange(2, 3);
    dbl();
    const untouched = ta().selectionEnd === 3;
    ta().setSelectionRange(8, 9);
    dbl();
    ok(untouched && ta().selectionEnd === 9, 'markers in a line comment or string are none');
    type('#| a |# b');
    ok(paired.test(await offered(4)) && !/Matching/.test(await offered(9)), 'the right-click menu offers it in a block comment');

    // --- inserting and removing block comments ---
    // < and > show the selection, ^ the caret
    const shown = () => {
      const v = ta().value, a = ta().selectionStart, b = ta().selectionEnd;
      return v.slice(0, a) + (a === b ? '^' : '<' + v.slice(a, b) + '>') + v.slice(b);
    };
    const place = s => {
      const a = s.search(/[<^]/), b = s[a] === '^' ? a : s.indexOf('>') - 1;
      type(s.replace(/[<>^]/g, ''));
      ta().setSelectionRange(a, b);
    };
    const wrap = () => key(ta(), ';', { ctrlKey: true, altKey: true });
    const unwrap = () => key(ta(), ':', { ctrlKey: true, altKey: true, shiftKey: true });
    const amiss = [];
    const goes = (run, before, after) => {
      if (before) place(before);
      const from = shown();
      run();
      if (shown() !== (after || from)) amiss.push(JSON.stringify([from, shown()]));
    };
    const refuses = (run, before, why) => {
      place(before);
      run();
      if (shown() !== before || !why.test(q('#st-msg').textContent)) amiss.push(JSON.stringify([before, shown(), q('#st-msg').textContent]));
    };
    const verdict = what => { ok(!amiss.length, what + ' ' + amiss.join(' ')); amiss.length = 0; };
    goes(wrap, 'a <(b)> c', 'a #| <(b)> |# c');
    goes(wrap, '', 'a #| #| <(b)> |# |# c');
    goes(unwrap, '', 'a #| <(b)> |# c');
    goes(unwrap, '', 'a <(b)> c');
    goes(wrap, 'x ^', 'x #| ^ |#');
    goes(unwrap, '', 'x ^');
    goes(wrap, '<a\n  b\n>c', '#| <a\n  b> |#\nc');
    goes(unwrap, '', '<a\n  b>\nc');
    goes(wrap, '<a #| b |# c>', '#| <a #| b |# c> |#');
    goes(wrap, '(define (f <x> y) 1)', '(define (f #| <x> |# y) 1)');
    goes(wrap, '<"a" ; b>', '#| <"a" ; b> |#');
    goes(wrap, '(a\n"b\nc" <d>)', '(a\n"b\nc" #| <d> |#)');
    verdict('a block comment is put around the selection, also a nested one, and removed');
    goes(unwrap, '#|^a|#', '^a');
    goes(unwrap, '#|  a^  |#', ' a^ ');
    goes(unwrap, '#| |#^', '^');
    goes(unwrap, '<#| a |#>', '<a>');
    goes(unwrap, 'x< #| a |# >y', 'x< a >y');
    goes(unwrap, '#| <a #| b |# c> |#', '<a #| b |# c>');
    goes(unwrap, '#| a <#| b |#> c |#', '#| a <b> c |#');
    goes(unwrap, '#| a #| b |# ^c |#', 'a #| b |# ^c');
    goes(unwrap, '#| a\n#| ^b\n|#\nc |#', '#| a\n^b\n\nc |#');
    verdict('the innermost block comment is removed, with one space on both sides');
    refuses(wrap, '<a #| b> |#', /has a #\| without/);
    refuses(wrap, '#| a <b |# c>', /has a \|# without/);
    refuses(wrap, '<"|#">', /has a \|# without/);
    refuses(wrap, '"a <b> c"', /can start here/);
    refuses(wrap, '"a\n<b> c"', /can start here/);
    refuses(wrap, '; a <b>', /can start here/);
    refuses(wrap, '|a <b> c|', /can start here/);
    refuses(unwrap, 'a "^b" #| c |#', /No block comment at/);
    refuses(unwrap, '<a #| b |#>', /around the selection/);
    refuses(unwrap, '#| a ^b', /no end marker/);
    verdict('nothing is changed where it would not be one whole comment');
    place('a <b> c');
    wrap();
    ctrl('z');
    ok(ta().value === 'a b c', 'one undo step takes both markers back');
    const blockItems = async s => { place(s); await sleep(150); context(ta()); const r = (parts().join().match(/(Insert|Remove) Block/g) || []).join(); key(w, 'Escape'); return r; };
    ok(await blockItems('^a') === 'Insert Block' && await blockItems('#| ^a |#') === 'Insert Block,Remove Block' && !await blockItems('"^a"'),
       'the right-click menu offers what is possible');
    place('a <b> c');
    await menu('edit', 'blockcomment');
    const viaMenu = shown();
    await menu('edit', 'unblockcomment');
    ok(viaMenu === 'a #| <b> |# c' && shown() === 'a <b> c', 'the Edit menu has both commands');
    place('<x>');
    key(ta(), ';', { ctrlKey: true, altKey: true, modifierAltGraph: true });
    ok(ta().value === 'x', 'typing with AltGr is no command');

    // the same with the rules of C, where comments do not nest: they stand in
    // for those of the Scheme grammar
    const proto = w.Highlight.Grammar.prototype, comments = proto.comments;
    let asScheme;
    proto.comments = function () { asScheme = this; return comments.call(this); };
    place('^(a)');
    context(ta());
    key(w, 'Escape');
    proto.comments = comments;
    const c = new w.Highlight.Grammar({ id: 'c', name: 'C', extensions: [], patterns: [
      { match: '//.*$', name: 'comment.line.c' }, { begin: '/\\*', end: '\\*/', name: 'comment.block.c' },
      { begin: '"', end: '"', name: 'string.quoted.c', patterns: [{ match: '\\\\.', name: 'constant.character.escape.c' }] }] });
    const borrowed = ['tokenizeLine', 'lineComment', 'blockComments', 'comments'];
    type('');
    borrowed.forEach(n => { asScheme[n] = (...a) => c[n](...a); });
    goes(wrap, 'a <(b)> c', 'a /* <(b)> */ c');
    refuses(wrap, 'a /* <(b)> */ c', /cannot be nested/);
    goes(unwrap, 'a /* <(b)> */ c', 'a <(b)> c');
    goes(wrap, 'x ^', 'x /* ^ */');
    refuses(wrap, 'x /* ^ */', /cannot be nested/);
    goes(unwrap, 'x /* ^ */', 'x ^');
    refuses(wrap, '<a /* b */ c>', /has a \*\/, which would end/);
    refuses(wrap, '<"*/">', /has a \*\/, which would end/);
    refuses(wrap, '/* a <b */ c>', /cannot be nested/);
    refuses(wrap, '// a <b>', /can start here/);
    refuses(wrap, '"a <b>"', /can start here/);
    goes(wrap, '<"/*" x>', '/* <"/*" x> */');
    goes(unwrap, '', '<"/*" x>');
    goes(unwrap, '/* a /* ^b */ c */', 'a /* ^b c */');
    goes(wrap, '<// a>\nb', '/* <// a> */\nb');
    goes(comment, '<a\nb>', '<// a\n// b>');
    goes(uncomment, '', '<a\nb>');
    verdict('block comments of C are not nested');
    goes(jumpCom, '^/* a /* b */ c */', '/* a /* b ^*/ c */');
    const matches = (s, to) => { place(s); key(ta(), ']', { ctrlKey: true, code: 'BracketRight' }); if (ta().selectionStart !== to) amiss.push(s + ' ' + ta().selectionStart); };
    matches('^(a /* ) /* */ b)', 15);
    matches('^(a // )\n)', 8);
    matches('^(a | b)', 6);
    matches('^(a #| b)', 7);
    verdict('brackets of C are matched without its comments, and no others');
    type('');
    borrowed.forEach(n => { delete asScheme[n]; });
    matches('^(a #| #| ) |# ) |# |)| #\\) b)', 28);
    verdict('and those of Scheme as before');
    await pick('language', 'lang:plain');
    place('<x>');
    wrap();
    q('.menu[data-menu=edit] > button').click();
    await sleep(100);
    ok(shown() === '<x>' && ['blockcomment', 'unblockcomment'].every(c => q('#menubar [data-cmd=' + c + ']').disabled), 'Plain Text has no block comments');
    key(ta(), 'Escape');

    // --- expression comments (#;) ---
    await pick('language', 'lang:scheme');
    const selPair = () => key(ta(), '}', { ctrlKey: true, shiftKey: true, code: 'BracketRight' });
    const jumpPair = () => key(ta(), ']', { ctrlKey: true, code: 'BracketRight' });
    misses.length = 0;
    selects(dbl, 'double-click', 'x <#;(a (b) c)> d', [2, 3, 12], 1);
    selects(selPair, 'select', 'x <#;(a (b) c)> d', [2, 3, 12, 13]);
    selects(dbl, 'double-click', 'x #;<(a (b) c)> d', [4], 1);
    selects(selPair, 'select', 'x #;<(a (b) c)> d', [4, 5]);
    selects(dbl, 'double-click', 'x #;(a <(b)> c) d', [7, 9], 1);
    selects(dbl, 'double-click', '(<#; [a\n  ")" #\\) ; )\n]>)', [1, 2, 21], 1);
    selects(dbl, 'double-click', "<#;'(a b)> c", [0, 1, 7], 1);
    selects(dbl, 'double-click', '<#;#(1 2)> c', [0, 1, 7], 1);
    selects(dbl, 'double-click', '(a <#;(b #;(c))>)', [3, 4, 13], 1);
    selects(dbl, 'double-click', '(a #;(b <#;(c)>))', [8, 9, 12], 1);
    selects(dbl, 'double-click', '(a)<#;(b)>(c)', [3, 4, 7], 1);
    selects(selPair, 'select', '(a)<#;(b)>(c)', [3, 4, 7]);
    selects(selPair, 'select', '(a)#;(b)<(c)>', [8]);
    selects(dbl, 'double-click', '(f <#;abc> d)', [3, 4], 1);
    selects(selPair, 'select', '(f <#;abc> d)', [3, 4, 5]);
    selects(dbl, 'double-click', '#;a <(b)>', [4, 6], 1);
    ok(!misses.length, 'an expression comment is selected as a whole ' + misses.join('; '));
    const pairJumps = (s, from, to) => {
      type(s);
      ta().setSelectionRange(from, from);
      jumpPair();
      const there = ta().selectionStart;
      jumpPair();
      if (there !== to || ta().selectionStart !== from) misses.push(s + ' ' + from + ': ' + there + ', ' + ta().selectionStart);
    };
    pairJumps('x #;(a) b', 2, 6);
    pairJumps('x #;(a) b', 3, 6);
    pairJumps('x #;(a) b', 6, 2);
    pairJumps('x #;(a) b', 7, 2);
    pairJumps('x #;(a) b', 4, 6);
    pairJumps('x #;abc b', 4, 6);
    ok(!misses.length, 'Ctrl+] jumps between #; and the end of the expression, and back ' + misses.join('; '));
    selects(dbl, 'double-click', '"#<;>(a)"', [2], 1);
    selects(dbl, 'double-click', '; #<;>(a)', [3], 1);
    selects(dbl, 'double-click', '#| #<;>(a) |#', [4], 1);
    selects(dbl, 'double-click', '#<;>(a', [1], 1);
    ok(!misses.length, 'not in strings and other comments, nor without an end ' + misses.join('; '));

    // --- selecting lines by their numbers ---
    const numbers = () => q('.editor-surface.active .gutter');
    const lineHeight = () => parseFloat(w.getComputedStyle(ta()).lineHeight);
    const pointer = (type, y, o) => numbers().dispatchEvent(new w.PointerEvent(type, Object.assign({ bubbles: true, cancelable: true,
      isPrimary: true, button: 0, clientX: numbers().getBoundingClientRect().left + 5, clientY: ta().getBoundingClientRect().top + 4 + y }, o)));
    const midOf = n => (n - 0.5) * lineHeight(); // the middle of line n
    const press = (n, o) => { pointer('pointerdown', midOf(n), o); pointer('pointerup', midOf(n), o); };
    const range = () => ta().value.slice(ta().selectionStart, ta().selectionEnd).replace(/\n/g, '/') + ' ' + ta().selectionDirection;
    type('one\ntwo\n\nfour\nfive');
    press(2);
    ok(range() === 'two/ forward' && d.activeElement === ta(), 'a click on a line number selects the line with its end (' + range() + ')');
    press(3);
    const blank = range();
    press(5);
    ok(blank === '/ forward' && range() === 'five forward', 'also an empty line and the last one');
    press(9);
    ok(range() === 'five forward', 'below the text it is the last one');
    pointer('pointerdown', midOf(2));
    pointer('pointermove', midOf(4));
    const down = range();
    pointer('pointermove', midOf(1));
    const up = range();
    pointer('pointerup', midOf(1));
    pointer('pointermove', midOf(4));
    ok(down === 'two//four/ forward' && up === 'one/two/ backward' && range() === up, 'dragging selects from the first to the last line, up or down');
    press(4, { shiftKey: true });
    const extended = range();
    press(1, { shiftKey: true });
    ok(extended === 'two//four/ forward' && range() === 'one/two/ backward', 'Shift+click extends the selection, from where it began');
    ta().setSelectionRange(5, 5);
    press(4, { shiftKey: true });
    ok(range() === 'two//four/ forward', 'or from the line of the caret');
    press(1, { button: 2 });
    ok(range() === 'two//four/ forward', 'the right button does not select');
    comment();
    ok(ta().value === 'one\n; two\n\n; four\nfive', 'line commands take just these lines');
    type(Array.from({ length: 300 }, (_, i) => 'line ' + (i + 1)).join('\n'));
    ta().scrollTop = 0;
    await sleep(100);
    pointer('pointerdown', midOf(3));
    pointer('pointermove', ta().clientHeight + 40);
    await sleep(500);
    const far = ta().scrollTop, end1 = ta().selectionEnd;
    pointer('pointerup', ta().clientHeight + 40);
    await sleep(200);
    ok(far > 0 && ta().scrollTop <= far + 60 && ta().value.slice(ta().selectionStart, end1).split('\n').length > ta().clientHeight / lineHeight(),
       'dragging below the text scrolls it and goes on selecting, until the button is up');
    const topLine = Math.round(ta().scrollTop / lineHeight());
    ta().scrollTop = topLine * lineHeight();
    await sleep(50);
    press(2);
    ok(range() === 'line ' + (topLine + 2) + '/ forward', 'in scrolled text it is the line shown there');
    await menu('format', 'wrap');
    type('a\n' + 'word '.repeat(200) + '\nb\nc');
    await sleep(200);
    const rowOf = n => { const rows = qa('.editor-surface.active .gutter .gl'); return rows[n - 1].offsetTop - rows[0].offsetTop + rows[n - 1].offsetHeight - 5; };
    const tall = rowOf(2) > 2 * lineHeight();
    pointer('pointerdown', rowOf(2));
    pointer('pointerup', rowOf(2));
    const wrapped = ta().selectionStart === 2 && ta().selectionEnd === 1003;
    pointer('pointerdown', rowOf(3));
    pointer('pointerup', rowOf(3));
    ok(tall && wrapped && range() === 'b/ forward', 'with word wrap, too');
    await menu('format', 'wrap');

    // --- Go to Definition ---
    ctrl('n');
    await pick('language', 'lang:scheme');
    const toDef = () => key(ta(), '.', { ctrlKey: true, code: 'Period' });
    const popup = () => q('#popup').hidden ? '' : q('#popup').textContent;
    const stray = [];
    // ^ is the caret; the numbers are the lines Ctrl+. goes to one after the other, 0 the start
    const tour = (name, s, lines) => {
      const from = s.indexOf('^'), text = s.replace('^', '');
      type(text);
      ta().setSelectionRange(from, from);
      const went = lines.map(() => {
        toDef();
        const a = ta().selectionStart, b = ta().selectionEnd;
        return a === from && b === from ? 0 : text.slice(a, b) === name ? text.slice(0, a).split('\n').length : text.slice(a, b);
      });
      if (went.join() !== lines.join()) stray.push(JSON.stringify(s) + ' ' + went);
    };
    tour('f', '(define (f a) a)\n(define g 1)\n(f^ 2)', [1, 0, 1]);
    tour('f', '(define f 1)\n(define (f a) a)\n(^f 2)\n(define (f) 3)', [2, 1, 4, 0, 2]);
    tour('later', '(define (g) (^later))\n(define (later) 1)', [2, 0]);
    tour('h', '(define (f)\n  (define (h) 1)\n  (h))\n(define (h) 2)\n(define (g) (^h))', [4, 0]);
    tour('h', '(define (h) 2)\n(define (f)\n  (define (h) 1)\n  (let ((x 1)) (^h)))', [3, 1, 0]);
    tour('h', '(begin\n  (define (h) 1))\n(^h)', [2, 0]);
    tour('r', '(define-values (q r) (f))\n(+ ^r 1)', [1, 0]);
    tour('f', "(define f 1)\n'(define f 2)\n; (define f 3)\n#;(define f 4)\n(define ff 5)\n^f", [1, 0]);
    tour('|a b|', '(define |a b| 1)\n(f |a^ b|)', [1, 0]);
    tour('f', '(define f 1)\n(define ^f 2)', [1, 0]);
    ok(!stray.length, 'Ctrl+. goes to the nearest definition above, the others, then back to the start ' + stray.join('; '));
    ok(/No other definition of f/.test(popup()) && d.activeElement === ta(), 'a popup tells when it is back, and takes no focus');
    d.body.dispatchEvent(new w.PointerEvent('pointerdown', { bubbles: true }));
    ok(!popup(), 'any click removes it');
    const nowhere = (s, why) => {
      const c = s.indexOf('^');
      type(s.replace('^', ''));
      ta().setSelectionRange(c, c);
      toDef();
      if (ta().selectionStart !== c || ta().selectionEnd !== c || !why.test(popup())) stray.push(s + ' ' + popup());
    };
    nowhere('(^nil)', /No definition of nil in this file/);
    nowhere('(define (f) (define h 1) h)\n(^h)', /h is defined only inside other functions/);
    nowhere('(define ^x 1) x', /No other definition of x/);
    nowhere('( ^ )', /No name at the caret/);
    ok(!stray.length, 'without a definition it stays there and says why ' + stray.join('; '));
    type('(define f 1)\n' + '(g)\n'.repeat(300) + '(f 2)');
    ta().setSelectionRange(1214, 1215, 'backward');
    ta().scrollTop = 1e6;
    await sleep(50);
    const bottom = ta().scrollTop;
    toDef();
    const sawTop = ta().scrollTop < 50 && ta().selectionStart === 8;
    toDef();
    ok(sawTop && ta().scrollTop === bottom && ta().selectionStart === 1214 && ta().selectionEnd === 1215 && ta().selectionDirection === 'backward',
       'coming back restores the selection and the place on the screen');
    toDef();
    ta().setSelectionRange(3, 3);
    toDef();
    ok(ta().selectionStart === 3 && /No definition of define/.test(popup()), 'moving the caret away starts anew');
    key(ta(), ']', { ctrlKey: true, code: 'BracketRight' });
    ok(/No bracket, string or comment at the caret/.test(popup()) && popup() === q('#st-msg').textContent, 'other commands with nothing to do tell it the same way');
    toDef();
    key(ta(), 'a');
    const stays = !!popup();
    type('(define f 1) f');
    ta().setSelectionRange(14, 14);
    toDef();
    ok(stays && !popup(), 'typing leaves the popup, the next command removes it');
    key(ta(), ']', { ctrlKey: true, code: 'BracketRight' });
    const shows = !!popup();
    await sleep(2300);
    ok(shows && !popup(), 'it goes away by itself');
    type('(define f 1) f');
    ta().setSelectionRange(14, 14);
    const f12 = key(ta(), 'F12'), unmoved = ta().selectionStart === 14;
    const yu = key(ta(), '\u044e', { ctrlKey: true, code: 'Period' });
    ok(!f12.defaultPrevented && unmoved && yu.defaultPrevented && ta().selectionStart === 8,
       'Ctrl+. works by the place of the key in another alphabet, and F12 is not used');
    toDef();
    await sleep(700);
    const readable = /back where you started/.test(popup());
    await sleep(700);
    ok(readable && !popup(), 'the message about being back goes away sooner');
    await sleep(150);
    ta().setSelectionRange(14, 14);
    context(ta());
    const offersIt = /Go to Definition/.test(parts().join());
    key(w, 'Escape');
    await menu('go', 'definition');
    ok(offersIt && ta().selectionStart === 8, 'the Go menu and the right-click menu have it');
    await pick('language', 'lang:plain');
    q('.menu[data-menu=go] > button').click();
    await sleep(100);
    ok(q('#menubar [data-cmd=definition]').disabled, 'but not in Plain Text');
    key(ta(), 'Escape');

    // --- from menu to menu with the mouse ---
    {
      const bar = n => q('.menu[data-menu=' + n + '] > button');
      const over = (n, type) => bar(n).dispatchEvent(new w.PointerEvent('pointerenter', { pointerType: type || 'mouse' }));
      const opened = () => qa('.menu.open').map(m => m.dataset.menu).join();
      over('edit');
      ok(opened() === '', 'the mouse alone opens no menu');
      bar('file').click();
      over('edit');
      const slid = opened();
      over('go', 'touch');
      ok(slid === 'edit' && opened() === 'edit', 'once one is open, the mouse opens the others');
      bar('edit').click();
      ok(opened() === 'edit', 'a click right after that leaves it open');
      bar('edit').click();
      ok(opened() === '', 'the next one closes it');
      over('view');
      ok(opened() === '', 'and the mouse opens none again');
      bar('file').click();
      over('go');
      ok(opened() === 'go' && !!q('#menubar [data-cmd=definition]').offsetParent, 'the menu can be seen');
      key(ta(), 'Escape');
      bar('language').click();
      over('file');
      ok(opened() === 'language', 'menus of the status bar stay until a click');
      key(ta(), 'Escape');
      ok(opened() === '', 'Escape closes it');
      ok(d.documentElement.getAttribute('writingsuggestions') === 'false' && ta().getAttribute('writingsuggestions') === 'false',
         'the browser is asked not to offer to write the text');
    }

    // --- Paste and Indent ---
    ctrl('n');
    await pick('tabs', 'tabsize:8');
    ta().focus();
    const pasteEvent = s => {
      const data = new w.DataTransfer();
      if (s) data.setData('text/plain', s);
      const e = new w.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
      ta().dispatchEvent(e);
      return e.defaultPrevented;
    };
    const pasteKey = o => key(ta(), 'V', Object.assign({ ctrlKey: true, shiftKey: true, code: 'KeyV' }, o));
    const bent = [];
    // the text with the selection in <>, the clipboard, and the result with the caret at ^
    const pastes = (before, clip, after) => {
      const a = before.indexOf('<'), b = before.indexOf('>') - 1;
      type(before.replace(/[<>]/g, ''));
      ta().setSelectionRange(a, b);
      const left = pasteKey().defaultPrevented, taken = pasteEvent(clip);
      const v = ta().value, c = ta().selectionEnd, got = v.slice(0, c) + '^' + v.slice(c);
      if (left || !taken || got !== after) bent.push(JSON.stringify([before, clip, got]));
    };
    pastes('ab<>cd', 'x\n  y\nz', 'abx\n    y\n  z^cd');
    pastes('<>', 'x\n  y', 'x\n  y^');
    pastes('  <old\ntext>!', 'x\ny', '  x\n  y^!');
    pastes('one\n    <>', '(a\r\n  b)\r\n\r\nc\r\n', 'one\n    (a\n      b)\n\n    c\n    ^');
    pastes('\t<>', 'x\n\ty', '\tx\n        \ty^');
    pastes('ab\t<>', 'x\ny', 'ab\tx\n        y^');
    pastes('   <>', 'a\tb\n\tc\n', '   a       b\n           c\n   ^');
    pastes('   <>', 'a\tb', '   a\tb^');
    pastes('; <>', '"(\n if', '; "(\n   if^');
    ok(!bent.length, 'Ctrl+Shift+V keeps the shape of the pasted block ' + bent.join('; '));
    type('  ');
    ta().setSelectionRange(2, 2);
    pasteKey();
    pasteEvent('a\nb');
    ctrl('z');
    ok(ta().value === '  ', 'one undo takes it all back');
    ok(!pasteEvent('a\nb'), 'an ordinary paste after it is left to the browser');
    pasteKey({ key: '\u041c' });
    const russian = pasteEvent('a\nb') && ta().value === '  a\n  b';
    ta().setSelectionRange(0, 3);
    pasteKey();
    pasteEvent('');
    ok(russian && ta().value === '  a\n  b' && /No text to paste/.test(popup()), 'without text in the clipboard nothing is replaced');
    // the page is a new one by now; never touch the real clipboard
    Object.defineProperty(w.navigator, 'clipboard', { configurable: true, value: {
      writeText: async s => { copied = s; }, readText: async () => 'a\n b' } });
    type('  ');
    ta().setSelectionRange(2, 2);
    await menu('edit', 'pasteindent');
    await sleep(50);
    const fromMenu = ta().value;
    type('  ');
    ta().setSelectionRange(2, 2);
    await menu('edit', 'paste');
    await sleep(50);
    ok(fromMenu === '  a\n   b' && ta().value === '  a\n b', 'the Edit menu has both ways to paste');
    { // the native app reads the clipboard, so that the browser does not ask
      const readWas = w.Bridge.readClipboard, asked = [];
      let has = 'c\n d';
      w.Bridge.readClipboard = async () => has;
      Object.defineProperty(w.navigator, 'clipboard', { configurable: true, value: {
        writeText: async s => { copied = s; }, readText: async () => { asked.push(1); return 'from the browser'; } } });
      const pasted = [];
      for (const cmd of ['pasteindent', 'paste']) {
        type('  ');
        ta().setSelectionRange(2, 2);
        await menu('edit', cmd);
        await sleep(50);
        pasted.push(ta().value);
      }
      ok(pasted.join('|') === '  c\n   d|  c\n d' && !asked.length, 'in the app both work without asking the browser');
      has = '';
      await menu('edit', 'paste');
      await sleep(50);
      ok(ta().value === '  c\n d' && /No text to paste/.test(popup()) && !asked.length, 'nor does an empty clipboard');
      has = null;
      type('');
      await menu('edit', 'paste');
      await sleep(50);
      ok(ta().value === 'from the browser', 'if the app cannot read it, the browser does');
      w.Bridge.readClipboard = readWas;
    }

    // --- Copy Indented ---
    const copyKey = o => key(ta(), 'C', Object.assign({ ctrlKey: true, shiftKey: true, code: 'KeyC' }, o));
    const skewed = [];
    // the text with the selection in <>, and what is in the clipboard
    const copies = async (s, clip) => {
      const a = s.indexOf('<'), b = s.indexOf('>') - 1, plain = s.replace(/[<>]/g, '');
      type(plain);
      ta().setSelectionRange(a, b);
      copied = '';
      const caught = copyKey().defaultPrevented;
      await sleep(10);
      if (!caught || copied !== clip || ta().value !== plain || ta().selectionStart !== a || ta().selectionEnd !== b) skewed.push(JSON.stringify([s, copied]));
      // and pasted where it came from, it is the same roundTrip
      return () => { pasteKey(); return pasteEvent(copied) && copied !== '' && ta().value === plain; };
    };
    const back = [];
    const roundTrip = async (s, clip) => { if (!(await copies(s, clip))()) back.push(JSON.stringify([s, ta().value])); };
    await roundTrip('  (let <((x 1)\n        (y 2))\n       (+ x y)>)', '((x 1)\n (y 2))\n(+ x y)');
    await roundTrip('    <(a\n      b)\n\n    c\n    >d', '(a\n  b)\n\nc\n');
    await roundTrip('<a\n  b>', 'a\n  b');
    await roundTrip('ab <c d> e', 'c d');
    await copies('\t<x\n\t\ty\n\t  z>', 'x\n\ty\n  z');
    await copies('   <a\tb\n\tc\n   d\te>', 'a    b\n     c\nd    e');
    await copies('ab <c\n d\ne>', 'c\nd\ne');
    await copies('x <a\n   \n b>', 'a\n \nb');
    ok(!skewed.length, 'Ctrl+Shift+C copies the block as if it started in the first column ' + skewed.join('; '));
    ok(!back.length, 'and Paste and Indent gives it its shape back ' + back.join('; '));
    type('  a\n   b');
    ta().setSelectionRange(2, 8);
    copied = '';
    copyKey({ key: '\u0421' });
    await sleep(10);
    const cyrillic = copied;
    copied = '';
    await menu('edit', 'copyindent');
    ok(cyrillic === 'a\n b' && copied === 'a\n b' &&
       qa('.menu[data-menu=edit] [data-cmd]').map(b => b.dataset.cmd).join().indexOf('paste,copyindent,pasteindent') > 0,
       'it works in another alphabet and in the Edit menu, before Paste and Indent');
    copied = 'kept';
    ta().setSelectionRange(2, 2);
    copyKey();
    await sleep(10);
    ok(copied === 'kept' && /Nothing is selected/.test(popup()), 'without a selection the clipboard is left alone');

    // --- Print, Print Selection ---
    ctrl('n');
    await pick('language', 'lang:scheme');
    const printed = [];
    w.print = () => {
      w.dispatchEvent(new w.Event('beforeprint'));
      printed.push({ lines: qa('#paper .pl').map(l => l.dataset.n + ' ' + l.textContent), html: q('#paper').innerHTML,
                     numbered: q('#paper').className, style: q('#paper-style').textContent, title: d.title });
      w.dispatchEvent(new w.Event('afterprint'));
    };
    type('(define (f x) ; <b>\n  "a\nb" x)\n');
    const pressP = o => key(ta(), 'p', Object.assign({ ctrlKey: true, code: 'KeyP' }, o)).defaultPrevented;
    ta().setSelectionRange(3, 3);
    const keptP = pressP();
    const page1 = printed.pop();
    ok(keptP && page1.lines.join('|') === '1 (define (f x) ; <b>|2   "a|3 b" x)' && page1.numbered === 'numbered' && /tok-comment/.test(page1.html),
       'Ctrl+P prints the whole text in color, with line numbers');
    ok(/^untitled-/.test(page1.title) && !/Sked/.test(page1.title) && page1.style.indexOf('"' + page1.title + '"') > 0 && !/top-right/.test(page1.style),
       'the file name is on the pages');
    ok(!q('#paper') && !q('#paper-style') && /Sked$/.test(d.title) && d.activeElement === ta(), 'nothing of it is left afterwards');
    ta().setSelectionRange(9, 27);
    pressP({ key: 'P', shiftKey: true });
    const page2 = printed.pop();
    ok(page2.lines.join('|') === '1 (define (f x) ; <b>|2   "a|3 b"' && page2.html.indexOf('<span class="before">(define (</span>') > 0 &&
       /tok-string[^>]*>b/.test(page2.html) && /lines 1–3/.test(page2.style), 'Ctrl+Shift+P prints the selection, in its place and colors ' + page2.lines.join('|'));
    ta().setSelectionRange(20, 25);
    await menu('file', 'printselection');
    const page3 = printed.pop();
    ok(page3.lines.join('|') === '2   "a' && /line 2"/.test(page3.style), 'a whole line selected with its end is one line (' + page3.lines.join('|') + ')');
    ta().setSelectionRange(3, 3);
    pressP({ key: 'P', shiftKey: true });
    const noneSel = !printed.length && /Nothing is selected/.test(popup());
    q('.menu[data-menu=file] > button').click();
    await sleep(100);
    ok(noneSel && q('[data-cmd=printselection]').disabled && !q('[data-cmd=print]').disabled &&
       qa('.menu[data-menu=file] [data-cmd]').map(b => b.dataset.cmd).join().indexOf('saveall,print,printselection,close') > 0,
       'without a selection only Print is enabled, after the Save commands');
    key(w, 'Escape');
    await pick('language', 'lang:plain');
    type('a <b>\n'.repeat(6001));
    pressP({ key: '\u0437' });
    await sleep(50);
    const askedP = !printed.length && /about 101 pages/.test(q('.sked-dialog').textContent);
    button('Print…').click();
    await sleep(100);
    ok(askedP && printed.length === 1 && printed.pop().lines[6000] === '6001 a <b>', 'more than 100 pages are printed after asking, plain text, too');
    type('');
    pressP();
    ok(!printed.length && /Nothing to print/.test(popup()), 'an empty text is not printed');

    // --- the C grammar in the editor ---
    q('button[data-cmd="new:c"]').click();
    await sleep(60);
    ok(/^untitled-\d+\.c$/.test(q('.tab.active').textContent.replace(/[\u00d7\u25cf\s]/g, '')) && q('#st-lang').textContent === 'C', 'New File offers C (' + q('.tab.active').textContent + ')');
    amiss.length = 0;
    type('');
    matches("^(a '(' ')' '\"' b)", 16);
    matches("^(a 1'000 (b) '\\'' )", 18);
    matches('^(a "b\n) c', 6);
    matches('^(a // ) \\\n) \n)', 13);
    matches("^(a 'b\n) c", 6);
    verdict('brackets of C are matched without its characters and strings, which end with the line');
    const grab = (s, want) => { place(s); key(ta(), ']', { ctrlKey: true, shiftKey: true, code: 'BracketRight' }); const have = ta().value.slice(ta().selectionStart, ta().selectionEnd); if (have !== want) amiss.push(s + ' -> ' + have); };
    grab('x = "a\\t^b (c" "d"', '"a\\t^b (c"'.replace('^', ''));
    grab('x = L"a^b"', 'L"ab"');
    grab('x = "a^b\ny = "c"', '');
    grab('x = "a\\\nb^c" "d"', '"a\\\nbc"');
    grab('/* a "^b */ c', '/* a "b */');
    verdict('strings and comments of C are selected');
    const leads = (s, line) => { place(s); key(ta(), '.', { ctrlKey: true, code: 'Period' }); const at = ta().value.slice(0, ta().selectionStart).split('\n').length; if (at !== line) amiss.push(s + ' -> line ' + at); };
    leads('int f(int a);\nenum { RED, GREEN };\nint f(int a) {\n  return a;\n}\nint g(void) { return ^f(GREEN); }', 3);
    leads('int f(int a);\nenum { RED, GREEN };\nint f(int a) {\n  return a;\n}\nint g(void) { return f(^GREEN); }', 2);
    leads('#define N 3\nstruct s {\n  int a;\n};\nint g(struct ^s *p) { return N; }', 2);
    leads('int g(void) {\n  return ^h();\n}\nstatic int h(void)\n{\n}', 4);
    verdict('Go to Definition finds functions, constants and types of C');
    goes(comment, 'a\n  <b>', 'a\n  // <b>');
    goes(wrap, 'a <b> c', 'a /* <b> */ c');
    verdict('comments of C are inserted');
    ta().value = '';
    type('');
    ctrl('w');
    await sleep(60);
    if (dialogs()) await answer("Don't Save");

    // --- the reference pane ---
    const refLines = n => Array.from({ length: n }, (x, i) => i % 5 ? '  (f ' + i + ')' : '(define (g' + i + ') "<b>")').join('\n');
    const refQ = s => q('.editor-surface.active ' + s);
    const refTop = () => { // the first whole line in view
      const y = refQ('.ref-scroll').getBoundingClientRect().top;
      return Array.from(refQ('.ref-lines').children).find(r => r.getBoundingClientRect().top >= y).textContent;
    };
    const refRow = s => Array.from(refQ('.ref-lines').children).find(r => r.textContent === s);
    q('button[data-cmd="new:scheme"]').click();
    await sleep(60);
    type(refLines(300));
    ta().setSelectionRange(0, 0);
    ta().scrollTop = 0;
    await sleep(300);
    await menu('view', 'reference');
    ok(refQ('.refpane') && refTop() === '(define (g0) "<b>")' && refRow('  (f 1)') && refQ('.ref-lines .tok-keyword') &&
       refQ('.ref-lines').children.length < 100 && d.activeElement === ta(), 'the reference pane shows the lines that were in view, in color');
    const refEdge = refQ('.refpane').getBoundingClientRect().bottom;
    ok(Math.abs(ta().getBoundingClientRect().top - refEdge) < 1 && Math.abs(refQ('.gutter').getBoundingClientRect().top - refEdge) < 1 &&
       ta().clientHeight > 90, 'above the text and its line numbers');
    const refLh = refQ('.ref-lines').firstChild.getBoundingClientRect().height;
    const refTo = async i => { refQ('.ref-scroll').scrollTop = i * refLh; await sleep(100); };
    const textAt = ta().scrollTop;
    await refTo(101);
    ok(refTop() === '  (f 101)' && ta().scrollTop === textAt, 'it scrolls by itself (' + refTop() + ')');
    const refNumber = s => Array.from(refQ('.ref-lines').children).indexOf(refRow(s)) + parseInt(refQ('.ref-numbers').textContent, 10);
    ok(refNumber('  (f 101)') === 102, 'with the right line numbers');
    type('new\n\nlines\n' + ta().value);
    await sleep(300);
    ok(refTop() === '  (f 101)' && refNumber('  (f 101)') === 105, 'lines added above do not move what it shows (' + refTop() + ')');
    type(ta().value.slice(5) + '\nmore\nat the end');
    await sleep(300);
    ok(refTop() === '  (f 101)' && refNumber('  (f 101)') === 103, 'nor lines removed above and added below in one go');
    type(ta().value.replace('es\n', 'es\n1\n2\n').replace('  (f 299)', ''));
    await sleep(300);
    ok(refTop() === '  (f 101)' && refNumber('  (f 101)') === 105, 'nor changes in several places at once (' + refTop() + ')');
    type(ta().value.replace('es\n1\n2\n', 'es\n'));
    await sleep(300);
    type(ta().value.replace('(f 102)', '(f "x&y")').replace('  (f 103)\n', ''));
    await sleep(300);
    ok(refRow('  (f "x&y")').nextSibling.textContent === '  (f 104)' && refRow('  (f "x&y")').querySelector('.tok-string'),
       'edits of the lines in view appear in it');
    const refSelect = (from, a, to, b) => {
      const range = d.createRange();
      const spot = (s, n) => {
        const walk = d.createTreeWalker(refRow(s), 4);
        let x;
        while ((x = walk.nextNode()) && n > x.length) n -= x.length;
        return [x, n];
      };
      range.setStart(...spot(from, a));
      range.setEnd(...spot(to, b));
      w.getSelection().removeAllRanges();
      w.getSelection().addRange(range);
    };
    const refCopied = () => { const e = new w.ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: new w.DataTransfer() }); refQ('.ref-lines').dispatchEvent(e); return e.defaultPrevented ? e.clipboardData.getData('text/plain') : null; };
    // Sked selects by itself there, unless the browser may show its popups
    const refAt = (s, col) => { // the point just right of that column
      const range = d.createRange(), walk = d.createTreeWalker(refRow(s), 4);
      let x;
      while ((x = walk.nextNode()) && col >= x.length) col -= x.length;
      range.setStart(x, col);
      range.setEnd(x, col + 1);
      const box = range.getBoundingClientRect();
      return { clientX: box.left + 1, clientY: box.top + box.height / 2 };
    };
    const refMouse = (el, name, at, o) => {
      const e = new w.MouseEvent(name, Object.assign({ bubbles: true, cancelable: true, button: 0, buttons: 1, detail: 1 }, at, o));
      el.dispatchEvent(e);
      return e;
    };
    const refPress = (s, col, o) => refMouse(refRow(s), 'mousedown', refAt(s, col), o);
    const refRelease = () => refMouse(refQ('.ref-scroll'), 'mouseup', { buttons: 0 });
    const refClip = Object.getOwnPropertyDescriptor(w.navigator, 'clipboard'), refWritten = [];
    Object.defineProperty(w.navigator, 'clipboard', { configurable: true, value: { writeText: async t => { refWritten.push(t); } } });
    const refCopy = () => { key(refQ('.ref-scroll'), 'c', { ctrlKey: true, code: 'KeyC' }); return refWritten.pop(); };
    const refBoxes = () => refQ('.ref-boxes').children.length;
    const refPressed = refPress('  (f 101)', 3);
    refMouse(w, 'mousemove', refAt('  (f 104)', 4));
    refRelease();
    ok(refPressed.defaultPrevented && w.getSelection().toString() === '' && refBoxes() === 3 && d.activeElement === refQ('.ref-scroll'),
       'text is selected without the browser, which would show its popups');
    ok(refCopy() === 'f 101)\n  (f "x&y")\n  (f', 'Ctrl+C copies it');
    const refBox1 = refQ('.ref-boxes').children[1].getBoundingClientRect(), refRow1 = refRow('  (f "x&y")').getBoundingClientRect();
    ok(Math.abs(refBox1.top - refRow1.top) < 1 && Math.abs(refBox1.height - refRow1.height) < 1 && Math.abs(refBox1.left - refRow1.left) < 1, 'and it is drawn where it is');
    await refTo(180);
    ok(!refBoxes() && refCopy() === 'f 101)\n  (f "x&y")\n  (f', 'also after scrolling it out of view');
    await refTo(101);
    const refHere = refTop();
    ok(refBoxes() === 3, 'and back');
    type('above\n' + ta().value);
    await sleep(300);
    ok(refCopy() === 'f 101)\n  (f "x&y")\n  (f', 'lines added above leave it selected');
    ok(refTop() === refHere, 'and in place (' + refHere + ', ' + refTop() + ')');
    type(ta().value.slice(6).replace('(f "x&y")', '(f  "x&y")'));
    await sleep(300);
    ok(!refBoxes() && refTop() === refHere, 'a change of the selected text does not (' + refBoxes() + ', ' + refTop() + ')');
    type(ta().value.replace('(f  "x&y")', '(f "x&y")'));
    await sleep(300);
    refPress('  (f 101)', 6, { detail: 2 });
    refRelease();
    const refWord = refCopy();
    refPress('  (f 101)', 6, { detail: 3 });
    refRelease();
    const refWhole = refCopy();
    refPress('  (f 104)', 3);
    refRelease();
    const refNone = !refBoxes() && d.activeElement === ta();
    refPress('  (f 101)', 2);
    refMouse(w, 'mousemove', refAt('  (f 101)', 4));
    refRelease();
    refPress('  (f 101)', 8, { shiftKey: true });
    refRelease();
    ok(refWord === '101' && refWhole === '  (f 101)\n' && refNone && refCopy() === '(f 101',
       'double and triple clicks select words and lines, a click nothing, Shift+click extends (' + [refWord, refWhole, refNone] + ')');
    ta().focus();
    if (!d.hasFocus()) ta().dispatchEvent(new w.FocusEvent('focus')); // the window is in the background
    ok(!refBoxes(), 'back in the text it is gone (' + refBoxes() + ', ' + d.hasFocus() + ')');
    if (refClip) Object.defineProperty(w.navigator, 'clipboard', refClip); else delete w.navigator.clipboard;
    await menu('view', 'selembell');
    ok(!refPress('  (f 101)', 3).defaultPrevented && !refBoxes(), 'with Selection Embellishment on, the browser selects');
    refRelease();
    refSelect('  (f 101)', 3, '  (f 104)', 4);
    ok(refCopied() === 'f 101)\n  (f "x&y")\n  (f', 'its text can be copied (' + refCopied() + ')');
    await refTo(180);
    ok(refCopied() === 'f 101)\n  (f "x&y")\n  (f', 'also after scrolling the selection out of view');
    await menu('view', 'selembell');
    w.getSelection().removeAllRanges();
    await refTo(200);
    const refText = ta().value;
    key(refQ('.ref-scroll'), 'Delete');
    ok(ta().value === refText && !q('.refpane [contenteditable]') && !q('.refpane textarea'), 'but not changed');
    const refLine = refRow(refTop()), refWant = refLine.textContent, refBox = refLine.getBoundingClientRect();
    refQ('.ref-numbers').dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true, clientY: refBox.top + refBox.height / 2 }));
    ok(ta().value.slice(ta().selectionStart).split('\n')[0] === refWant && d.activeElement === ta(), 'a double-click on a line number goes to that line');
    const refSize = refQ('.refpane').offsetHeight, refGrip = refQ('.ref-border').getBoundingClientRect().top + 2;
    const refDrag = (t, y) => refQ('.ref-border').dispatchEvent(new w.PointerEvent(t, { bubbles: true, button: 0, isPrimary: true, clientY: y }));
    refDrag('pointerdown', refGrip); refDrag('pointermove', refGrip + 40); refDrag('pointerup', refGrip + 40);
    ok(refQ('.refpane').offsetHeight === refSize + 40, 'its border can be dragged');
    refDrag('pointermove', refGrip);
    refDrag('pointerdown', refGrip + 40); refDrag('pointermove', 5000); refDrag('pointerup', 5000);
    ok(ta().getBoundingClientRect().height >= 99, 'but some of the text always remains');
    refDrag('pointerdown', refQ('.ref-border').getBoundingClientRect().top); refDrag('pointermove', refGrip); refDrag('pointerup', refGrip);
    const refSeen = refTop();
    ctrl('=');
    ctrl('=');
    await sleep(100);
    const refBigger = refTop();
    ctrl('-');
    ctrl('-');
    await sleep(100);
    ok(refBigger === refSeen && refTop() === refSeen, 'another font size shows the same lines (' + refSeen + ', ' + refBigger + ')');
    q('button[data-cmd="new:scheme"]').click();
    await sleep(60);
    ok(!refQ('.refpane'), 'another tab has none');
    ctrl('w');
    await sleep(60);
    ok(refTop() === refSeen, 'back in the tab it shows the same lines (' + refTop() + ')');
    await menu('view', 'reference');
    ok(!q('.refpane') && !q('.has-ref') && Math.abs(ta().getBoundingClientRect().top - q('#editors').getBoundingClientRect().top) < 1, 'the command closes it again');
    type('');
    await menu('view', 'reference');
    ok(refQ('.ref-lines').children.length === 1, 'it can show an empty text');
    refQ('.ref-close').click();
    ok(!q('.refpane'), 'and be closed by its button');
    ctrl('w');
    await sleep(60);
    if (dialogs()) await answer("Don't Save");

    // --- Auto Indent
    const enterKey = o => key(ta(), 'Enter', o).defaultPrevented;
    const typed = (s, o) => { // like the keyboard: what no handler takes, the browser inserts
      const e = new w.InputEvent('beforeinput', Object.assign({ data: s, inputType: 'insertText', bubbles: true, cancelable: true }, o));
      if (ta().dispatchEvent(e)) {
        ta().setRangeText(s, ta().selectionStart, ta().selectionEnd, 'end');
        ta().dispatchEvent(new w.InputEvent('input', { data: s, inputType: 'insertText', bubbles: true }));
      }
    };
    const inLang = async (id, text, pos) => {
      newTab(text);
      await pick('language', 'lang:' + id);
      const at = pos === undefined ? text.length : pos;
      ta().setSelectionRange(at, at);
    };
    await pick('indent', 'indent:2');
    await inLang('scheme', '(define (f x)');
    ok(enterKey() && ta().value === '(define (f x)\n  ', 'Enter indents in Scheme');
    typed('(if x');
    enterKey();
    typed('y');
    enterKey();
    ok(ta().value === '(define (f x)\n  (if x\n      y\n      ', 'and aligns the operands of if');
    enterKey();
    ok(ta().value.endsWith('y\n\n      '), 'an empty line keeps no blanks');
    typed(' ');
    ok(!key(ta(), 'Backspace').defaultPrevented, 'blanks typed on top are deleted one by one, by the browser');
    ctrl('z');
    ok(key(ta(), 'Backspace').defaultPrevented && ta().value.endsWith('y\n\n  '), 'Backspace goes back one level');
    ctrl('z');
    ok(ta().value.endsWith('y\n\n      '), 'undo brings the level back');
    ok(!enterKey({ shiftKey: true }) && !enterKey({ isComposing: true }), 'Shift+Enter and input methods are left alone');
    await inLang('scheme', '(a\n   (b))', 5);
    enterKey();
    ok(ta().value === '(a\n\n   (b))' && ta().selectionStart === 6, 'Enter before the text of a line moves it down as it is');
    await inLang('scheme', '(a b   c)', 4);
    enterKey();
    ok(ta().value === '(a b\n  c)' && ta().selectionStart === 7, 'in the middle no blanks are left in front of the rest');
    ta().setSelectionRange(1, 4);
    enterKey();
    ok(ta().value === '(\n \n  c)', 'a selection is replaced');
    await inLang('c', 'int f(int x) {');
    enterKey();
    typed('if (x) {');
    enterKey();
    typed('g();');
    enterKey();
    typed('}');
    enterKey();
    typed('return x;');
    enterKey();
    typed('}');
    ok(ta().value === 'int f(int x) {\n  if (x) {\n    g();\n  }\n  return x;\n}', 'a C function comes out right without any blanks typed');
    await inLang('python', 'def f(a):');
    enterKey();
    ok(ta().value === 'def f(a):\n' + ' '.repeat(2), 'Python: a line after : is indented');
    typed('return a');
    enterKey();
    ok(ta().value === 'def f(a):\n  return a\n', 'and one after return goes back');
    const pairAt = async (id, text, pos) => { // what Ctrl+] finds there
      await inLang(id, text, pos);
      key(ta(), ']', { ctrlKey: true, code: 'BracketRight' });
      return ta().selectionStart;
    };
    ok(await pairAt('python', 'f("""\n(" [\n""", r"(")', 1) === 20, 'brackets in long strings are no brackets');
    ok(await pairAt('scan11', "f('(', {- ) -} \\'(\")\"))", 1) === 22, 'nor those in characters and comments of Scan-11');
    // blocks without brackets
    const pyText = 'def f(a):\n  if a:\n    b\n  return [1]\n\nc';
    const blockPair = shift => key(ta(), ']', { ctrlKey: true, shiftKey: !!shift, code: 'BracketRight' });
    const blockPicked = () => ta().value.slice(ta().selectionStart, ta().selectionEnd);
    await inLang('python', pyText, 1);
    blockPair(true);
    ok(blockPicked() === pyText.slice(0, -3), 'Ctrl+Shift+] on def selects the function');
    await inLang('python', pyText, 17);
    blockPair(true);
    ok(blockPicked() === 'if a:\n    b', 'and behind a : its block');
    await inLang('python', pyText, 12);
    blockPair();
    const blockEnd = ta().selectionStart;
    blockPair();
    ok(blockEnd === 23 && ta().selectionStart === 12, 'Ctrl+] goes to the end of a block and back');
    await inLang('python', pyText, 23);
    blockPair();
    ok(ta().selectionStart === 12, 'from the end it goes to the start');
    await inLang('python', pyText, 7);
    blockPair();
    ok(ta().selectionStart === 5, 'brackets come first');
    ta().setSelectionRange(16, 17);
    dbl();
    ok(blockPicked() === 'if a:\n    b', 'a double-click on the : selects the block');
    await inLang('scan11', 'val f(x) =\n  do g(x)\n     case x of\n       1 -> 2\nval y = 1', 14);
    blockPair(true);
    ok(blockPicked() === 'do g(x)\n     case x of\n       1 -> 2', 'a Scan-11 block is selected from its first word');
    await inLang('python', pyText, ta().value.length);
    ta().setSelectionRange(30, 30);
    blockPair();
    ok(ta().selectionStart === 30, 'elsewhere there is nothing to go to');
    // converted TextMate grammars
    const spanAt = text => Array.from(ta().parentNode.querySelectorAll('pre code span')).filter(s => s.textContent === text).map(s => s.className).join(' ');
    await inLang('javascript', 'const f = () => {\n  return `a${b(1)}\nc`;\n};\nfunction g() {}\n', 0);
    await sleep(100);
    ok(/tok-keyword/.test(spanAt('return')) && /newdef/.test(spanAt('g')) && /tok-string/.test(spanAt('c')), 'JavaScript has colors, over several lines, too');
    ok(await (async () => { const at = ta().value.indexOf('{b('); ta().setSelectionRange(at, at); blockPair(); return ta().selectionStart; })() === ta().value.indexOf('}\nc'), 'and brackets in ${ }');
    await inLang('rust', 'fn f() {', 8);
    enterKey();
    ok(ta().value === 'fn f() {\n  ', 'Rust: Enter after { indents (' + JSON.stringify(ta().value) + ')');
    await inLang('cpp', 'auto s = R"x(\n)" (\n)x"; int i;', 0);
    await sleep(100);
    ok(/tok-keyword/.test(spanAt('int')) && /tok-string/.test(spanAt(')" (')), 'C++: raw strings end where they should');
    ok(['C++', 'Common Lisp', 'CSS', 'Go', 'Haskell', 'HTML', 'Markdown', 'Java', 'JavaScript', 'Rust', 'Standard ML'].every(n => qa('#new-list button').some(b => b.textContent === n)), 'New File offers all languages');
    // documents, and languages in others
    await inLang('html', '<div id="top">\n<script>\n  let a = 1;\n</script>\n<a href="#top">x</a>\n</div>\n', 25);
    await sleep(100);
    ok(/tok-keyword/.test(spanAt('let')) && /tok-keyword/.test(spanAt('div')), 'HTML has colors, and the script in it, too');
    ctrl(';');
    ok(ta().value.includes('\n  // let a'), 'Insert Line Comment in a script (' + JSON.stringify(ta().value.slice(20, 50)) + ')');
    key(w, ':', { ctrlKey: true, shiftKey: true });
    ta().setSelectionRange(ta().value.indexOf('let'), ta().value.indexOf(';') + 1);
    key(w, ';', { ctrlKey: true, altKey: true });
    ok(ta().value.includes('/* let a = 1; */'), 'Insert Block Comment, too');
    ta().setSelectionRange(ta().value.length - 1, ta().value.length - 1);
    key(w, ';', { ctrlKey: true, altKey: true });
    ok(ta().value.includes('<!--  -->'), 'and outside of it that of HTML');
    ta().setSelectionRange(0, 0);
    selPair();
    ok(ta().value.slice(ta().selectionStart, ta().selectionEnd).endsWith('</div>'), 'Ctrl+Shift+] selects an element');
    ta().setSelectionRange(ta().value.indexOf('#top') + 2, ta().value.indexOf('#top') + 2);
    ctrl('.');
    ok(ta().selectionStart === 9, 'Ctrl+. goes from #top to id="top" (' + ta().selectionStart + ')');
    await inLang('html', '  <ul>', 6);
    enterKey();
    typed('<');
    typed('/');
    typed('ul>');
    ok(ta().value === '  <ul>\n  </ul>', 'HTML: </ goes back to the start tag (' + JSON.stringify(ta().value) + ')');
    await inLang('markdown', 'See [this][My Ref] and **b**[^1].\n\n```js\nif (a) {\n```\n[my ref]: http://x\n[^1]: note', 13);
    await sleep(100);
    ok(/tok-keyword/.test(spanAt('if')) && /tok-markup-bold/.test(spanAt('**b**')), 'Markdown has colors, and the code in it, too');
    ctrl('.');
    ok(ta().value.slice(ta().selectionStart, ta().selectionEnd) === 'my ref', 'Ctrl+. goes to the address of a link');
    ta().setSelectionRange(ta().value.indexOf('^1') + 1, ta().value.indexOf('^1') + 1);
    ctrl('.');
    ok(ta().selectionStart === ta().value.lastIndexOf('^1'), 'and to a footnote');
    ta().setSelectionRange(ta().value.indexOf('{') + 1, ta().value.indexOf('{') + 1);
    enterKey();
    ok(ta().value.includes('{\n  \n```'), 'Enter in a code block follows its language');

    // --- View > Preview Pane ---
    {
      const shown = () => q('.editor-surface.active .preview iframe');
      const inside = s => shown().contentDocument.querySelector(s);
      const until = async f => { for (let n = 0; n < 60 && !f(); n++) await sleep(50); };
      const openPreview = async () => { await menu('view', 'preview'); await until(shown); };
      const readFile = w.Bridge.openByPath, openFileOld = w.Bridge.openFile, nativeOld = w.Bridge.isNative, inBrowser = w.Bridge.openInBrowser;
      const many = Array.from({ length: 80 }, (_, n) => 'Text ' + n + '.\n').join('\n');
      const source = '# Title\n\n**b** [x](http://127.0.0.1:9/) <img src="http://127.0.0.1:9/a.png" onerror="parent.PWN=1">\n\n```js\nlet a;\nlet b;\n```\n\n' + many;
      await inLang('markdown', source, source.indexOf('Text 50.'));
      await openPreview();
      ok(inside('h1').textContent === 'Title' && inside('strong') && inside('pre .tok-keyword, pre .tok-storage'), 'Preview shows what Markdown looks like');
      const pane = q('.editor-surface.active .refpane');
      ok(w.document.activeElement === ta() && ta().getBoundingClientRect().top >= pane.getBoundingClientRect().bottom - 1 &&
         Math.abs(pane.offsetHeight / q('.editor-surface.active').offsetHeight - 1 / 3) < 0.02, 'in a pane above the text, which keeps the keyboard');
      const para = Array.from(shown().contentDocument.querySelectorAll('p')).find(e => e.textContent === 'Text 50.');
      const paraTop = para.getBoundingClientRect().top;
      ok(paraTop >= 0 && paraTop < shown().offsetHeight, 'it opens at the paragraph of the caret (' + Math.round(paraTop) + ')');
      ok(!q('.editor-surface.active .preview-bar').hidden && !w.PWN, 'an image from the internet waits for a click, no script runs');
      inside('a').click();
      ok(shown() && q('#popup').textContent === 'http://127.0.0.1:9/', 'a link only tells where it goes');
      const keyIn = (k, opts) => shown().contentDocument.dispatchEvent(new (shown().contentWindow.KeyboardEvent)('keydown', Object.assign({ key: k, bubbles: true, cancelable: true }, opts)));
      const reload = () => q('.editor-surface.active .preview-reload');
      const paras = () => Array.from(shown().contentDocument.querySelectorAll('p'));
      const edit = (text, a, b) => { ta().setRangeText(text, a, b, 'end'); ta().dispatchEvent(new w.Event('input', { bubbles: true })); };
      let frameWas = shown();
      edit('New text.\n\nText 50', source.indexOf('Text 50'), source.indexOf('Text 50') + 7);
      ok(shown() === frameWas && !paras().some(e => e.textContent === 'New text.'), 'an edit is not shown at once');
      await until(() => shown() !== frameWas && qa('.editor-surface.active .preview iframe').length === 1);
      ok(paras().some(e => e.textContent === 'New text.') && qa('.editor-surface.active .preview iframe').length === 1 &&
         !reload().classList.contains('stale') && w.document.activeElement === ta(), 'but soon after, by itself');
      shown().contentDocument.getSelection().selectAllChildren(paras()[0]);
      frameWas = shown();
      ta().setSelectionRange(ta().value.length, ta().value.length);
      typed('The end');
      await sleep(900);
      ok(shown() === frameWas, 'not while something is selected in the preview');
      shown().contentDocument.getSelection().removeAllRanges();
      await until(() => shown() !== frameWas && qa('.editor-surface.active .preview iframe').length === 1);
      const endTop = paras().pop().getBoundingClientRect().top;
      ok(paras().pop().textContent.endsWith('The end') && endTop >= 0 && endTop < shown().offsetHeight, 'what was edited comes into view (' + Math.round(endTop) + ')');
      paras().find(e => e.textContent === 'Text 60.').dispatchEvent(new (shown().contentWindow.MouseEvent)('dblclick', { bubbles: true }));
      ok(shown() && ta().selectionStart === ta().value.indexOf('Text 60.'), 'a double-click goes to that line of the text');
      shown().contentWindow.focus();
      keyIn('Escape');
      ok(shown() && w.document.activeElement === ta(), 'Escape goes back to the text, the pane stays');
      keyIn('f', { ctrlKey: true });
      ok(shown() && q('#findbar').classList.contains('visible'), 'Find works while the pane is there');
      key(w, 'Escape');
      // scrolling both
      const syncButton = q('.editor-surface.active .preview-sync'), inner = () => shown().contentWindow;
      const lineAtTop = () => { const e = paras().find(x => x.getBoundingClientRect().top >= 0); return e ? Number(e.getAttribute('data-sked-line')) : -1; };
      const farDown = el => el.scrollTop / (el.scrollHeight - el.clientHeight);
      ok(syncButton.classList.contains('on') && syncButton.getAttribute('aria-pressed') === 'true', 'scroll sync is on at first');
      await sleep(350); // not while typing
      ta().scrollTop = ta().scrollHeight;
      await until(() => farDown(shown().contentDocument.scrollingElement) > 0.99);
      ok(farDown(shown().contentDocument.scrollingElement) > 0.99, 'the preview goes to the end with the text');
      ta().scrollTop = 0;
      await until(() => inner().scrollY === 0);
      ok(inner().scrollY === 0, 'and to the start');
      ta().scrollTop = (ta().scrollHeight - ta().clientHeight) / 2;
      await until(() => inner().scrollY > 0);
      await sleep(100);
      const midText = Math.round((ta().scrollTop + ta().clientHeight / 2) / parseFloat(w.getComputedStyle(ta()).lineHeight));
      ok(Math.abs(lineAtTop() - midText) < 8, 'the same lines are in view (' + lineAtTop() + ', ' + midText + ')');
      const textStays = ta().scrollTop;
      await sleep(150);
      ok(ta().scrollTop === textStays, 'the text is not pushed back');
      inner().scrollTo({ top: 1e6, behavior: 'instant' });
      await until(() => farDown(ta()) > 0.99);
      ok(farDown(ta()) > 0.99, 'scrolling the preview scrolls the text');
      const setWas = w.Bridge.setSetting, saved = [];
      w.Bridge.setSetting = function (k, v) { if (k === 'previewSync') saved.push(String(v)); return setWas.apply(this, arguments); };
      syncButton.click();
      const previewStays = inner().scrollY;
      ta().scrollTop = 0;
      await sleep(200);
      ok(!syncButton.classList.contains('on') && inner().scrollY === previewStays, 'switched off, each scrolls alone');
      syncButton.click();
      await until(() => inner().scrollY === 0);
      ok(inner().scrollY === 0 && syncButton.classList.contains('on'), 'switched on, the preview comes along at once');
      await sleep(400);
      ok(saved.pop() === 'true' && saved.includes('false'), 'the choice is saved (' + saved.join() + ')');
      w.Bridge.setSetting = setWas;
      const paneHeight = pane.offsetHeight, topWas = ta().scrollTop;
      await menu('view', 'reference');
      ok(!shown() && q('.editor-surface.active .ref-lines') && qa('.editor-surface.active .refpane').length === 1 &&
         q('.editor-surface.active .refpane').offsetHeight === paneHeight && Math.abs(ta().scrollTop - topWas) < 1, 'the reference pane takes its place');
      await openPreview();
      ok(shown() && !q('.editor-surface.active .ref-lines') && qa('.editor-surface.active .refpane').length === 1, 'and the preview that of the reference pane');
      const backslash = (shift, k) => key(ta(), k || (shift ? '|' : '\\'), { ctrlKey: true, shiftKey: shift, code: 'Backslash' });
      backslash(false);
      ok(!q('.editor-surface.active .preview') && q('.editor-surface.active .ref-lines'), 'Ctrl+\\ switches to the reference pane');
      backslash(false, '#'); // German keyboard
      ok(!q('.editor-surface.active .refpane'), 'and closes it');
      backslash(true);
      await until(shown);
      ok(shown(), 'Ctrl+Shift+\\ opens the preview');
      keyIn('|', { ctrlKey: true, shiftKey: true, code: 'Backslash' });
      ok(!q('.editor-surface.active .refpane'), 'and closes it, also from inside');
      await openPreview();
      await menu('view', 'preview');
      ok(!q('.editor-surface.active .refpane') && !q('.editor-surface.active.has-ref'), 'the same command closes it');

      const files = { 'C:\\p\\s.css': '@import "s.css"; h1 { color: rgb(1, 2, 3); }', 'C:\\p\\i.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"/>' };
      const page = '<!DOCTYPE html>\n<link rel="stylesheet" href="s.css"><h1>A</h1>\n<script>parent.PWN = 2</scr' + 'ipt>\n<img src="i.svg">';
      w.Bridge.openByPath = async p => files[p] ? { name: p, path: p, bytes: new TextEncoder().encode(files[p]), stamp: '1' } : null;
      w.Bridge.openFile = async () => ({ name: 'p.html', path: 'C:\\p\\p.html', bytes: new TextEncoder().encode(page), stamp: '1' });
      ctrl('o');
      await until(() => ta().value === page);
      await openPreview();
      await until(() => inside('img').naturalWidth);
      ok(shown().contentWindow.getComputedStyle(inside('h1')).color === 'rgb(1, 2, 3)' && inside('img').naturalWidth === 30, 'HTML has its styles and images from the files beside it');
      ok(!w.PWN && !inside('script') && q('.editor-surface.active .preview-bar').hidden, 'but no scripts');
      const reads = [], readWas = w.Bridge.openByPath;
      w.Bridge.openByPath = p => { reads.push(p); return readWas(p); };
      let before = shown();
      ta().setRangeText('<h1>B', ta().value.indexOf('<h1>A'), ta().value.indexOf('<h1>A') + 5, 'end');
      ta().dispatchEvent(new w.Event('input', { bubbles: true }));
      await until(() => shown() !== before && inside('h1').textContent === 'B');
      ok(inside('h1').textContent === 'B' && inside('img').naturalWidth === 30 && !reads.length, 'its files are not read again after each edit');
      before = shown();
      q('.editor-surface.active .preview-reload').click();
      await until(() => shown() !== before && inside('img').naturalWidth);
      ok(reads.includes('C:\\p\\i.svg') && reads.includes('C:\\p\\s.css') && inside('img').naturalWidth === 30, 'but by Reload');
      const asked = [];
      w.Bridge.isNative = () => true;
      w.Bridge.openInBrowser = async p => { asked.push(p); return 'gone'; };
      await menu('view', 'openinbrowser');
      ok(asked.join() === 'C:\\p\\p.html' && /does not exist any more/.test(q('#popup').textContent), 'Open in Browser is for the file');
      await pick('language', 'lang:plain');
      ok(!shown() && !q('.editor-surface.active .refpane'), 'the pane closes if the language has no preview');
      ctrl('n');
      q('#menubar .menu[data-menu=view] > button').click();
      ok(q('#menubar [data-cmd=preview]').disabled && q('#menubar [data-cmd=openinbrowser]').disabled, 'plain text has none of this');
      key(w, 'Escape');
      // undo leaves the text and the preview where the change was
      w.Bridge.openFile = async () => ({ name: 'undo.md', path: 'C:\\p\\undo.md', bytes: new TextEncoder().encode(many), stamp: '1' });
      ctrl('o');
      await sleep(60);
      await openPreview();
      const far = ta().value.indexOf('Text 60.');
      ta().setSelectionRange(far, far + 4);
      key(ta(), 'x');
      let drawn = shown();
      const redrawn = () => shown() !== drawn && qa('.editor-surface.active .preview iframe').length === 1;
      edit('Word', far, far + 4);
      await until(redrawn);
      drawn = shown();
      ctrl('z');
      ok(ta().value === many && ta().selectionStart === far && ta().selectionEnd === far + 4, 'undo selects what was selected before the first edit');
      await until(redrawn);
      const undone = paras().find(e => e.textContent === 'Text 60.').getBoundingClientRect();
      ok(undone.top >= 0 && undone.bottom <= shown().clientHeight, 'and the preview shows it, not the start');
      ctrl('y');
      ok(ta().selectionStart === far + 4 && ta().value.includes('Word 60.'), 'redo goes there, too');
      ctrl('z');
      ta().setSelectionRange(0, 0);
      key(ta(), 'ArrowUp');
      edit('Phrase', far, far + 4); // by something that is not known
      ctrl('z');
      ok(ta().selectionStart === far + 4, 'without a known selection the caret goes to the change');
      await menu('view', 'preview');
      // Auto Preview
      let given = null;
      w.Bridge.openFile = async () => given;
      const openNamed = async (name, text) => {
        given = { name: name, path: 'C:\\p\\' + name, bytes: new TextEncoder().encode(text), stamp: '1' };
        ctrl('o');
        await sleep(60);
      };
      const hasPane = () => !!q('.editor-surface.active .refpane');
      const longText = Array.from({ length: 90 }, (_, i) => 'Row ' + i).join('\n\n');
      await openNamed('off.md', longText);
      ok(!hasPane(), 'Auto Preview is off at first');
      await menu('view', 'autopreview');
      await sleep(400);
      ok((await api('config')).settings.autoPreview === 'true' && !hasPane(), 'switched on, it is saved, and is for documents opened from now on');
      await openNamed('auto.md', longText);
      await until(shown);
      ok(shown() && w.document.activeElement === ta() && ta().scrollTop === 0, 'a Markdown document opens with its preview, the keyboard in the text');
      ctrl('\\'); // a pane that has been closed or switched stays so
      ctrl('\\');
      qa('.tab').find(t => /off\.md/.test(t.textContent)).click();
      await sleep(60);
      ok(!hasPane(), 'other tabs stay as they are');
      qa('.tab').find(t => /auto\.md/.test(t.textContent)).click();
      await sleep(60);
      ok(!hasPane(), 'a closed preview stays closed');
      await openNamed('auto.html', '<p>Hello</p>');
      await until(shown);
      ok(shown(), 'so does an HTML document');
      await openNamed('auto.c', 'int x;');
      ok(!hasPane(), 'but no other');
      await pick('language', 'lang:markdown');
      ctrl('n');
      await pick('language', 'lang:markdown');
      await sleep(60);
      ok(!hasPane(), 'nor a new one');
      { // several at once: the one in front, the others when looked at
        const e = new w.Event('drop', { bubbles: true, cancelable: true });
        e.dataTransfer = { files: ['m1.md', 'm2.md'].map(n => new w.File(['# ' + n], n)), types: ['Files'] };
        w.dispatchEvent(e);
        await until(shown);
        ok(shown() && qa('.preview').length === 2, 'of several opened together the one in front has a preview');
        qa('.tab').find(t => /m1\.md/.test(t.textContent)).click();
        await until(shown);
        ok(shown(), 'the others get it when they are looked at');
      }
      await menu('view', 'autopreview');
      await sleep(100);
      ok((await api('config')).settings.autoPreview === 'false', 'and off again');
      Object.assign(w.Bridge, { openByPath: readFile, openFile: openFileOld, isNative: nativeOld, openInBrowser: inBrowser });
    }
    await inLang('scan11', 'val f(x) =\n  do g(x)');
    enterKey();
    ok(ta().value.endsWith('g(x)\n     '), 'Scan-11: a line starts below the first of its block');
    await inLang('python', 'def one():\n  pass\n\none()', 20);
    ctrl('.');
    ok(ta().selectionStart === 4, 'Go to Definition finds a Python function');
    await inLang('plain', '  (a');
    ok(!enterKey(), 'nothing changes in Plain Text');
    await pick('indent', 'autoindent');
    await inLang('c', 'f() {\n    ');
    typed('}');
    ok(!enterKey() && !key(ta(), 'Backspace').defaultPrevented && ta().value === 'f() {\n    }', 'switched off, the keys work as in any text field');
    await sleep(100);
    const indentOff = (await api('config')).settings.autoIndent;
    q('#st-indent').click();
    await sleep(50);
    const indentItem = q('.menu.open [data-cmd=autoindent]') || q('[data-cmd=autoindent]');
    ok(indentOff === 'false' && indentItem && !indentItem.classList.contains('check'), 'the switch is saved and shown');
    key(w, 'Escape');
    await pick('indent', 'autoindent');
    await inLang('c', 'f() {');
    ok(enterKey() && ta().value === 'f() {\n  ', 'and on again');

    // --- Edit > Insert Character ---
    {
      const panel = () => q('#characters'), alt = { altKey: true };
      const press = (k, o) => key(d.activeElement, k, Object.assign({ code: 'Key' + k.toUpperCase() }, o));
      const cell = k => q('#characters [data-key="' + k + '"]');
      const state = () => ta().value.slice(0, ta().selectionStart) + '<' + ta().value.slice(ta().selectionStart, ta().selectionEnd) + '>' + ta().value.slice(ta().selectionEnd);
      ctrl('n');
      typed('ab');
      ta().setSelectionRange(1, 1);
      ok(press('v', alt).defaultPrevented && panel() && w.document.activeElement === ta(), 'Alt+V opens the characters, the keyboard stays in the text');
      ok(press('m', alt).defaultPrevented && !panel() && state() === 'a\u2014<>b', 'Alt+M inserts an em dash');
      press('v', alt);
      press('M', { shiftKey: true });
      ok(state() === 'a\u2014\u2014<>b', 'as do M and Shift+M');
      press('v', alt);
      ok(cell('m').classList.contains('current') && /^U\+2014 .*em dash/.test(q('#characters .info').textContent), 'the last one is chosen, its name below');
      key(ta(), 'ArrowRight', alt);
      key(ta(), 'Enter', alt);
      ok(state() === 'a\u2014\u2014\u2013<>b' && !panel(), 'arrows and Enter work, too, with Alt');
      ctrl('z');
      ok(ta().value === 'a\u2014\u2014b', 'each is one undo step');
      ta().setSelectionRange(0, 1);
      press('v', alt);
      press("'", { code: 'Quote' });
      ok(state() === '\u201C<a>\u201D\u2014\u2014b', 'a pair goes around the selection');
      ctrl('z');
      ok(ta().value === 'a\u2014\u2014b', 'and one undo removes it');
      ta().setSelectionRange(4, 4);
      press('v', alt);
      press('q');
      ok(state() === 'a\u2014\u2014b\u2018<>\u2019', 'without one the caret goes between them');
      press('v', alt);
      press('v', Object.assign({ repeat: true }, alt));
      ok(panel(), 'holding Alt+V does not close it');
      press('v', alt);
      ok(!panel(), 'V closes it');
      press('v', alt);
      ok(key(ta(), 'ArrowLeft', alt).defaultPrevented && press('d', alt).defaultPrevented, 'the browser does not get Alt+Left and Alt+D');
      const textWas = ta().value;
      press('v', alt);
      press('h');
      ok(panel() && ta().value === textWas, 'a key without a character does nothing');
      key(ta(), 'Escape');
      ok(!panel() && ta().value === textWas, 'Esc closes it');
      await menu('edit', 'insertchar');
      cell('x').dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
      ok(panel() && ta().value.includes('\u00D7'), 'Ctrl+click inserts and keeps it open');
      cell('c').click();
      ok(!panel() && ta().value.includes('\u00D7\u00A9'), 'a click closes it');
      press('v', alt);
      q('#statusbar').click();
      ok(!panel(), 'so does a click elsewhere');
      ctrl('f');
      q('#find-text').value = '';
      press('v', alt);
      press('m');
      ok(q('#find-text').value === '\u2014' && w.document.activeElement === q('#find-text'), 'it works in the find bar');
      key(q('#find-text'), 'Escape');
      await api('characters', JSON.stringify(['# mine', 'h = \u2665', 'nonsense', '', 'j = U+200B (none)']));
      ta().focus();
      const panelSays = async re => { for (let i = 0; i < 40 && !(panel() && re.test(panel().textContent)); i++) await sleep(50); }; // the config is fetched
      press('v', alt);
      await panelSays(/not understood/);
      ok(qa('#characters button').length === 2 && qa('#characters .row').length === 2 && cell('j').textContent === 'noneJ' &&
         /1 line in \[characters\] not understood/.test(panel().textContent), 'the config file is read again: ' + panel().textContent);
      press('h');
      ok(ta().value.includes('\u2665'), 'and its characters are inserted');
      await api('characters', '[]');
      press('v', alt);
      await panelSays(/is empty/);
      ok(panel() && /is empty/.test(panel().textContent), 'an empty section says so');
      key(ta(), 'Escape');
      await api('characters', JSON.stringify(w.Characters.DEFAULTS));
    }

    // --- Auto Preview for documents that come back ---
    await menu('view', 'autopreview');
    await sleep(1500); // this window saves its own unsaved documents first
    await api('recovery', JSON.stringify(['# One', '# Two'].map((t, i) => ({ title: 'back' + i + '.md', path: null, text: t, encoding: 'UTF-8', eol: 'LF' }))));
    w = await env.launch();
    d = w.document;
    for (let i = 0; i < 40 && !q('.editor-surface.active .preview iframe'); i++) await sleep(50);
    ok(q('.editor-surface.active .preview iframe') && qa('.preview').length === 1, 'documents of the last session get their preview, too, when they are in front');
    await menu('view', 'autopreview');
    await sleep(400);

    // --- files changed by other programs (a disk that exists only here) ---
    await api('recovery', '');
    w = await env.launch();
    d = w.document;
    const disk = {}, bytes = s => new w.TextEncoder().encode(s);
    let clock = 0;
    const put = (name, text) => { disk[name] = { text: text, stamp: 's' + ++clock }; };
    w.realBridge = Object.assign({}, w.Bridge);
    w.Bridge.fileStamp = async p => disk[p] ? disk[p].stamp : '';
    w.Bridge.openByPath = async p => disk[p] ? { name: p, path: p, bytes: disk[p].raw || bytes(disk[p].text), stamp: disk[p].stamp } : null;
    w.Bridge.recentTouch = async () => null;
    w.Bridge.recentFiles = async () => Object.keys(disk);
    w.Bridge.openFile = async () => w.Bridge.openByPath(w.nextFile);
    w.Bridge.saveFile = async (n, b, p) => { p = p || w.nextSave; if (!p) return null; put(p, new w.TextDecoder().decode(b)); disk[p].raw = new w.Uint8Array(b); return { path: p, name: p, stamp: disk[p].stamp }; };
    const openIt = async p => { w.nextFile = p; ctrl('o'); await sleep(40); };
    const activate = async () => { w.dispatchEvent(new w.Event('focus')); await sleep(60); };
    const answer = async s => { button(s).click(); await sleep(60); };
    const tabNamed = s => qa('.tab').find(t => t.querySelector('.title').textContent.indexOf(s) === 0);
    const show = async s => { tabNamed(s).click(); await sleep(20); };
    const unsaved = s => !!tabNamed(s).querySelector('.dirty');
    put('a.txt', 'one two three'); put('b.txt', 'bee'); put('c.txt', 'sea'); put('d.txt', 'dee');
    for (const p in disk) await openIt(p);
    await activate();
    ok(qa('.tab').length === 4 && !dialogs(), 'activating the window asks nothing if no file changed');
    put('b.txt', 'bee');
    await activate();
    ok(!dialogs(), 'nor if a file was written again with the same content');

    await show('a.txt');
    ta().setSelectionRange(8, 13);
    put('a.txt', 'zero one two three');
    await activate();
    ok(dialogs() === 1 && /"a.txt" was changed on disk\./.test(q('.sked-dialog').textContent), 'it asks about a changed file');
    await activate();
    ok(dialogs() === 1, 'only once');
    await answer('Reload');
    ok(ta().value === 'zero one two three' && !unsaved('a.txt') && !dialogs(), 'Reload shows the new content');
    ok(ta().value.slice(ta().selectionStart, ta().selectionEnd) === 'three', 'the selection stays at its text');
    ctrl('z');
    ok(ta().value === 'one two three' && unsaved('a.txt'), 'undo brings the old text back');
    ctrl('y');
    ok(!unsaved('a.txt'), 'and redo the new one');

    type('mine');
    put('a.txt', 'theirs');
    await activate();
    ok(/unsaved changes here/.test(q('.sked-dialog').textContent) && d.activeElement === button('Keep Mine'),
       'with unsaved changes it suggests to keep them');
    key(d.activeElement, 'Escape');
    await sleep(60);
    ok(!dialogs() && ta().value === 'mine', 'Escape decides nothing');
    await activate();
    ok(dialogs() === 1, 'so it asks again next time');
    await answer('Keep Mine');
    await activate();
    ok(ta().value === 'mine' && unsaved('a.txt') && !dialogs(), 'Keep Mine keeps the text as unsaved work and is final');
    ctrl('s');
    await sleep(60);
    await activate();
    ok(disk['a.txt'].text === 'mine' && !unsaved('a.txt') && !dialogs(), 'saving is no change by another program');

    // --- right-click a tab: Show in Folder ---
    const shownIn = [], isNative = w.Bridge.isNative;
    let folderSays = 'ok';
    w.Bridge.isNative = () => true;
    w.Bridge.showInFolder = async p => { shownIn.push(p); return folderSays; };
    context(tabNamed('b.txt'));
    await choose('Show in Folder');
    ok(shownIn.join() === 'b.txt' && q('#popup').hidden, 'Show in Folder is for the tab that was clicked');
    folderSays = 'gone';
    context(tabNamed('b.txt'));
    await choose('Show in Folder');
    ok(/b.txt does not exist any more/.test(q('#popup').textContent) && !q('#popup').hidden, 'and tells if the file is gone');
    ctrl('n');
    context(q('.tab.active'));
    ok(items().pop() === 'Show in Folder-', 'it is disabled in a tab without a file');
    key(w, 'Escape');
    ctrl('w');
    await sleep(40);
    w.Bridge.isNative = isNative;
    await show('a.txt');

    // --- File > Reopen with Encoding ---
    const putRaw = (name, list) => { put(name, ''); disk[name].raw = new w.Uint8Array(list); };
    const enc = () => q('#st-enc').textContent;
    const chooseEnc = async s => { q('.encodings select').value = s; q('.encodings select').dispatchEvent(new w.Event('change')); await sleep(10); };
    const reopenAs = async s => { await menu('file', 'reopenencoding'); await sleep(60); await chooseEnc(s); await answer('Reopen'); };
    const hello = [0xCF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2]; // Cyrillic, Windows-1251
    putRaw('enc.txt', [0x61, 0x0D, 0x0A].concat(hello));
    await openIt('enc.txt');
    const wrongly = ta().value + enc();
    type(ta().value + '!');
    await menu('file', 'reopenencoding');
    await sleep(60);
    ok(/unsaved changes will be lost/.test(q('.sked-dialog').textContent) && q('.encodings select').value === 'Windows-1252' &&
       d.activeElement === q('.encodings select') && q('.sked-dialog-ok').textContent === 'Cancel', 'it asks for the encoding and warns about unsaved changes');
    await chooseEnc('Windows-1251');
    const sampled = q('.encodings pre').textContent;
    await chooseEnc('UTF-8');
    ok(sampled === '\u041F\u0440\u0438\u0432\u0435\u0442' && button('Reopen').disabled && /not valid UTF-8/.test(q('.encodings pre').textContent),
       'the preview shows the telling lines, or that the file is not valid in this encoding');
    key(d.activeElement, 'Escape');
    await sleep(60);
    ok(unsaved('enc.txt') && enc() === 'Windows-1252', 'Escape changes nothing');
    await reopenAs('Windows-1251');
    ok(/Windows-1252$/.test(wrongly) && ta().value === 'a\n\u041F\u0440\u0438\u0432\u0435\u0442' && enc() === 'Windows-1251' && !unsaved('enc.txt'), 'the file is shown in the chosen encoding');
    ctrl('z');
    ok(/Nothing to undo/.test(q('#popup').textContent) && !unsaved('enc.txt'), 'there is nothing to undo');
    type(ta().value + '\u0416');
    ctrl('s');
    await sleep(60);
    ok(Array.from(disk['enc.txt'].raw).join() === [0x61, 0x0D, 0x0A].concat(hello, 0xC6).join() && !unsaved('enc.txt'), 'it is saved in this encoding');
    putRaw('enc.txt', hello);
    await activate();
    await answer('Reload');
    ok(ta().value === '\u041F\u0440\u0438\u0432\u0435\u0442' && enc() === 'Windows-1251', 'a reload keeps the encoding');
    await menu('file', 'revert');
    await answer('Revert');
    ok(ta().value === '\u041F\u0440\u0438\u0432\u0435\u0442' && enc() === 'Windows-1251' && !unsaved('enc.txt'), 'and so does Revert');
    await pick('encoding', 'enc:UTF-8');
    const asUtf8 = enc() + unsaved('enc.txt');
    await pick('encoding', 'enc:Windows-1251');
    ok(asUtf8 === 'UTF-8true' && !unsaved('enc.txt'), 'the status bar can change it for saving, and back');
    type('\u4E2D');
    await pick('encoding', 'enc:UTF-8');
    await pick('encoding', 'enc:Windows-1251');
    ok(/Windows-1251 cannot store/.test(q('#st-msg').textContent), 'it tells if the encoding cannot store the text');
    type('x');
    disk['enc.txt'] = { text: '\u0416', stamp: 'utf8' };
    await activate();
    await answer('Reload');
    ok(ta().value === '\u0416' && enc() === 'UTF-8', 'a file converted to UTF-8 by another program is noticed');
    putRaw('enc.txt', [0x16, 0x04, 0x0A, 0x00]);
    await activate();
    await answer('Reload');
    await reopenAs('UTF-16 LE');
    ok(ta().value === '\u0416\n' && enc() === 'UTF-16 LE', 'UTF-16 without a byte order mark can be read');
    ctrl('s');
    await sleep(60);
    ok(Array.from(disk['enc.txt'].raw).join() === '22,4,10,0', 'and is saved without one');
    const every = Array.from({ length: 256 }, (_, i) => i).filter(i => i !== 13), harmed = [];
    await menu('file', 'reopenencoding');
    await sleep(60);
    const pages = Array.from(q('.encodings select').options).map(o => o.value).filter(s => !/^UTF/.test(s));
    await answer('Cancel');
    for (const s of pages) {
      putRaw('enc.txt', every);
      await activate();
      if (dialogs()) await answer('Reload');
      await reopenAs(s);
      const chars = new Set(ta().value).size;
      ctrl('s');
      await sleep(40);
      if (enc() !== s || chars !== 255 || Array.from(disk['enc.txt'].raw).join() !== every.join()) harmed.push(s + ' ' + enc() + ' ' + chars);
    }
    ok(pages.length === 10 && !harmed.length, 'every byte survives opening and saving in each of them ' + harmed.join('; '));
    ctrl('w');
    await sleep(40);
    ctrl('n');
    q('.menu[data-menu=file] > button').click();
    await sleep(100);
    ok(q('.menu[data-menu=file] [data-cmd=reopenencoding]').disabled, 'it is disabled in a tab without a file');
    key(w, 'Escape');
    ctrl('w');
    await sleep(40);
    await show('a.txt');

    // --- saving a file that another program has changed ---
    const saveIt = async () => { ctrl('s'); ctrl('s'); await sleep(60); };
    type('mine 2');
    put('a.txt', 'theirs 2');
    await saveIt();
    ok(dialogs() === 1 && /changed on disk by another program/.test(q('.sked-dialog').textContent) && d.activeElement === button('Cancel') &&
       disk['a.txt'].text === 'theirs 2', 'saving asks before it replaces the changes of another program');
    key(d.activeElement, 'Escape');
    await sleep(60);
    ok(disk['a.txt'].text === 'theirs 2' && ta().value === 'mine 2' && unsaved('a.txt'), 'Cancel saves nothing');
    await saveIt();
    await answer('Reload');
    const theirs = ta().value;
    ctrl('z');
    ok(theirs === 'theirs 2' && ta().value === 'mine 2' && unsaved('a.txt') && disk['a.txt'].text === 'theirs 2', 'Reload shows them, undo brings the own text back');
    await saveIt();
    ok(!dialogs() && disk['a.txt'].text === 'mine 2', 'once seen, they can be replaced');
    type('mine 3');
    put('a.txt', 'theirs 3');
    await saveIt();
    await answer('Replace');
    ok(!dialogs() && disk['a.txt'].text === 'mine 3' && !unsaved('a.txt'), 'Replace saves');
    type('mine 4');
    put('a.txt', 'mine 3');
    await saveIt();
    ok(!dialogs() && disk['a.txt'].text === 'mine 4', 'the same content written again is no change');
    type('mine 5');
    put('a.txt', 'theirs 5');
    w.nextSave = 'other.txt';
    await saveIt();
    await answer('Save As…');
    ok(disk['a.txt'].text === 'theirs 5' && disk['other.txt'].text === 'mine 5' && tabNamed('other.txt') && !tabNamed('a.txt'), 'Save As keeps both');
    w.nextSave = 'a.txt'; // back to its name, in the same place
    key(w, 'S', { ctrlKey: true, shiftKey: true });
    await sleep(60);
    delete disk['other.txt'];
    type('mine');
    delete disk['a.txt'];
    await saveIt();
    ok(!dialogs() && disk['a.txt'].text === 'mine' && /created again/.test(q('#st-msg').textContent), 'a deleted file is written again');
    await activate();
    ok(!dialogs(), 'and nothing asks about it afterwards');
    // --- dropped files ---
    const dropFiles = async files => {
      const e = new w.Event('drop', { bubbles: true, cancelable: true });
      e.dataTransfer = { files: files };
      d.body.dispatchEvent(e);
      await sleep(80);
    };
    const wereOpen = qa('.tab').length;
    await dropFiles([new w.File(['one'], 'drop1.txt'), new w.File(['two'], 'drop2.txt'), { name: 'folder', arrayBuffer: async () => { throw new Error('no file'); } }]);
    ok(qa('.tab').length === wereOpen + 2 && ta().value === 'two' && !unsaved('drop1.txt') && /Opened 2 files|Could not open/.test(q('#st-msg').textContent) &&
       /Could not open folder/.test(q('#popup').textContent), 'all dropped files open, and it tells what does not');
    ctrl('w'); await sleep(30); ctrl('w'); await sleep(30);
    { // files with a path: from the native app
      put('dropped.txt', 'here');
      const enteredWas = w.Bridge.dragEntered, touchWas = w.Bridge.recentTouch, touched = [];
      let entered = 0;
      w.Bridge.dragEntered = async () => { entered++; };
      w.Bridge.recentTouch = async p => { touched.push(p); return null; };
      const drag = (types, from) => {
        const e = new w.Event('dragenter', { bubbles: true, cancelable: true });
        e.dataTransfer = { types: types };
        e.relatedTarget = from || null;
        d.body.dispatchEvent(e);
      };
      drag(['text/plain']); drag(['Files'], d.body);
      ok(entered === 0, 'dragged text, or a drag within the page, does not concern the native app');
      drag(['Files']);
      ok(entered === 1, 'files that come from outside do');
      w.skedDropped(['dropped.txt', 'no such folder']);
      await sleep(80);
      ok(qa('.tab').length === wereOpen + 1 && ta().value === 'here' && touched.join() === 'dropped.txt' &&
         /Could not open no such folder/.test(q('#popup').textContent), 'a file with a path opens and is in Open Recent');
      ta().value = 'changed'; ta().dispatchEvent(new w.Event('input', { bubbles: true }));
      ctrl('s'); await sleep(80);
      ok(disk['dropped.txt'].text === 'changed' && !unsaved('dropped.txt'), 'it is saved without asking for a name');
      await show('a.txt');
      w.skedDropped(['dropped.txt']);
      await sleep(80);
      ok(qa('.tab').length === wereOpen + 1 && ta().value === 'changed' && /Switched to/.test(q('#st-msg').textContent), 'dropped again, its tab is shown');
      ctrl('w'); await sleep(30);
      w.Bridge.dragEntered = enteredWas;
      w.Bridge.recentTouch = touchWas;
    }
    { // files with a handle: from the browser
      const own = { save: w.Bridge.saveFile, stamp: w.Bridge.fileStamp }, real = w.realBridge;
      const file = { text: 'handle', time: 1, allowed: true };
      const makeHandle = () => ({ kind: 'file', name: 'h.txt', file: file,
        getFile: async () => { const f = new w.File([file.text], 'h.txt', { lastModified: file.time }); return f; },
        isSameEntry: async h => h.file === file,
        createWritable: async () => {
          if (!file.allowed) throw new w.DOMException('no', 'NotAllowedError');
          let text = '';
          return { write: async b => { text += new w.TextDecoder().decode(b); }, close: async () => { file.text = text; file.time++; } };
        } });
      w.Bridge.saveFile = real.saveFile; w.Bridge.fileStamp = real.fileStamp;
      const dropHandle = async () => {
        const e = new w.Event('drop', { bubbles: true, cancelable: true });
        e.dataTransfer = { files: [new w.File([file.text], 'h.txt')], items: [{ kind: 'file', getAsFileSystemHandle: async () => makeHandle() }] };
        d.body.dispatchEvent(e);
        await sleep(80);
      };
      const typeOver = s => { ta().value = s; ta().dispatchEvent(new w.Event('input', { bubbles: true })); };
      await dropHandle();
      ok(ta().value === 'handle' && qa('.tab').length === wereOpen + 1, 'a file with a handle opens');
      typeOver('new'); ctrl('s'); await sleep(80);
      ok(file.text === 'new' && !unsaved('h.txt') && !dialogs(), 'and is saved to its place');
      await dropHandle();
      ok(qa('.tab').length === wereOpen + 1, 'dropped again, its tab is shown, too');
      file.text = 'theirs'; file.time = 99;
      typeOver('mine'); ctrl('s'); await sleep(80);
      ok(dialogs() === 1 && file.text === 'theirs', 'saving asks before it replaces the changes of another program there, too');
      button('Replace').click(); await sleep(80);
      ok(file.text === 'mine' && !unsaved('h.txt'), 'Replace saves');
      ctrl('w'); await sleep(30);
      w.Bridge.saveFile = own.save; w.Bridge.fileStamp = own.stamp;
    }
    { // --- binary and large files ---
      const touchWas = w.Bridge.recentTouch, maxWas = w.Bridge.maxFile, touched = [], real = w.realBridge;
      w.Bridge.recentTouch = async p => { touched.push(p); return null; };
      const count = () => qa('.tab').length - wereOpen;
      const raw = (name, bytes) => { disk[name] = { raw: new w.Uint8Array(bytes), stamp: '1' }; };
      const openIt = async name => { w.nextFile = name; ctrl('o'); await sleep(80); };
      const says = () => q('.sked-dialog').textContent;
      const answer = async label => { button(label).click(); await sleep(80); };
      raw('tool.exe', [77, 90, 144, 0, 3, 0, 0, 0, 255, 255]);
      await openIt('tool.exe');
      ok(dialogs() === 1 && /"tool\.exe" does not look like a text file/.test(says()) && d.activeElement === button('Cancel'), 'Sked asks before it opens a binary file');
      await answer('Cancel');
      ok(!count() && !touched.length, 'Cancel does not open it, and it is not in Open Recent');
      await openIt('tool.exe');
      await answer('Open Anyway');
      ok(count() === 1 && ta().value.length === 10 && touched.join() === 'tool.exe', 'Open Anyway does');
      await openIt('tool.exe');
      ok(!dialogs() && count() === 1, 'while it is open there is no question');
      ctrl('w'); await sleep(30);
      raw('noise.bin', Array.from({ length: 300 }, (_, i) => 1 + i * 7 % 255));
      await openIt('noise.bin');
      ok(dialogs() === 1, 'control characters make a binary file, too');
      await answer('Cancel');
      const texts = { 'bom16.txt': [255, 254, 65, 0, 10, 0, 66, 0], 'be16.txt': [254, 255, 0, 65, 0, 10], 'latin.txt': [228, 246, 252, 10, 223],
                      'esc.log': [27, 91, 49, 109, 65, 27, 91, 109, 12, 7, 8, 9, 10, 26], 'empty.txt': [] };
      for (const name of Object.keys(texts)) { raw(name, texts[name]); await openIt(name); if (dialogs()) break; }
      ok(!dialogs() && count() === 5, 'UTF-16 with its mark, other encodings, escape sequences and an empty file are text');
      for (let i = 0; i < 5; i++) { ctrl('w'); await sleep(30); }

      const reads = []; // a file that says it is large; only its start is read before the answer
      const large = (name, size) => ({ name: name, size: size, arrayBuffer: async () => { reads.push(name); return new w.Uint8Array([97, 98, 99]).buffer; },
        slice: (a, b) => ({ arrayBuffer: async () => { reads.push(a + '-' + b); return new w.Uint8Array([97, 98]).buffer; } }) });
      await dropFiles([large('big.log', 10485761)]);
      ok(dialogs() === 1 && /"big\.log" is a large file \(10\.0 MB\)\./.test(says()) && reads.join() === '0-65536', 'it asks before it reads a large file (' + reads.join() + ')');
      await answer('Cancel');
      ok(!count() && reads.length === 1, 'and does not read it if the answer is no');
      await dropFiles([large('big.log', 10485761)]);
      await answer('Open Anyway');
      ok(count() === 1 && ta().value === 'abc', 'otherwise all of it opens');
      ctrl('w'); await sleep(30);
      await dropFiles([large('small.log', 10485760)]);
      ok(!dialogs() && count() === 1, 'up to 10 MB it does not ask');
      ctrl('w'); await sleep(30);

      const mixed = [new w.File(['one'], 'm1.txt'), new w.File([new w.Uint8Array([0, 1, 2])], 'm2.bin'), large('m3.log', 3221225472), new w.File(['four'], 'm4.txt')];
      w.Bridge.maxFile = () => 4294967296;
      await dropFiles(mixed);
      ok(dialogs() === 1 && /m2\.bin — not a text file\nm3\.log — 3\.0 GB/.test(says()) && !/m1|m4/.test(says()), 'of several files it asks about the doubtful ones, once');
      await answer('Skip These');
      ok(!dialogs() && count() === 2 && ta().value === 'four', 'the others open in any case');
      ctrl('w'); await sleep(30); ctrl('w'); await sleep(30);
      w.Bridge.maxFile = () => 47185920;
      await dropFiles([mixed[2], mixed[0]]);
      ok(dialogs() === 1 && /Too large for Sked.*45 MB/.test(says()) && qa('.sked-dialog-buttons button').length === 1, 'a file that Sked cannot read gets no such offer');
      await answer('OK');
      ok(!dialogs() && count() === 1 && ta().value === 'one', 'and the rest opens');
      ctrl('w'); await sleep(30);
      w.Bridge.maxFile = maxWas;

      const part = await real.openByPath('ui/app.js', 1000), whole = await real.readRest(part);
      ok(part.bytes.length === 65536 && part.size > 65536 && whole.bytes.length === part.size && whole.size === part.size && whole.stamp === part.stamp,
         'the start of a file tells how large all of it is');
      w.skedDropped(['tool.exe']);
      await sleep(80);
      await answer('Open Anyway');
      ctrl('w'); await sleep(30);
      key(w, 'T', { ctrlKey: true, shiftKey: true }); await sleep(80);
      ok(!dialogs() && count() === 1 && ta().value.length === 10, 'a closed tab is reopened without a question');
      ctrl('w'); await sleep(30);
      w.Bridge.recentTouch = touchWas;
    }
    await show('a.txt');

    // --- File > Revert Tab to Saved ---
    const revert = () => menu('file', 'revert');
    ok(qa('.menu[data-menu=file] [data-cmd]').map(b => b.dataset.cmd).join().indexOf('close,revert,') > 0, 'Revert Tab to Saved follows Close Tab');
    const says = () => { const m = /Redo will (not )?be available/.exec(q('.sked-dialog').textContent); return m ? (m[1] ? 'no redo' : 'redo') : '?'; };
    const popupSays = s => !q('#popup').hidden && q('#popup').textContent.indexOf(s) === 0;
    // two steps after the saved text
    type('mine, unsaved'); // at once after saving
    await sleep(650); // typing without a pause is one step
    type('mine, unsaved words');
    ta().setSelectionRange(2, 2);
    await revert();
    ok(dialogs() === 1 && says() === 'redo' && d.activeElement === button('Cancel'), 'it asks first, says that Redo will be available, and suggests to cancel');
    key(d.activeElement, 'Escape');
    await sleep(60);
    ok(!dialogs() && ta().value === 'mine, unsaved words' && unsaved('a.txt'), 'cancelled, it changes nothing');
    await revert();
    await answer('Revert');
    ok(ta().value === 'mine' && !unsaved('a.txt') && ta().selectionStart === 2, 'reverted, the saved text is back');
    ctrl('z');
    ok(ta().value === 'mine' && popupSays('Nothing to undo'), 'there is nothing to undo');
    ctrl('y');
    const redone = ta().value;
    ctrl('y');
    ok(redone === 'mine, unsaved' && ta().value === 'mine, unsaved words' && unsaved('a.txt'), 'Redo brings the changes back one by one');
    ctrl('z'); ctrl('z');
    ok(ta().value === 'mine' && !unsaved('a.txt'), 'and undo goes back to the saved text');
    await revert();
    ok(says() === 'redo', 'without unsaved changes it looks at the steps ahead');
    await answer('Cancel');
    type('mine!');
    put('a.txt', 'mine from disk');
    await revert();
    ok(says() === 'no redo' && /unsaved changes will be lost/.test(q('.sked-dialog').textContent),
       'it says that Redo will not be available if another program has changed the file');
    w.dispatchEvent(new w.Event('focus')); // the window is activated while it asks
    await answer('Revert');
    await sleep(60);
    ok(ta().value === 'mine from disk' && !unsaved('a.txt') && !dialogs(), 'it reads the file again, and nothing else asks about that change');
    ctrl('y');
    const noRedo = popupSays('Nothing to redo');
    ctrl('z');
    ok(noRedo && popupSays('Nothing to undo') && ta().value === 'mine from disk', 'then the whole history is cleared');
    await revert();
    ok(says() === 'no redo' && !/unsaved/.test(q('.sked-dialog').textContent), 'with nothing changed there is no Redo either');
    await answer('Cancel');
    type('typed');
    await revert();
    const first1 = says();
    put('a.txt', 'written while it asks');
    await answer('Revert');
    ok(first1 === 'redo' && dialogs() === 1 && says() === 'no redo' && ta().value === 'typed', 'if the file changes while it asks, it asks again');
    await answer('Revert');
    ok(ta().value === 'written while it asks' && !dialogs(), 'and shows the latest text');
    type('typed');
    const itsFile = disk['a.txt'];
    delete disk['a.txt'];
    await revert();
    ok(!dialogs() && ta().value === 'typed' && popupSays('Could not read a.txt'), 'a file that cannot be read changes nothing');
    disk['a.txt'] = itsFile;
    ctrl('n');
    q('.menu[data-menu=file] > button').click();
    await sleep(100);
    ok(q('[data-cmd=revert]').disabled, 'it is disabled in a tab without a file');
    key(w, 'Escape');
    ctrl('w');
    await sleep(60);
    await show('a.txt');
    type('mine');
    ctrl('s');
    await sleep(60);

    // --- File > Save All ---
    const saveAll = async () => { await menu('file', 'saveall'); await sleep(60); };
    await saveAll();
    ok(q('[data-cmd=saveall]').disabled, 'Save All is disabled while nothing is unsaved');
    key(w, 'Escape');
    await show('b.txt');
    type('bee2');
    newTab('new text');
    await show('a.txt');
    type('mine2');
    w.nextSave = null;
    await saveAll();
    ok(disk['a.txt'].text === 'mine2' && disk['b.txt'].text === 'bee2' && dirty() && ta().value === 'new text',
       'Save All saves every file and stops at the document whose file name is not given');
    await show('a.txt');
    w.nextSave = 'e.txt';
    await saveAll();
    ok(disk['e.txt'].text === 'new text' && !q('.tab .dirty') && ta().value === 'mine2',
       'with a name it is saved, too, and the same tab stays in front');
    await activate();
    ok(!dialogs(), 'and none of this counts as a change by another program');
    await show('e.txt');
    ctrl('w');
    await show('a.txt');

    type('mine too');
    put('a.txt', 'A'); put('b.txt', 'B'); put('c.txt', 'C'); delete disk['d.txt'];
    await activate();
    const rows = () => qa('.changed-files > div').map(r => r.querySelector('b').textContent + ':' +
      Array.from(r.querySelectorAll('label')).find(l => l.querySelector('input').checked).textContent).join();
    ok(rows() === 'a.txt:Keep mine,b.txt:Reload,c.txt:Reload,d.txt:Keep mine', 'several files are listed, each with its own choice: ' + rows());
    qa('.changed-files > div')[2].querySelectorAll('input')[1].click();
    await answer('Apply Choices');
    ok(texts().join() === 'mine too,B,sea,dee' && !unsaved('b.txt') && unsaved('c.txt') && unsaved('d.txt'), 'the choices are applied: ' + texts().join());
    ok(q('.tab.active').textContent.indexOf('a.txt') === 0, 'the same tab stays in front');

    put('a.txt', 'A2'); put('b.txt', 'B2'); put('d.txt', 'D2');
    await activate();
    await answer('Keep All Mine');
    ok(texts().join() === 'mine too,B,sea,dee' && unsaved('b.txt'), 'Keep All Mine');
    put('a.txt', 'A3'); put('b.txt', 'B3'); delete disk['c.txt'];
    await activate();
    await answer('Reload All');
    ok(texts().join() === 'A3,B3,sea,dee' && qa('.tab').length === 4, 'Reload All does not close the tab of a deleted file: ' + texts().join());
    put('c.txt', 'sea');
    await activate();
    ok(!dialogs() && !unsaved('c.txt'), 'a file that comes back as it was is settled without asking');

    delete disk['b.txt'];
    ctrl('w'); // a.txt
    await show('b.txt');
    type('B4');
    await activate();
    ok(button('Close') && d.activeElement === button('Keep Mine'), 'a deleted file can be closed or kept');
    await answer('Close');
    ok(dialogs() === 1 && /unsaved changes/.test(q('.sked-dialog').textContent), 'closing asks before unsaved changes are lost');
    await answer('Cancel');
    ok(tabNamed('b.txt') && unsaved('b.txt'), 'and can still be cancelled');
    await show('c.txt');
    put('c.txt', 'C5');
    await menu('help', 'about');
    for (let n = 0; n < 60 && !dialogs(); n++) await sleep(50);
    await activate();
    ok(dialogs() === 1 && !button('Reload'), 'an open dialog is not disturbed');
    await answer('OK');
    ok(dialogs() === 1 && button('Reload'), 'the question comes after it');
    await answer('Reload');
    await sleep(900);
    rec = (await api('recovery')).data;
    ok(rec && rec.some(t => t.title === 'b.txt' && t.stamp === ''), 'the state of the file is kept with unsaved work');
    await start();

    // --- moving a tab to a separate window (the new one is simulated) ---
    const moved = () => w.localStorage.getItem('sked.moved');
    const veiled = () => q('#dialog-veil').style.display !== 'none';
    let opened = {};
    const openStub = () => { w.open = u => { opened = { url: u, closed: false }; return opened; }; };
    openStub();
    ctrl('w');
    while (q('.tab')) { ctrl('w'); await sleep(30); if (dialogs()) { button('Discard').click(); await sleep(30); } }
    ctrl('n');
    q('.menu[data-menu=file] > button').click();
    await sleep(150);
    q('button[data-cmd="new:scheme"]').click();
    type('(a)');
    await sleep(700); // separate undo steps
    type('(a b)');
    await sleep(700);
    const long = '(a b)' + '\n; line'.repeat(300);
    type(long);
    await sleep(700);
    type('(x)' + long);
    ctrl('z');
    ta().setSelectionRange(1, 4);
    ta().scrollTop = 500;
    const title = q('.tab.active .title').textContent;
    context(q('.tab.active'));
    await choose('Move Tab to Separate Window');
    ok(/\?moved$/.test(opened.url) && moved() && veiled(), 'a moving tab opens a window, and cannot be edited meanwhile');
    opened.closed = true;
    await sleep(150);
    ok(!moved() && !veiled() && ta().value === long && qa('.tab').length === 2, 'if that window goes away, the tab stays');
    context(q('.tab.active'));
    await choose('Move Tab to Separate Window');
    const parcel = moved();
    w.localStorage.removeItem('sked.moved'); // as the new window does
    await sleep(150);
    ok(qa('.tab').length === 1 && !veiled() && texts().indexOf(long) === -1, 'once it has the tab, the old window drops it');
    context(q('#newtab'));
    ok(items()[0].slice(-1) === '-', 'which does not count as closing it');
    key(w, 'Escape');
    context(q('.tab.active'));
    ok(items().some(s => s === 'Move Tab to Separate Window-'), 'the only tab cannot be moved');
    key(w, 'Escape');
    await api('recovery', JSON.stringify([{ title: 'other.txt', path: null, text: 'other', encoding: 'UTF-8', eol: 'LF' }]));
    w.localStorage.setItem('sked.moved', parcel);
    w = await env.launch('?moved');
    d = w.document;
    ok(!moved() && titles().join() === title && ta().value === long && dirty(), 'the new window shows this tab only, still unsaved');
    ok(ta().selectionStart === 1 && ta().selectionEnd === 4, 'with its selection');
    ok(q('#st-lang').textContent.indexOf('Scheme') !== -1, 'and its language');
    ok(!w.document.body.offsetWidth || Math.abs(ta().scrollTop - 500) < 2, 'and scrolled to the same place: ' + ta().scrollTop);
    rec = (await api('recovery')).data;
    ok(rec && rec.length === 1 && rec[0].text === long, 'the unsaved text is in its recovery store');
    ctrl('y');
    ok(ta().value === '(x)' + long, 'redo works there');
    ctrl('z'); ctrl('z');
    ok(ta().value === '(a b)', 'undo, too');
    ctrl('z');
    ok(ta().value === '(a)', 'back to the first steps');
    ctrl('n');
    ok(new Set(titles()).size === 2, 'a new document gets another name: ' + titles().join());
    w = await env.launch('?moved');
    d = w.document;
    ok(!q('.tab'), 'if the old window has given up, nothing appears twice');
    await api('recovery', '');
    await start();

    // --- undo history of recovered work ---
    await start();
    const many = 'x\n'.repeat(400);
    for (const v of ['first', 'second', many + 'third', many + 'fourth']) { type(v); await sleep(620); }
    ctrl('z');
    ta().setSelectionRange(3, 7, 'backward');
    ta().scrollTop = 900;
    await sleep(100);
    const behind = q('.tab.active .title').textContent;
    newTab('in front');
    await sleep(900);
    const kept = await api('recovery');
    const packed = JSON.stringify(kept.data[0].undo);
    ok(packed.length < many.length + 700, 'undo steps are stored as differences: ' + packed.length);
    await api('recovery', JSON.stringify(kept.data));
    w = await env.launch();
    d = w.document;
    ok(ta().value === 'in front' && titles()[0] === behind, 'two documents come back');
    qa('.tab')[0].click();
    await sleep(50);
    ok(ta().value === many + 'third' && ta().selectionStart === 3 && ta().selectionEnd === 7, 'with the selection');
    ok(!d.body.offsetWidth || Math.abs(ta().scrollTop - 900) < 2, 'and the place in the text, also of a tab behind: ' + ta().scrollTop);
    ctrl('y');
    ok(ta().value === many + 'fourth', 'redo works after recovery');
    ctrl('z'); ctrl('z');
    ok(ta().value === 'second', 'and undo');
    ctrl('z'); ctrl('z');
    ok(ta().value === '' && !dirty(), 'down to the first step: empty as at the beginning, so nothing is unsaved');
    await start([{ title: 'odd.txt', path: null, text: 'odd', encoding: 'UTF-8', eol: 'LF', undo: { newest: null, pos: 0, steps: [7] }, view: {} }]);
    ok(ta().value === 'odd' && !q('#recoverybar').hidden, 'unusable history does not stop the recovery');
    type('odd2');
    ctrl('z');
    ok(ta().value === 'odd', 'and undo works from there');

    // --- undoing recovered work back to the saved text ---
    const onDisk = {};
    const useDisk = () => {
      w.Bridge.fileStamp = async p => onDisk[p] ? onDisk[p].stamp : '';
      w.Bridge.openByPath = async p => onDisk[p] ? { name: p, path: p, bytes: new w.TextEncoder().encode(onDisk[p].text), stamp: onDisk[p].stamp } : null;
      w.Bridge.recentTouch = async () => null;
    };
    const openHere = async p => { useDisk(); w.Bridge.openFile = () => w.Bridge.openByPath(p); ctrl('o'); await sleep(60); };
    const again = async change => { // close the window, start again
      await sleep(900);
      const data = (await api('recovery')).data;
      if (change) change(data[0]);
      await api('recovery', JSON.stringify(data));
      w = await env.launch();
      d = w.document;
      useDisk();
      return data[0];
    };
    onDisk['/x/s.txt'] = { text: 'one\r\ntwo\nthree\n', stamp: 's1' }; // mixed line ends
    await start();
    await openHere('/x/s.txt');
    ok(!dirty() && ta().value === 'one\ntwo\nthree\n', '(a file is open)');
    type('one\ntwo\nthree\n4'); await sleep(620); type('0\none\ntwo\nthree\n45');
    let stored = await again();
    ok(stored.saved.step === 2 && dirty(), 'the saved text is stored as one of the undo steps');
    ctrl('z');
    ok(dirty(), 'one step back: still unsaved');
    ctrl('z');
    ok(ta().value === 'one\ntwo\nthree\n' && !dirty(), 'back at the saved text: not unsaved any more');
    ctrl('y');
    ok(dirty(), 'redo: unsaved again');
    await again();
    await again();
    ctrl('z');
    ok(!dirty(), 'also after several restarts');
    await sleep(900);
    ok((await api('recovery')).data.every(t => t.open && t.text === undefined), 'then there is no unsaved work to recover');
    ctrl('y');
    stored = await again(t => { t.undo = null; });
    ctrl('z');
    ok(dirty(), 'without its undo history it stays unsaved');
    await start();
    await openHere('/x/s.txt');
    type('one\ntwo\nthree\n4'); await sleep(620); type('one\ntwo\nthree\n45');
    const w1 = await again(t => { delete t.saved; });
    ctrl('z'); ctrl('z');
    ok(w1.path === '/x/s.txt' && ta().value === 'one\ntwo\nthree\n' && dirty(), 'work stored by an older version stays unsaved');
    await start([{ title: 's.txt', path: '/x/s.txt', text: 'one\ntwo!\n', encoding: 'UTF-8', eol: 'LF', stamp: 's1',
                   undo: null, saved: { diff: [7, 1, ''], format: 'UTF-8|LF' } }]);
    useDisk();
    ok(dirty(), '(saved text outside of the history)');
    type('one\ntwo\n');
    ok(!dirty(), 'it is recognized when it is typed again');
    await start([{ title: 's.txt', path: '/x/s.txt', text: 'same', encoding: 'UTF-8', eol: 'LF', stamp: 's1',
                   undo: null, saved: { diff: [4, 0, ''], format: 'UTF-8|LF' } }]);
    ok(dirty(), 'recovered work never starts as saved');

    // --- the files of the last session (real ones) ---
    await start();
    const openReal = async p => { w.Bridge.openFile = () => w.Bridge.openByPath(p); ctrl('o'); await sleep(150); };
    const cleanTabs = () => qa('.tab').map(t => t.querySelector('.title').textContent + (t.querySelector('.dirty') ? '*' : '')).join();
    await openReal('test/test.scm');
    ta().setSelectionRange(10, 14);
    await openReal('VERSION');
    newTab('not saved');
    await openReal('test/latin1.txt');
    qa('.tab')[0].click();
    await sleep(900);
    const wasOpen = cleanTabs(), session = (await api('recovery')).data;
    ok(session.length === 4 && session.filter(t => t.open).length === 3 && session.every(t => !t.open || t.text === undefined), 'open files are remembered without their text');
    const restartWith = async data => { await api('recovery', JSON.stringify(data)); w = await env.launch(); d = w.document; };
    await restartWith(session);
    ok(cleanTabs() === wasOpen && /^test.scm,VERSION,untitled-\d+\*,latin1.txt$/.test(wasOpen), 'they come back in the same order, together with unsaved work: ' + cleanTabs());
    ok(q('.tab.active').title === 'test/test.scm' && ta().selectionStart === 10 && ta().selectionEnd === 14 && ta().value.length > 100,
       'the same one is in front, with its selection');
    ok(/Recovered 1 unsaved document from the last session/.test(q('#recoverybar').textContent), 'the bar counts only unsaved work');
    await sleep(900);
    const next = (await api('recovery')).data;
    ok(next.map(t => t.title).join() === session.map(t => t.title).join(), 'and all are remembered again');
    await restartWith([{ window: 'A', open: true, front: true, title: 'VERSION', path: 'VERSION' },
                       { window: 'A', open: true, title: 'gone.txt', path: 'test/gone.txt' },
                       { window: 'B', open: true, title: 'VERSION', path: 'VERSION' },
                       { window: 'B', open: true, title: 'latin1.txt', path: 'test/latin1.txt' }]);
    ok(cleanTabs() === 'VERSION,latin1.txt' && q('#recoverybar').hidden && /Could not reopen test\/gone.txt/.test(q('#popup').textContent),
       'files of several windows open once, and it tells which are gone: ' + cleanTabs());
    await restartWith([{ window: 'A', open: true, front: true, title: 'latin1.txt', path: 'test/latin1.txt', format: 'Windows-1251|LF' }]);
    ok(q('#st-enc').textContent === 'Windows-1251' && /\u0439/.test(ta().value) && cleanTabs() === 'latin1.txt', 'a chosen encoding is remembered, too');
    await restartWith([{ window: 'A', open: true, title: 'VERSION', path: 'VERSION' }, { window: 'A', open: true, title: 'latin1.txt', path: 'test/latin1.txt' }]);
    let closedIt = 0;
    w.close = () => { closedIt++; };
    ctrl('q');
    await sleep(300);
    d.dispatchEvent(new w.Event('visibilitychange'));
    await sleep(900);
    ok(closedIt === 1 && !dialogs() && !(await api('recovery')).data, 'after File > Exit nothing comes back');
    await openReal('test/test.scm');
    await sleep(900);
    ok(((await api('recovery')).data || []).length === 3, 'if the window stays open after all, it goes on remembering');
    await start();

    // --- unsaved work of several windows ---
    const left = (window, title, path, text, changed) =>
      ({ window: window, title: title, path: path, text: text, changed: changed, encoding: 'UTF-8', eol: 'LF', bom: false });
    await start([left('A', 'untitled-1', null, 'from A', 1767000000000), left('A', 'same.txt', '/x/same.txt', 'edit A'),
                 left('A', 'twice.txt', '/x/twice.txt', 'equal'), left('B', 'untitled-1', null, 'from B'),
                 left('B', 'same.txt', '/x/same.txt', 'edit B'), left('B', 'twice.txt', '/x/twice.txt', 'equal')]);
    const barText = () => q('#recoverybar').hidden ? '' : q('#recoverybar span').textContent;
    ok(texts().join() === 'from A,edit A,equal,from B,edit B', 'all of it comes back, but not the same text twice: ' + texts().join());
    ok(barText() === 'Recovered 5 unsaved documents from 2 closed windows. Different versions of the same file: same.txt.', 'the bar: ' + barText());
    ok(new Set(titles()).size === 4 && titles()[0] === 'untitled-1' && /^untitled-\d+$/.test(titles()[3]), 'untitled documents get different names: ' + titles().join());
    ok(qa('.tab .version').map(e => e.textContent).join() === '[1],[2]', 'versions of the same file are numbered');
    ok(/closed window 1, last changed .*20(25|26)/.test(qa('.tab')[0].title) && /closed window 2$/.test(qa('.tab')[3].title), 'tooltips tell where they come from: ' + qa('.tab')[0].title);
    const files = {};
    w.Bridge.saveFile = async (n, b, p) => { p = p || w.nextSave; files[p] = new w.TextDecoder().decode(b); return { path: p, name: p.split('/').pop(), stamp: 'x' }; };
    w.Bridge.fileStamp = async () => null;
    const click = async s => { button(s).click(); await sleep(50); };
    qa('.tab')[1].click();
    ctrl('s');
    await sleep(50);
    ok(dialogs() === 1 && /same.txt \[1\]/.test(q('.sked-dialog-body').textContent), 'saving one of the versions asks first');
    await click('Cancel');
    ok(!files['/x/same.txt'] && dirty(), 'and can be cancelled');
    ctrl('s');
    await sleep(50);
    await click('Save This Version');
    ok(files['/x/same.txt'] === 'edit A' && !dirty() && !!qa('.tab')[4].querySelector('.dirty'), 'or saves this one; the other stays unsaved');
    qa('.tab')[4].click();
    ctrl('s');
    await sleep(50);
    ok(dialogs() === 1, 'the other one cannot replace it silently, either');
    w.nextSave = '/x/other.txt';
    await click('Save As…');
    ok(files['/x/other.txt'] === 'edit B' && files['/x/same.txt'] === 'edit A' && !q('.tab .version'), 'Save As keeps both');
    ok(barText().indexOf('Different') === -1 && barText(), 'then the bar does not mention them any more');
    q('#recoverybar button').click();
    ok(!barText() && d.activeElement === ta(), 'the bar can be closed');
    await start([left('A', 'untitled-1', null, 'x')]);
    ok(barText(), '(the bar again)');
    ctrl('w');
    await sleep(30);
    await click('Discard');
    ok(!barText() && !q('.tab'), 'it goes away by itself when nothing recovered is left');
    await start();

    // --- New File again ---
    await start();
    const newKey = () => key(w, 'N', { ctrlKey: true, shiftKey: true });
    const plusShift = () => q('#newtab').dispatchEvent(new w.MouseEvent('click', { bubbles: true, shiftKey: true }));
    const languages = async () => { q('.menu[data-menu=file] > button').click(); await sleep(150); const s = qa('#new-list button').map(b => b.textContent); key(w, 'Escape'); return s; };
    const language = () => q('#st-lang').textContent;
    newKey();
    ok(titles().length === 2 && language() === 'Plain Text' && !(await languages()).some(s => /Shift/.test(s)),
       'before any choice Ctrl+Shift+N is the same as Ctrl+N, and in no menu');
    ok(!('newFileType' in (await api('config')).settings), 'nor is there a setting');
    await menu('file', 'new:python');
    await sleep(200);
    ok(language() === 'Python' && (await languages()).filter(s => /Shift/.test(s)).join() === 'PythonCtrl+Shift+N' && (await api('config')).settings.newFileType === 'python.json',
       'the choice is kept, and shown in the submenu');
    ctrl('n');
    newKey();
    const byKey = language();
    ctrl('n');
    const byN = language();
    plusShift();
    ok(byKey === 'Python' && byN === 'Plain Text' && language() === 'Python' && titles().length === 7, 'Ctrl+Shift+N and Shift+click on + use it again ' + titles().join());
    context(q('#newtab'));
    ok(items().includes('PythonCtrl+Shift+N'), 'the menu of the + button shows it, too');
    await choose('Text');
    ok(language() === 'Plain Text' && (await languages()).includes('PythonCtrl+Shift+N'), 'Text, which has Ctrl+N, does not replace it');
    context(q('#newtab'));
    await choose('Rust');
    await sleep(200);
    w = await env.launch();
    d = w.document;
    newKey();
    ok(language() === 'Rust', 'a choice there counts as well, also after a restart');
    await api('config/reset');
    w = await env.launch();
    d = w.document;
    newKey();
    ok(language() === 'Plain Text', 'without the line in the config file it is forgotten');

    // --- Reopen Closed Tab in the Open Recent submenu ---
    const recentItems = async () => { q('.menu[data-menu=file] > button').click(); await sleep(200); return qa('#recent-list > *'); };
    let recents = await recentItems();
    ok(recents[0].textContent === 'Reopen Closed TabCtrl+Shift+T' && recents[0].disabled && recents[1].className === 'sep' && recents[2].textContent === '(Empty)', 'Reopen Closed Tab is above the recent files');
    key(w, 'Escape');
    await openRecent('test/latin1.txt');
    ctrl('w');
    recents = await recentItems();
    recents[0].click();
    await sleep(300);
    ok(titles().includes('latin1.txt'), 'and works there');

    // --- the size of the text ---
    await start();
    const sizes = async () => { bar('count').querySelector('button').click(); await sleep(30); const s = labels(bar('count')).join(); key(w, 'Escape'); return s; };
    ok(q('#statusbar').children[1] === bar('count') && q('#st-len').textContent === '0 characters', 'the size comes first in the status bar');
    await pick('encoding', 'enc:UTF-8');
    await pick('eol', 'eol:CRLF');
    type('\u00E9\nb');
    ok(await sizes() === 'radio-off:Lines2,radio:Characters3,radio-off:Bytes5', 'its menu has lines, characters and bytes (' + await sizes() + ')');
    await pick('count', 'count:bytes');
    ok(q('#st-len').textContent === '5 bytes', 'bytes are those of the file');
    await pick('eol', 'eol:LF');
    const lfBytes = q('#st-len').textContent;
    await pick('encoding', 'enc:UTF-16 LE BOM');
    ok(lfBytes === '4 bytes' && q('#st-len').textContent === '8 bytes', 'and follow line endings and encoding');
    await pick('count', 'count:lines');
    type('x');
    await sleep(200);
    ok(q('#st-len').textContent === '1 line' && (await api('config')).settings.statusCount === 'lines', 'the choice is kept in the config file');

    // --- [extensions] in the config file ---
    await api('extensions', JSON.stringify(['# mine', '.txt = Python.json   # a comment', '.scm =  # none', '.TXT = C.json', '.q = nothing.json']));
    w = await env.launch();
    d = w.document;
    ok(/\[extensions\]/.test(q('#popup').textContent) && /nothing\.json/.test(q('#popup').textContent) && !/mine|scm|txt/i.test(q('#popup').textContent), 'a line in [extensions] that names no grammar is reported');
    await openRecent('test/latin1.txt');
    const lastOne = language();
    await openRecent('test/test.scm');
    ok(lastOne === 'C' && language() === 'Plain Text', 'extensions have the language set there, or none (' + lastOne + ', ' + language() + ')');
    await menu('file', 'new:python');
    const pyName = titles().pop();
    await menu('file', 'new:scheme');
    ok(/\.py$/.test(pyName) && /\.ss$/.test(titles().pop()), 'new files get an extension that leads back to their language ' + titles().join());
    await api('config/reset');

    // --- the strip of tabs ---
    if (d.body.offsetWidth) {
      await start();
      const strip = () => q('#tabstrip'), arrows = () => q('#tabbar').classList.contains('scrolls');
      const inView = el => { const a = el.getBoundingClientRect(), b = strip().getBoundingClientRect(); return a.left >= b.left - 1 && a.right <= b.right + 1; };
      const arrow = (id, type) => q(id).dispatchEvent(new w.PointerEvent(type, { bubbles: true, cancelable: true, button: 0 }));
      const push = id => { arrow(id, 'pointerdown'); arrow(id, 'pointerup'); };
      ok(!arrows() && !q('#tabs-left').offsetWidth, 'tabs that fit have no arrows');
      const barHeight = q('#tabbar').offsetHeight;
      for (let i = 0; i < 40; i++) ctrl('n');
      const plus = q('#newtab').getBoundingClientRect();
      ok(arrows() && inView(q('.tab.active')) && q('#tabbar').offsetHeight === barHeight && plus.right <= w.innerWidth && plus.left >= q('#tabs-right').getBoundingClientRect().right,
         'if they do not fit there are arrows instead of a scroll bar, and the new tab is in view');
      ok(q('#tabs-right').classList.contains('end') && !q('#tabs-left').classList.contains('end'), 'the arrow at the end is grey');
      const pos0 = strip().scrollLeft;
      push('#tabs-left');
      ok(strip().scrollLeft < pos0 && qa('.tab').filter(inView).length > 1, 'an arrow scrolls');
      arrow('#tabs-left', 'pointerdown');
      await sleep(900);
      arrow('#tabs-left', 'pointerup');
      const pos1 = strip().scrollLeft;
      await sleep(300);
      ok(pos0 - pos1 > 300 && strip().scrollLeft === pos1, 'and goes on while it is held down (' + pos0 + ', ' + pos1 + ')');
      type('x');
      ok(!inView(q('.tab.active')) && strip().scrollLeft === pos1 && q('.tab.active .dirty'), 'typing does not scroll the tabs back');
      key(w, 'Tab', { ctrlKey: true });
      ok(strip().scrollLeft === 0 && inView(qa('.tab')[0]) && q('#tabs-left').classList.contains('end'), 'the next tab comes into view');
      const turn = new w.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 });
      strip().dispatchEvent(turn);
      ok(turn.defaultPrevented && strip().scrollLeft === 100, 'the wheel scrolls them, too');
      const many = front => Array.from({ length: 30 }, (_, i) => ({ window: 'v', front: i === front, title: 'document' + i + '.txt', path: null, text: 'text ' + i, encoding: 'UTF-8', eol: 'LF' }));
      const away = [];
      for (const front of [0, 14, 29]) {
        await start(many(front));
        await sleep(100);
        if (titles().length !== 30 || q('.tab.active .title').textContent !== 'document' + front + '.txt' || !inView(q('.tab.active'))) away.push(front);
      }
      ok(!away.length, 'after a recovery the active tab is in view ' + away.join());
      await api('recovery', '');
    }

    // --- typing shows at once, and only what changed is drawn again ---
    {
      await start();
      await menu('file', 'new:python');
      const surface = () => q('.editor-surface.active'), rowsNow = () => qa('.editor-surface.active pre .l').map(l => l.textContent);
      const blocks = () => qa('.editor-surface.active pre .b'), far = () => qa('.editor-surface.active pre .b.far').length;
      const same = () => { const l = ta().value.split('\n'), r = rowsNow(); return l.length === r.length && l.every((x, i) => (x || ' ') === r[i]); };
      const put1 = (from, to, text) => {
        ta().setRangeText(text, from, to, 'end');
        ta().dispatchEvent(new w.InputEvent('input', { inputType: 'insertText', bubbles: true }));
      };
      // the picture is what counts: let it be drawn, but never pause
      const frame = () => new Promise(r => { let t = setTimeout(r, 200); w.requestAnimationFrame(() => setTimeout(() => { clearTimeout(t); r(); }, 0)); });
      type(Array.from({ length: 1200 }, (_, i) => i % 7 ? 'x' + i + ' = f(' + i + ')  # "' : i % 21 ? '' : 'def g' + i + '():').join('\n'));
      await sleep(400);
      ok(same() && blocks().length === 24 && !far(), 'a long text is colored in blocks');
      let late = 0;
      const middle = ta().value.indexOf('x601');
      ta().setSelectionRange(middle, middle);
      ta().scrollTop = 595 * 19;
      await sleep(200);
      for (const c of 'quickly typed') {
        put1(ta().selectionStart, ta().selectionStart, c);
        await frame();
        if (!same()) late++;
      }
      ok(!late, 'each key shows with the next picture, without a pause ' + late);
      ok(q('#st-pos').textContent === 'Ln 602, Col 14', 'and so does the position ' + q('#st-pos').textContent);
      ok(far() > 4 && far() < 24 && !blocks()[12].classList.contains('far'), 'meanwhile blocks far away are left out (' + far() + ')');
      ta().scrollTop = 0;
      await sleep(150);
      ok(!far(), 'until the text is scrolled');
      put1(0, 0, '#');
      await sleep(100);
      const left = far();
      await sleep(1300);
      ok(left && !far(), 'or for a moment');
      // edits of all kinds and sizes
      let seed = 5, wrong = [];
      const rnd = n => (seed = seed * 16807 % 2147483647) % n;
      for (let i = 0; i < 60; i++) {
        const v = ta().value, a = rnd(v.length), kind = i % 6;
        const b = kind === 0 ? a : Math.min(v.length, a + rnd(kind === 1 ? 9000 : 60));
        put1(a, b, kind < 2 ? '' : kind === 2 ? '\n' : kind === 3 ? 'z\n'.repeat(rnd(260)) : kind === 4 ? '"""' : 'word');
        await frame();
        const fits = blocks().every(e => e.children.length && e.children.length <= 100 && e.offsetHeight === e.children.length * 19);
        const lines = ta().value.split('\n').length;
        if (!same() || !fits || q('.editor-surface.active .gutter-rows').textContent.trim().split('\n').length !== lines) wrong.push(i);
      }
      ok(!wrong.length, 'after edits of all kinds the colored text and the numbers are right ' + wrong.join());

      // word wrap: the line numbers follow the heights of the lines
      type(Array.from({ length: 900 }, (_, i) => 'x' + i + ' = ' + 'long '.repeat(i % 5 ? 3 : 60)).join('\n'));
      await menu('format', 'wrap');
      await sleep(400);
      const heights = () => qa('.editor-surface.active .gl').map(e => e.offsetHeight).join(), truth = () => qa('.editor-surface.active pre .l').map(e => e.offsetHeight).join();
      ok(heights() === truth() && /[^,]/.test(heights()), 'with word wrap the numbers are beside their lines');
      ta().setSelectionRange(5, 5);
      const more = 'and more '.repeat(30);
      for (const c of [more, 'a', '\n', 'b', 'c']) { put1(ta().selectionStart, ta().selectionStart, c); await frame(); }
      const during = far(), then = heights();
      await sleep(1300);
      ok(during && !far() && then === truth() && heights() === then && same(), 'also while blocks are left out (' + during + ')');
      put1(0, 0, 'k');
      await frame();
      const end = ta().value.length;
      put1(end, end, '\n' + more); // in a block that is left out
      await frame();
      ok(same() && heights() === truth(), 'and if one of those changes');
      await menu('format', 'wrap');
      await sleep(200);
      ok(same() && blocks().every(e => e.offsetHeight === e.children.length * 19), 'without it all lines have one height again');
      await start();
    }

    // --- find ---
    const field = (id, v) => { q(id).value = v; q(id).dispatchEvent(new w.Event('input', { bubbles: true })); };
    const count = () => q('#find-count').textContent;
    const sel = () => ta().selectionStart + '-' + ta().selectionEnd;
    const marks = () => qa('.editor-surface.active .marks mark').length;
    const alt = k => key(q('#find-text'), k, { altKey: true, code: 'Key' + k.toUpperCase() });
    const until = async (f, ms) => { for (let t = 0; t < ms && !f(); t += 50) await sleep(50); return f(); };
    newTab('needle x needle y needle');
    ta().setSelectionRange(0, 6);
    ctrl('f');
    ok(q('#find-text').value === 'needle' && count() === '1 of 3', 'Find starts with the selected text and counts it');
    ok(marks() === 3 && qa('.marks mark.current').length === 1 && sel() === '0-6', 'all matches are marked, the selection stays');
    key(w, 'F3', { shiftKey: true });
    ok(sel() === '18-24' && count() === '3 of 3', 'Find Previous wraps from a match at the start');
    key(q('#find-text'), 'Enter');
    key(q('#find-text'), 'Enter');
    ok(sel() === '9-15' && d.activeElement === q('#find-text'), 'Enter goes from match to match, staying in the bar');
    key(q('#find-text'), 'Enter', { shiftKey: true });
    ok(sel() === '0-6', 'Shift+Enter goes back');
    alt('a');
    ok(marks() === 1 && !q('#find-mark').classList.contains('on'), 'without Mark All only the current match is marked');
    alt('a');
    ta().focus();
    ta().setSelectionRange(8, 8);
    q('#find-text').focus();
    field('#find-text', 'n');
    field('#find-text', 'need');
    ok(sel() === '9-13' && count() === '2 of 3', 'typing finds the first match after the caret');
    field('#find-text', 'nix');
    ok(count() === 'No results' && q('.find-field.nomatch') && !marks(), 'no match is reported');
    field('#find-text', 'NEEDLE');
    ok(/of 3/.test(count()), 'case is ignored');
    alt('c');
    ok(count() === 'No results', 'unless Match Case is on');
    alt('c');
    ctrl('h');
    ok(q('#findbar').classList.contains('replace') && q('#find-text').value === 'NEEDLE', 'Ctrl+H adds Replace, keeping the search');
    q('#find-mode').click();
    ok(!q('#findbar').classList.contains('replace'), 'the arrow hides it');
    q('#find-mode').click();
    q('#replace-text').value = 'pin';
    ta().setSelectionRange(0, 6);
    key(q('#replace-text'), 'Enter');
    ok(ta().value === 'pin x needle y needle' && sel() === '6-12', 'Replace goes on to the next match');
    key(q('#replace-text'), 'Enter');
    key(q('#replace-text'), 'Enter');
    key(q('#replace-text'), 'Enter');
    ok(ta().value === 'pin x pin y pin' && count() === 'No results', 'Enter replaces match by match');
    ta().setSelectionRange(5, 5);
    field('#find-text', 'PIN');
    ta().setSelectionRange(5, 5);
    q('#replace-text').value = 'needle';
    q('#replace-all').click();
    ok(ta().value === 'needle x needle y needle' && sel() === '8-8', 'Replace All keeps the caret where it was');
    ctrl('z');
    ok(ta().value === 'pin x pin y pin', 'and is undone in one step');

    // regular expressions run in a worker
    alt('r');
    type('ab12 cd345\nx6');
    field('#find-text', '([a-z]+)(\\d+)');
    ok(await until(() => /of 3/.test(count()), 3000), 'a regular expression finds all matches (' + count() + ')');
    q('#replace-text').value = '$2$1';
    q('#replace-all').click();
    ok(await until(() => ta().value === '12ab 345cd\n6x', 3000), 'groups can be used in the replacement');
    field('#find-text', '^');
    await until(() => /2/.test(count()), 3000);
    ta().setSelectionRange(0, 0);
    q('#replace-text').value = ';';
    key(q('#replace-text'), 'Enter');
    await until(() => sel() === '12-12', 3000);
    key(q('#replace-text'), 'Enter');
    ok(await until(() => ta().value === ';12ab 345cd\n;6x', 3000), 'also empty matches are replaced one by one');
    type('ab 12 cd');
    ta().setSelectionRange(0, 0);
    field('#find-text', '[a-z]*');
    await until(() => /of/.test(count()) && sel() === '0-2', 3000);
    ok(qa('.marks mark').map(m => m.textContent).join() === 'ab,cd', 'empty matches are not marked');
    key(q('#find-text'), 'Enter');
    ok(q('.marks mark.current.empty') && marks() === 3, 'except the current one');
    field('#find-text', '(');
    ok(await until(() => q('.find-field.nomatch') && !/\d|No/.test(count()), 3000), 'an invalid one is explained (' + count() + ')');
    if (w.Worker) {
      type('a'.repeat(40));
      field('#find-text', '(a+)+b');
      const t0 = Date.now();
      await sleep(300);
      ok(Date.now() - t0 < 1000, 'a runaway expression does not block the editor');
      ok(await until(() => /too long/.test(count()), 5000), 'and is stopped');
      field('#find-text', 'a+');
      ok(await until(() => count() === '1 of 1', 3000), 'the next one works again');
    }
    alt('r');

    // words
    alt('w');
    type('list list-x (list) alist');
    field('#find-text', 'list');
    ok(/of 3/.test(count()), 'whole words in Plain Text (' + count() + ')');
    await pick('language', 'lang:scheme');
    ok(await until(() => /2/.test(count()), 2000), 'in Scheme only whole symbols (' + count() + ')');
    let conf, optsKept = false;
    for (let i = 0; i < 30 && !optsKept; i++) {
      await sleep(100);
      conf = (await api('config')).settings;
      optsKept = conf.findWord === 'true' && conf.findCase === 'false' && conf.findMarkAll === 'true';
    }
    ok(optsKept, 'the options are remembered (' + [conf.findWord, conf.findCase, conf.findMarkAll] + ')');
    alt('w');
    ctrl('n');
    await sleep(150);
    ok(count() === 'No results' && !marks(), 'another tab is searched anew');
    ctrl('w');
    await sleep(150);
    ok(marks() === 4, 'and the first one again on return');
    key(q('#find-text'), 'Escape');
    ok(!q('#findbar').classList.contains('visible') && !marks() && d.activeElement === ta(), 'Escape closes the bar and removes the marks');

    // --- only changed lines are redrawn, with the same result as a full redraw ---
    const scheme = async v => {
      q('.menu[data-menu=file] > button').click();
      await sleep(150);
      q('button[data-cmd="new:scheme"]').click();
      type(v);
      await sleep(250);
    };
    const code = () => q('.editor-surface.active pre code');
    const caret = p => { ta().setSelectionRange(p, p); key(ta(), 'ArrowRight'); ta().dispatchEvent(new w.KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true })); };
    await scheme('(define (f x)\n  "text"\n  (+ x 1))\n; end');
    let nodes = Array.from(code().querySelectorAll('.l'));
    let inner = nodes.map(e => e.firstChild);
    caret(0);
    ok(code().querySelectorAll('.bracket-match').length === 2 && /bracket-match/.test(nodes[2].innerHTML),
       'a caret beside a bracket marks the pair');
    ok(nodes[1].firstChild === inner[1] && nodes[3].firstChild === inner[3], 'without redrawing the other lines');
    caret(16);
    ok(!/bracket-/.test(code().innerHTML), 'the marks go away with the caret');
    ok(/^Ln 2, Col 3$/.test(q('#st-pos').textContent), 'line and column are right (' + q('#st-pos').textContent + ')');
    const edits = [
      t => t.replace('"text"', '"te\nxt"'), t => t.replace('\nxt"', '"'), t => '#|\n' + t, t => t.replace('#|\n', ''),
      t => t + '\n(a (b [c]))', t => t.replace('; end\n', ''), t => t.replace(/x/g, 'yy'), t => t.replace('"te', 'te'),
      t => '"' + t, t => t.slice(1), t => '\n\n' + t + '\n', t => t.slice(0, 20), () => '', () => '(one)\n(two)',
      t => t.replace('one', '#| one') + '|# (x)', t => t.split('\n').reverse().join('\n')
    ];
    let v = ta().value;
    const bad = [];
    for (let i = 0; i < edits.length; i++) {
      v = edits[i](v);
      type(v);
      await sleep(250);
      caret(v.indexOf('(') < 0 ? 0 : v.indexOf('('));
      const got = code().innerHTML;
      await scheme(v);
      caret(v.indexOf('(') < 0 ? 0 : v.indexOf('('));
      if (got !== code().innerHTML || code().querySelectorAll('.l').length !== v.split('\n').length) bad.push(i);
      ctrl('w'); // back to the edited tab
      await sleep(30);
      if (button('Discard')) button('Discard').click();
      await sleep(30);
      if (ta().value !== v) bad.push('tab' + i);
    }
    ok(!bad.length, 'after each edit the lines look as if drawn from scratch' + (bad.length ? ' - wrong: ' + bad : ''));

    // --- needs real layout ---
    if (ta().clientHeight > 0) {
      const long = 'x\n'.repeat(500) + 'needle\n' + 'x\n'.repeat(500);
      const visible = () => {
        const lh = parseFloat(w.getComputedStyle(ta()).lineHeight);
        const y = 500 * lh - ta().scrollTop;
        return y >= 0 && y < ta().clientHeight;
      };
      newTab(long);
      ta().setSelectionRange(0, 0);
      ta().scrollTop = 0;
      q('#find-text').value = 'needle';
      key(w, 'F3');
      ok(visible(), 'Find scrolls to a match further down');
      type('y'.repeat(3000) + 'needle');
      ta().setSelectionRange(0, 0);
      ta().scrollLeft = 0;
      key(w, 'F3');
      ok(ta().scrollLeft > 0, 'and sideways in a long line');

      // text, line numbers and textarea must sit at the same position
      const offsets = () => {
        const row = i => q('.editor-surface.active pre .l:nth-child(' + (i + 1) + ')').getBoundingClientRect();
        const box = ta().getBoundingClientRect();
        const gut = q('.editor-surface.active .gutter-rows').getBoundingClientRect();
        return [row(0).top - (box.top + 4 - ta().scrollTop), row(0).left - (box.left + 8 - ta().scrollLeft),
                gut.top - (box.top + 4 - ta().scrollTop)].map(v => Math.round(v * 10) / 10 + 0);
      };
      // rendered frames, not time: a background page draws rarely
      const frames = async () => { for (let i = 0; i < 3; i++) await new Promise(r => w.requestAnimationFrame(r)); };
      q('.menu[data-menu=file] > button').click();
      await sleep(150);
      q('button[data-cmd="new:scheme"]').click();
      type(('(define x "' + 'y'.repeat(400) + '")\n').repeat(1500));
      await sleep(200);
      const seen = [];
      for (const [top, left] of [[0, 0], [777, 333], [15000, 0], [1e9, 1e9]]) {
        ta().scrollTop = top;
        ta().scrollLeft = left;
        await frames();
        seen.push(offsets().join(','));
      }
      ok(seen.every(s => s === '0,0,0'), 'colored text and line numbers follow the textarea (' + seen.join(' | ') + ')');

      // signs lie exactly on their characters, in colored, plain and wrapped text
      const signGaps = async () => {
        await sleep(100);
        await frames();
        const rows = qa('.editor-surface.active pre .l'), signed = qa('.editor-surface.active .signs .marks-rows > div');
        const gaps = [];
        for (const div of signed) {
          const row = rows.find(r => r.textContent === div.textContent) || rows.find(r => r.textContent.indexOf(div.textContent) === 0);
          if (!row) { gaps.push(NaN); continue; }
          const rect = (root, at) => {
            const walk = d.createTreeWalker(root, 4), range = d.createRange();
            let node;
            while ((node = walk.nextNode()) && at >= node.length) at -= node.length;
            range.setStart(node, at);
            range.setEnd(node, at + 1);
            return range.getBoundingClientRect();
          };
          for (let i = 0; i < div.textContent.length; i += 7) {
            const a = rect(div, i), b = rect(row, i);
            gaps.push(Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top)));
          }
        }
        return gaps.length ? Math.max(...gaps) : NaN;
      };
      ctrl('n');
      await pick('language', 'lang:scheme');
      type('  (define x\t"\u00E9\u03BB")\n\t\t; tabs\n' + 'word  \u00E9 '.repeat(60) + '\n   end \u00A0x');
      await menu('view', 'whitespace');
      await menu('view', 'nonascii');
      const g1 = await signGaps();
      ta().scrollLeft = 300;
      const g2 = await signGaps();
      ta().scrollLeft = 0;
      ctrl('=');
      const g3 = await signGaps();
      await menu('format', 'wrap');
      const g4 = await signGaps();
      await pick('language', 'lang:plain');
      const g5 = await signGaps();
      ok([g1, g2, g3, g4, g5].every(v => v < 2), 'signs lie on their characters: colored, scrolled, larger, wrapped, plain (' +
         [g1, g2, g3, g4, g5].map(v => v.toFixed(2)).join(' | ') + ')');
      await menu('format', 'wrap');
      const layer = q('.editor-surface.active .signs').getBoundingClientRect(), area = ta().getBoundingClientRect();
      ok(Math.abs(layer.right - area.left - ta().clientWidth) <= 1 && Math.abs(layer.bottom - area.top - ta().clientHeight) <= 1,
         'they never cover the scrollbars');
      type('a b c\n'.repeat(20000));
      await sleep(100);
      ta().scrollTop = 200000;
      await sleep(100);
      const signRow = qa('.editor-surface.active .signs .marks-rows > div').find(e => {
        const y = e.getBoundingClientRect().top;
        return y > area.top && y < area.bottom;
      });
      ok(signRow && signs().length < 1000, 'only signs near the visible lines are drawn, after scrolling too (' + signs().length + ')');
      await menu('view', 'whitespace');
      await menu('view', 'nonascii');
      ctrl('-');
      ctrl('w');
      await sleep(30);
      button('Discard').click();
      await sleep(30);

      // Ctrl+Right scrolls to where it goes
      ctrl('n');
      await pick('language', 'lang:scheme');
      type('x'.repeat(3000) + ' y' + '\n'.repeat(200) + 'z');
      ta().setSelectionRange(0, 0);
      ta().scrollLeft = 0;
      key(ta(), 'ArrowRight', { ctrlKey: true });
      const sideways = ta().scrollLeft;
      for (let i = 0; i < 200; i++) key(ta(), 'ArrowRight', { ctrlKey: true });
      ok(sideways > 1000 && ta().scrollLeft === 0 && ta().scrollTop > 1000, 'Ctrl+Right keeps the caret in view (' + sideways + ', ' + ta().scrollTop + ')');
      ctrl('w');
      await sleep(30);
      button('Discard').click();
      await sleep(30);

      // tab stops: all layers and the caret calculation agree
      ctrl('n');
      await pick('language', 'lang:scheme');
      type('\tx\n' + '0'.repeat(20) + '\nab\tx\n' + '\t'.repeat(100) + 'end');
      const stops = [];
      for (const size of [1, 2, 4, 8]) {
        await pick('tabs', 'tabsize:' + size);
        await frames();
        const row = qa('.editor-surface.active pre .l'), range = d.createRange();
        const x = (r, c) => {
          const walk = d.createTreeWalker(row[r], 4);
          let node;
          while ((node = walk.nextNode()) && c >= node.length) c -= node.length;
          range.setStart(node, c);
          range.setEnd(node, c + 1);
          return range.getBoundingClientRect().left;
        };
        const cw = (x(1, 10) - x(1, 0)) / 10;
        stops.push([(x(0, 1) - x(1, 0)) / cw, (x(2, 3) - x(1, 0)) / cw].map(v => Math.round(v * 10) / 10).join('+'));
        ta().scrollLeft = 0;
        ta().setSelectionRange(0, 0);
        q('#st-pos').click();
        await sleep(30);
        q('.sked-dialog-input').value = '4:101';
        button('Go').click();
        await sleep(50);
        const at = 100 * size * cw - ta().scrollLeft;
        if (at < 0 || at > ta().clientWidth) stops.push('caret out of view at ' + size);
      }
      // converting keeps every visible character where it is
      const where = () => {
        const out = [];
        qa('.editor-surface.active pre .l').forEach((l, r) => {
          const walk = d.createTreeWalker(l, 4), range = d.createRange();
          let node;
          while ((node = walk.nextNode())) {
            for (let i = 0; i < node.length; i++) {
              if (/[ \t\uDC00-\uDFFF]/.test(node.data[i])) continue;
              range.setStart(node, i);
              range.setEnd(node, i + 1);
              out.push([range.getBoundingClientRect().left, r]);
            }
          }
        });
        return out;
      };
      const mixed = '  a    b\tc   \t  d          e\n\t\tx  y \u00E9\u03BB   z\t\tq\n      "s   \t t"      ; end\n';
      const wide = '\u6F22\u5B57   a      b\tc\n\uD83D\uDE00   \tx      y\te\u0301   \tz';
      const moved = [];
      for (const [text, limit] of [[mixed, 1], [wide, 5]]) {
        for (const size of [2, 4, 8]) {
          await pick('tabs', 'tabsize:' + size);
          type(text);
          await sleep(100);
          const at = where();
          for (const cmd of ['tabify', 'untabify', 'tabify']) {
            ta().select();
            await menu('selection', cmd);
            await sleep(100);
            const now = where();
            const most = Math.max(...now.map((p, i) => Math.abs(p[0] - at[i][0])));
            if (now.length !== at.length || !(most <= limit)) moved.push(cmd + ' at ' + size + ': ' + most.toFixed(1));
            if (cmd === 'untabify' && /\t/.test(ta().value) || cmd === 'tabify' && /\t/.test(ta().value) === false) moved.push(cmd + ' did nothing');
          }
        }
      }
      ok(!moved.length, 'converting spaces and tabs moves nothing on the screen ' + moved.join(', '));
      ok(stops.join() === '1+3,2+4,4+4,8+8', 'tabs reach the chosen stops, and the caret behind many of them is in view (' + stops + ')');
      ctrl('w');
      await sleep(30);
      button('Discard').click();
      await sleep(30);

      // the right margin stands behind exactly 80 characters, at any font size
      await menu('view', 'margin');
      const margin = left => {
        ta().scrollLeft = left;
        return frames().then(() => {
          const row = q('.editor-surface.active pre .l'), range = d.createRange();
          const walk = d.createTreeWalker(row, 4);
          let at = 0, node;
          while ((node = walk.nextNode()) && at + node.length < 81) at += node.length;
          range.setStart(node, 80 - at);
          range.setEnd(node, 81 - at);
          const m = q('.editor-surface.active .margin-line').getBoundingClientRect();
          return { off: m.left - range.getBoundingClientRect().left, height: m.height };
        });
      };
      const off = [];
      for (const [bigger, left] of [[0, 0], [0, 200], [1, 0], [1, 150], [1, 0]]) {
        if (bigger) ctrl('=');
        const m = await margin(left);
        off.push(m.off);
        if (Math.abs(m.height - q('.editor-surface.active .code-wrap').offsetHeight) > 1) off.push(NaN);
      }
      ok(off.every(v => Math.abs(v) < 1), 'the right margin line is behind column 80 and scrolls sideways with the text (' +
         off.map(v => v.toFixed(2)).join(' | ') + ')');
      ok(d.documentElement.scrollWidth <= w.innerWidth, 'and never widens the window');
      for (let i = 0; i < 3; i++) ctrl('-');
      await menu('view', 'margin');
      ta().scrollLeft = 0;

      // the marks lie exactly behind the found text
      const markGap = () => { // largest distance, compared with a copy of the text drawn by the browser
        const m = q('.editor-surface.active .marks mark.current');
        if (!m) return 'none';
        const row = lineStart => qa('.editor-surface.active pre .l')[lineStart - 1];
        const line = ta().value.slice(0, ta().selectionStart).split('\n').length;
        const col = ta().selectionStart - (ta().value.lastIndexOf('\n', ta().selectionStart - 1) + 1);
        const walk = d.createTreeWalker(row(line), 4);
        let n = walk.nextNode(), left = col;
        while (left >= n.length) { left -= n.length; n = walk.nextNode(); }
        const r = d.createRange();
        r.setStart(n, left); r.setEnd(n, left + 1);
        const A = r.getBoundingClientRect(), B = m.getClientRects()[0];
        return Math.round(Math.max(Math.abs(A.left - B.left), Math.abs(A.top - B.top)));
      };
      const gaps = [];
      type(('(define x "' + 'y '.repeat(150) + '")\t(find me)\n').repeat(900));
      await sleep(200);
      ctrl('f');
      field('#find-text', 'find me');
      const drawn = marks();
      for (const step of [1, 1, 400, 498]) {
        for (let i = 0; i < step; i++) key(q('#find-text'), 'Enter');
        await frames();
        gaps.push(markGap());
      }
      ta().scrollTop = 300 * 19;
      await frames();
      await sleep(100);
      ok(marks() > 5 && drawn < 400, 'marks follow scrolling, only near the visible lines (' + drawn + ', ' + marks() + ')');
      await menu('format', 'wrap');
      for (const step of [1, 300]) {
        for (let i = 0; i < step; i++) key(q('#find-text'), 'Enter');
        await frames();
        gaps.push(markGap());
      }
      await menu('format', 'wrap');
      ok(gaps.every(g => g === 0 || g === 1), 'marks lie behind the found text, also with word wrap (' + gaps + ')');
      key(q('#find-text'), 'Escape');

      // the strip beside the scroll bar: where the matches are
      const strip = s => q('.editor-surface.active .overview' + (s || ''));
      const stripOn = () => w.getComputedStyle(strip()).display === 'block';
      const rowHeight = () => parseFloat(w.getComputedStyle(ta()).lineHeight);
      const spotLine = n => ta().value.split('\n').slice(0, n).join('\n').length + (n ? 1 : 0);
      const bars = () => qa('.editor-surface.active .overview .hits div').map(b => ({
        y: parseFloat(b.style.top), w: parseFloat(b.style.width), now: !!b.firstChild }));
      const viewGap = () => { // from the middle of the shaded area to the current match
        const a = strip(' .view').getBoundingClientRect(), b = strip(' .hits b').getBoundingClientRect();
        return Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2);
      };
      const spots = [100, 500, 501, 502, 503, 504, 505, 506, 507, 900];
      type(Array.from({ length: 1000 }, (_, i) => spots.includes(i) ? 'a spot' : 'line ' + i).join('\n'));
      await sleep(200);
      ok(!stripOn(), 'no strip beside the scroll bar without the find bar');
      ta().setSelectionRange(0, 0);
      ctrl('f');
      field('#find-text', 'spot');
      await frames();
      const plainBars = bars(), stripBox = strip().getBoundingClientRect(), textBox = ta().getBoundingClientRect();
      ok(stripOn() && Math.abs(stripBox.right - (textBox.left + ta().clientWidth)) <= 1 && Math.abs(stripBox.height - ta().clientHeight) < 1,
         'with it, a strip lies along the scroll bar');
      ok(plainBars.length >= 3 && plainBars.length < 10 && plainBars[0].now && plainBars.filter(b => b.now).length === 1,
         'it has lines for the matches, close ones together (' + plainBars.map(b => b.y + ':' + b.w) + ')');
      ok(Math.max(...plainBars.slice(1, -1).map(b => b.w)) > plainBars[plainBars.length - 1].w, 'longer ones where there are more');
      ok(d.elementFromPoint(stripBox.left + 5, stripBox.top + 60) === ta(), 'the mouse goes through it');
      const piece = () => { // of the current match, on its line
        const a = strip(' .hits b').getBoundingClientRect(), b = strip(' .hits b').parentNode.getBoundingClientRect();
        return { left: a.left - b.left, right: b.right - a.right, thin: a.height === b.height && b.height < 2.5, line: b.top };
      };
      const lone = piece();
      ok(lone.thin && Math.abs(lone.left) < .1 && Math.abs(lone.right) < .1, 'the line of a single match is dark when it is the current one, and not thicker');
      const steps = [];
      for (let i = 0; i < 8; i++) { key(q('#find-text'), 'Enter'); steps.push(piece()); }
      const shared = steps.filter(s => steps.filter(t => t.line === s.line).length > 1);
      ok(shared.length > 1 && steps.every((s, i) => s.thin && (!i || steps[i - 1].line !== s.line || steps[i - 1].left < s.left)),
         'among others a piece of the line is, further right with each match (' + steps.map(s => s.left.toFixed(1)) + ')');
      const viewGaps = [];
      for (const n of [100, 503, 900]) {
        while (ta().selectionStart !== spotLine(n) + 2) key(q('#find-text'), 'Enter');
        ta().scrollTop = (n + .5) * rowHeight() + 4 - ta().clientHeight / 2;
        await frames();
        await sleep(60);
        viewGaps.push(viewGap());
      }
      ok(viewGaps.every(g => g <= 2), 'a match in the middle of the window is in the middle of the shaded area (' + viewGaps.map(g => g.toFixed(1)) + ')');
      const viewEnds = [];
      for (const y of [0, 1e6]) {
        ta().scrollTop = y;
        await frames();
        await sleep(60);
        const a = strip(' .view').getBoundingClientRect();
        viewEnds.push(y ? textBox.top + ta().clientHeight - a.bottom : a.top - textBox.top);
      }
      ok(Math.abs(viewEnds[0] - viewEnds[1]) < 1, 'which goes from end to end (' + viewEnds.map(v => v.toFixed(1)) + ')');
      await menu('format', 'wrap');
      ok(stripOn() && Math.abs(bars()[0].y - plainBars[0].y) <= 2, 'the same with word wrap');
      await menu('format', 'wrap');
      alt('a');
      ok(!stripOn(), 'Mark All off hides the strip');
      alt('a');
      ok(stripOn(), 'and on shows it');
      field('#find-text', 'nowhere');
      ok(!stripOn(), 'no matches, no strip');
      type('a spot');
      field('#find-text', 'spot');
      ok(!stripOn() && marks() === 1, 'nor when the whole text is in view');
      type(('a spot\n').repeat(500));
      await sleep(200);
      ok(stripOn(), 'it comes with the text growing');
      key(q('#find-text'), 'Escape');
      ok(!stripOn(), 'and goes with the find bar');

      // pinch gesture
      const wheel = (dy, o) => {
        const box = ta().getBoundingClientRect();
        const e = new w.WheelEvent('wheel', Object.assign({ deltaY: dy, ctrlKey: true, bubbles: true, cancelable: true,
          clientX: box.left + 50, clientY: box.top + 100 }, o));
        ta().dispatchEvent(e);
        return e;
      };
      const size = () => parseFloat(w.getComputedStyle(ta()).fontSize);
      const lineAt = () => (ta().scrollTop + 100 - 4) / parseFloat(w.getComputedStyle(ta()).lineHeight);
      ta().scrollTop = 20000;
      const size0 = size(), line0 = lineAt();
      ok(!wheel(-5, { ctrlKey: false }).defaultPrevented && size() === size0, 'plain scrolling is left alone');
      let prevented = true;
      for (let i = 0; i < 20; i++) prevented = wheel(-2).defaultPrevented && prevented;
      ok(prevented && size() === 21, 'spreading two fingers enlarges the font, not the page (' + size0 + ' -> ' + size() + ')');
      ok(Math.abs(lineAt() - line0) < 0.2, 'the line under the pointer stays there');
      await frames();
      ok(offsets().join() === '0,0,0', 'text stays aligned after the gesture (' + offsets().join() + ')');
      for (let i = 0; i < 100; i++) wheel(5);
      ok(size() === 8, 'pinching shrinks it down to the minimum');
      let savedSize; // sent after a moment
      for (let i = 0; i < 15 && savedSize !== '8'; i++) {
        await sleep(200);
        savedSize = (await api('config')).settings.fontSize;
      }
      ok(savedSize === '8', 'the size is saved once the gesture ends');
      wheel(-100);
      ok(size() === 9, 'Ctrl + one wheel notch is one step');
      ctrl('=');
      ok(size() === 10, 'Ctrl+= still works');
      for (let i = 0; i < 4; i++) ctrl('=');

      newTab(('word '.repeat(200) + '\n').repeat(3) + 'end');
      await menu('format', 'wrap');
      await sleep(100);
      const rows = qa('.editor-surface.active .gl');
      const total = rows.reduce((s, r) => s + r.offsetHeight, 0);
      ok(rows.length === 4 && Math.abs(total + 8 - ta().scrollHeight) <= 2,
         'line numbers follow wrapped lines in Plain Text (' + total + '+8 / ' + ta().scrollHeight + ')');
      type(ta().value + '\nmore');
      await sleep(100);
      ok(qa('.editor-surface.active .gl').length === 5, 'also after typing');
      await menu('format', 'wrap');
      ok(qa('.editor-surface.active .gl').length === 0, 'and return to normal without word wrap');
    }
    ok(titles().length === qa('.editor-surface').length, 'every tab has exactly one editor');
    const version = (await (await w.fetch('/VERSION')).text()).trim();
    await menu('help', 'about');
    for (let n = 0; n < 60 && !dialogs(); n++) await sleep(50);
    ok(version && q('.sked-dialog-body').textContent.indexOf('Sked ' + version + ' ') === 0,
       'Help > About shows the version (' + version + ')');
    await sleep(200);
    const logo = q('.sked-dialog img');
    ok(logo && (logo.naturalWidth === 128 || !w.document.body.offsetWidth), 'and the logo');
    ok(!/Browser:/.test(q('.sked-dialog-body').textContent), 'but no browser if sked does not tell it');
    const aboutWidth = q('.sked-dialog').offsetWidth;
    button('OK').click();
    await sleep(30);
    {
      const getConfig = w.Bridge.getConfig, lines = [];
      const widths = [];
      for (const how of ['auto', 'chosen', 'next', 'missing']) {
        w.Bridge.getConfig = async () => ({ ok: true, engine: { name: 'Microsoft Edge', how, chosen: how === 'auto' ? '' : 'Google Chrome' } });
        await menu('help', 'about');
        for (let n = 0; n < 60 && !dialogs(); n++) await sleep(50);
        lines.push((/Browser: .*/.exec(q('.sked-dialog-body').textContent) || [''])[0]);
        widths.push(q('.sked-dialog').offsetWidth);
        button('OK').click();
        await sleep(30);
      }
      w.Bridge.getConfig = getConfig;
      ok(lines.join('|') === 'Browser: Microsoft Edge (chosen by Sked)|Browser: Microsoft Edge (your choice)|' +
         'Browser: Microsoft Edge (next start: Google Chrome)|Browser: Microsoft Edge (Google Chrome is not available)',
         'otherwise it shows the browser and whose choice it is');
      ok(widths.every(x => x === aboutWidth), 'and is as wide as before (' + aboutWidth + '; ' + widths.join(', ') + ')');
    }
    while (q('.tab')) {
      ctrl('w');
      await sleep(30);
      if (dialogs()) { button('Discard').click(); await sleep(30); }
    }
    ok(q('#statusbar').classList.contains('no-tab'), 'without a tab its indicators are hidden');
    await pick('view', 'linenumbers');
    bar('view').querySelector('button').click();
    ok(!bar('view').querySelector('[data-cmd=linenumbers]').className, 'but the settings can still be changed');
    key(w, 'Escape');
    await api('config/reset');
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = uiRegression;
  else global.uiRegression = uiRegression;
})(typeof window !== 'undefined' ? window : globalThis);
