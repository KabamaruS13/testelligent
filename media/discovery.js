// @ts-check
/* The Test Discovery page. The extension sends everything it shows; the page keeps what is open and the filter. */
(function () {
  // @ts-ignore
  const vscode = acquireVsCodeApi();
  const view = Object.assign({ open: {}, filter: '' }, vscode.getState() || {});
  const saveView = () => vscode.setState(view);
  const send = (msg) => vscode.postMessage(msg);
  /** @type {any} */
  let state;

  /** @param {string} tag @param {Record<string, any>} [props] @param {any[]} [kids] */
  function h(tag, props, kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids || []) if (c !== null && c !== undefined && c !== false) el.append(c);
    return el;
  }
  const icon = (name, cls = '') => h('span', { class: `codicon codicon-${name} ${cls}`.trim(), 'aria-hidden': 'true' });
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const fileLink = (file, text) => h('button', { class: 'link', title: `Open ${file}`, onClick: () => send({ type: 'openFile', file }) }, [text]);

  /** A section that stays open or closed when the page is drawn again. */
  function section(key, cls, openAtFirst, head, body) {
    const open = view.open[key] ?? openAtFirst;
    const el = h('details', { class: cls, open }, [h('summary', {}, [icon('chevron-right'), ...head])]);
    let filled = false;
    const fill = () => { if (!filled) { filled = true; el.append(body()); } };
    if (open) fill();
    el.addEventListener('toggle', () => { if (el.open) fill(); if (el.open !== (view.open[key] ?? openAtFirst)) { view.open[key] = el.open; saveView(); } });
    return el;
  }

  // ---------- layout ----------
  const app = document.getElementById('app');
  const answer = h('div', { 'aria-live': 'polite' });
  const openButton = h('button', { class: 'action', onClick: () => send({ type: 'explainOpen' }) });
  const filter = h('input', { type: 'search', placeholder: 'Filter projects', 'aria-label': 'Filter projects', spellcheck: 'false' });
  filter.value = view.filter;
  filter.addEventListener('input', () => { view.filter = filter.value; saveView(); renderProjects(); });
  const foundTitle = h('h2');
  const projects = h('div');
  app.append(
    h('div', { class: 'top' }, [
      h('div', {}, [h('h1', { text: 'Test Discovery' }), h('p', { class: 'muted', text: 'What Testelligent found in this workspace, and the rules it went by.' })]),
      h('button', { class: 'action', onClick: () => send({ type: 'refresh' }) }, ['Find Tests Again']),
    ]),
    h('section', { class: 'check', 'aria-label': 'Check a file' }, [
      h('h2', { text: 'Missing a test?' }),
      h('p', { class: 'muted', text: 'Pick its file to see what decides whether its tests are listed.' }),
      h('div', { class: 'buttons' }, [h('button', { class: 'action primary', onClick: () => send({ type: 'choose' }) }, ['Choose a File…']), openButton]),
      answer,
    ]),
    h('div', { class: 'found-head' }, [foundTitle, filter]),
    projects);

  // ---------- one file ----------
  function renderFile() {
    openButton.textContent = state.openFile ? `Check ${state.openFile}` : 'Check the Open File';
    openButton.disabled = !state.openFile;
    const f = state.file;
    if (!f) { answer.replaceChildren(); return; }
    const listed = f.tests > 0;
    answer.replaceChildren(h('div', { class: 'answer' }, [
      h('div', { class: 'answer-head' }, [fileLink(f.file, f.shown), h('button', { class: 'icon', title: 'Close', 'aria-label': 'Close the answer', onClick: () => send({ type: 'explain' }) }, [icon('close')])]),
      h('div', { class: 'verdict' }, [icon(listed ? 'pass-filled' : 'circle-slash', listed ? 'ok' : 'bad'), h('span', { text: f.summary })]),
      ...f.answers.flatMap(a => [
        f.answers.length > 1 ? h('div', { class: 'language', text: a.language }) : null,
        h('ul', { class: 'checks' }, a.checks.map(c => h('li', {}, [
          h('span', { class: `codicon codicon-${c.ok ? 'check' : 'close'} ${c.ok ? 'ok' : 'bad'}`, role: 'img', 'aria-label': c.ok ? 'Yes' : 'No' }),
          h('div', {}, [h('span', { text: c.text + ' ' }), c.file ? fileLink(c.file, 'Open') : null, c.hint ? h('div', { class: 'hint', text: c.hint }) : null]),
        ]))),
      ]).filter(Boolean),
    ]));
  }

  // ---------- projects ----------
  const from = (s) => s.kind === 'setting' ? h('button', { class: 'link', title: 'Open this setting', onClick: () => send({ type: 'setting', key: s.setting }) }, [s.label])
    : s.file ? fileLink(s.file, s.label) : h('span', { class: 'muted', text: s.label });

  function projectBody(p) {
    const max = 300;
    return h('div', { class: 'body' }, [
      h('table', {}, [h('tbody', {}, p.rules.map(r => h('tr', {}, [h('th', { scope: 'row', text: r.name }), h('td', {}, r.values.map(v => h('code', { text: v }))), h('td', { class: 'from' }, [from(r.source)])])))]),
      p.notes.length ? h('ul', { class: 'notes' }, p.notes.map(n => h('li', {}, [icon('warning'), h('span', { text: n })]))) : null,
      p.files.length ? section(`files ${p.path}`, 'files', false, [h('span', { text: `${plural(p.files.length, 'file')} with tests` })], () => h('ul', {}, [
        ...p.files.slice(0, max).map(f => h('li', {}, [fileLink(f.file, f.shown), h('span', { class: 'muted', text: plural(f.tests, 'test') })])),
        p.files.length > max ? h('li', { class: 'muted', text: `and ${p.files.length - max} more` }) : null,
      ])) : h('p', { class: 'muted', text: 'No tests were found in its files.' }),
    ]);
  }

  function renderProjects() {
    const all = state.report.languages.flatMap(l => l.projects);
    const tests = all.reduce((n, p) => n + p.tests, 0);
    foundTitle.textContent = all.length ? `${plural(all.length, 'test project')}, ${plural(tests, 'test')}` : 'No test projects found';
    filter.hidden = all.length < 6;
    const words = (filter.hidden ? '' : view.filter).toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (l, p) => { const text = `${l.label} ${p.name} ${p.folder} ${p.framework || ''}`.toLowerCase(); return words.every(w => text.includes(w)); };
    const out = [];
    for (const l of state.report.languages) {
      const shown = l.projects.filter(p => matches(l, p));
      if (!shown.length) continue;
      out.push(h('div', { class: 'lang' }, [h('h3', { text: l.label }), h('span', { class: 'muted', title: l.skipped.join(', '), text: `Left out: folders named ${l.skipped.slice(0, 4).join(', ')}${l.skipped.length > 4 ? ` and ${l.skipped.length - 4} more` : ''}` })]));
      for (const p of shown) out.push(section(p.path, 'project', all.length <= 2, [
        h('span', { class: 'name', text: p.name }), h('span', { class: 'muted folder', title: p.folder, text: [p.framework, p.folder === '.' ? '' : p.folder].filter(Boolean).join(' · ') }),
        p.notes.length ? h('span', { class: 'codicon codicon-warning', title: plural(p.notes.length, 'note'), role: 'img', 'aria-label': plural(p.notes.length, 'note') }) : null,
        h('span', { class: 'muted count', text: plural(p.tests, 'test') }),
      ], () => projectBody(p)));
    }
    if (all.length && !out.length) out.push(h('p', { class: 'muted', text: `No project matches "${view.filter}".` }));
    const none = state.report.languages.filter(l => !l.off && !l.projects.length).map(l => l.label);
    const off = state.report.languages.filter(l => l.off).map(l => l.label);
    const others = [];
    if (!state.workspace) others.push(h('p', { class: 'muted', text: 'Open a folder to look for tests.' }));
    else if (none.length) others.push(h('p', { class: 'muted', text: `Nothing found for ${none.join(', ')}.` }));
    if (off.length) others.push(h('p', { class: 'muted' }, [`Switched off: ${off.join(', ')} (`, from({ kind: 'setting', label: 'testelligent.disabledLanguages', setting: 'disabledLanguages' }), ').']));
    if (others.length && !words.length) out.push(h('div', { class: 'others' }, others));
    projects.replaceChildren(...out);
  }

  window.addEventListener('message', (e) => {
    if (e.data.type !== 'state') return;
    state = e.data;
    renderFile();
    renderProjects();
  });
  send({ type: 'ready' });
})();
