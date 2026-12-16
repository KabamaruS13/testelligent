// @ts-check
/* The Unit Tests panel. Plain DOM; the extension sends the whole state, the panel keeps only view state. */
(function () {
  // @ts-ignore
  const vscode = acquireVsCodeApi();
  const ROW = 22;
  /** @type {any} */
  let state;
  const view = Object.assign({ expanded: {}, selection: {}, anchor: {}, split: 0.45, envWidth: 320 }, vscode.getState() || {});
  const saveView = () => vscode.setState(view);
  const send = (msg) => vscode.postMessage(msg);

  /** @param {string} tag @param {Record<string, any>} [props] @param {(Node|string|null|undefined|false)[]} [kids] */
  function h(tag, props, kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'style') el.style.cssText = v; // the CSP blocks style attributes, not CSSOM
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids || []) if (c !== null && c !== undefined && c !== false) el.append(c);
    return el;
  }
  const icon = (name, cls = '') => h('span', { class: `codicon codicon-${name} ${cls}`.trim(), 'aria-hidden': 'true' });

  const statusIcon = {
    passed: ['pass', 'st-passed', 'Passed'],
    failed: ['error', 'st-failed', 'Failed'],
    skipped: ['circle-slash', 'st-skipped', 'Ignored'],
    none: ['circle-large-outline', 'st-none', 'Not run'],
    queued: ['history', 'st-queued', 'Queued'],
    running: ['loading', 'st-running codicon-modifier-spin', 'Running'],
    inconclusive: ['question', 'st-inconclusive', 'Inconclusive'],
  };
  const kindIcon = { project: 'project', namespace: 'symbol-namespace', class: 'symbol-class', category: 'tag' };
  const status = (s, outdated) => {
    const [name, cls, title] = statusIcon[s] || statusIcon.none;
    return h('span', { class: `codicon codicon-${name} status ${cls}${outdated ? ' outdated' : ''}`, title: outdated ? `${title} (outdated: the code changed since)` : title });
  };

  function formatMs(ms) {
    if (ms === undefined || ms === null) return '';
    if (ms < 1) return '< 1 ms';
    if (ms < 1000) return `${Math.round(ms)} ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`;
    return `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;
  }

  const tabKey = () => state.active || '';
  const selection = () => (view.selection[tabKey()] = view.selection[tabKey()] || []);
  const isExpanded = (n) => {
    const v = view.expanded[tabKey() + '\n' + n.id];
    if (v !== undefined) return v;
    return n.kind !== 'test' && n.kind !== 'outcome' ? true : n.kind === 'outcome';
  };
  const setExpanded = (n, open) => { view.expanded[tabKey() + '\n' + n.id] = open; saveView(); };

  /** Visible rows: the tree flattened by expansion. */
  let rows = [];
  function flatten() {
    rows = [];
    const visit = (nodes, depth) => {
      for (const n of nodes) {
        rows.push({ node: n, depth });
        if (n.children && n.children.length && isExpanded(n)) visit(n.children, depth + 1);
      }
    };
    visit(state.tree, 0);
  }

  // ---------- layout ----------
  const app = document.getElementById('app');
  const tabs = h('div', { class: 'tabs', role: 'tablist' });
  const toolbar = h('div', { class: 'toolbar' });
  const statusBar = h('div', { class: 'statusbar' });
  const treeScroll = h('div', { class: 'tree', tabindex: '0', role: 'tree', 'aria-label': 'Tests' });
  const treeSpacer = h('div', { class: 'spacer' });
  treeScroll.append(treeSpacer);
  const splitter = h('div', { class: 'splitter', title: 'Drag to resize' });
  const details = h('div', { class: 'details', tabindex: '-1' });
  const envSplitter = h('div', { class: 'splitter env-splitter' });
  const env = h('div', { class: 'env' });
  const main = h('div', { class: 'main' }, [treeScroll, splitter, details, envSplitter, env]);
  const empty = h('div', { class: 'empty' });
  const menu = h('div', { class: 'menu', role: 'menu', hidden: true });
  app.append(tabs, toolbar, statusBar, main, empty, menu);

  // ---------- tabs ----------
  function renderTabs() {
    tabs.replaceChildren(...state.tabs.map(t => {
      const active = t.id === state.active;
      const tab = h('div', {
        class: `tab${active ? ' active' : ''}`, role: 'tab', 'aria-selected': active ? 'true' : 'false', title: t.id ? `${t.name}\nDouble-click to rename` : 'All tests in the workspace',
        onClick: () => send({ type: 'tab', id: t.id }),
        onDblclick: () => t.id && send({ type: 'renameSession', id: t.id }),
        onAuxclick: (e) => { if (e.button === 1 && t.id) send({ type: 'closeTab', id: t.id }); },
      }, [
        icon(t.id ? 'beaker' : 'list-tree'),
        h('span', { class: 'tab-name', text: t.name }),
        t.locked ? icon('lock', 'tab-lock') : null,
        t.id ? h('button', { class: 'icon tab-close', title: 'Close Session', 'aria-label': `Close ${t.name}`, onClick: (e) => { e.stopPropagation(); send({ type: 'closeTab', id: t.id }); } }, [icon('close')]) : null,
      ]);
      return tab;
    }), h('button', { class: 'icon', title: 'New Session', 'aria-label': 'New Session', onClick: () => send({ type: 'newSession' }) }, [icon('add')]));
  }

  // ---------- toolbar ----------
  const button = (name, title, onClick, opts = {}) => h('button', { class: `icon${opts.active ? ' on' : ''}`, title, 'aria-label': title, disabled: opts.disabled, 'aria-pressed': opts.pressed, onClick }, [icon(name, opts.cls)]);
  let searchBox;
  let searchTimer;
  function renderToolbar() {
    const running = state.running;
    const sel = selection();
    const session = state.tabs.find(t => t.id === state.active && t.id);
    const chips = ['failed', 'passed', 'skipped', 'none'].map(key => {
      const n = state.counts[key];
      const on = state.filter[key];
      const [name, cls, title] = statusIcon[key];
      return h('button', {
        class: `chip${on ? ' on' : ''}`, 'aria-pressed': on ? 'true' : 'false',
        title: `${on ? 'Hide' : 'Show'} ${title.toLowerCase()} tests (Alt+click: show only these)`,
        onClick: (e) => send({ type: e.altKey ? 'showOnly' : 'filter', key }),
      }, [h('span', { class: `codicon codicon-${name} ${cls}` }), h('span', { text: String(n) })]);
    });
    if (!searchBox) {
      searchBox = h('input', { type: 'search', class: 'search', placeholder: 'Search tests', 'aria-label': 'Search tests', spellcheck: 'false' });
      searchBox.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => send({ type: 'search', text: searchBox.value }), 150); });
      searchBox.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); treeScroll.focus(); } });
    }
    if (document.activeElement !== searchBox) searchBox.value = state.search;
    const group = h('select', { class: 'groupby', title: 'Group by', 'aria-label': 'Group by', onChange: (e) => send({ type: 'groupBy', value: e.target.value }) },
      state.groupByOptions.map(o => h('option', { value: o.value, selected: o.value === state.groupBy, text: o.label })));
    toolbar.replaceChildren(...[
      button('run', sel.length ? 'Run Selected Tests (Enter)' : 'Run Selected Tests', () => runSelected(false), { disabled: !sel.length, cls: 'run' }),
      button('debug-alt', 'Debug Selected Tests', () => runSelected(true), { disabled: !sel.length, cls: 'debug' }),
      button('run-all', session ? 'Run All Tests in Session' : 'Run All Tests', () => send({ type: 'runAll', debug: false }), { cls: 'run' }),
      button('run-errors', 'Rerun Failed Tests', () => send({ type: 'rerunFailed' }), { disabled: !state.counts.failed }),
      button('debug-stop', 'Stop', () => send({ type: 'stop' }), { disabled: !running, cls: running ? 'stop' : '' }),
      h('span', { class: 'sep' }),
      h('label', { class: 'grouplabel' }, [icon('group-by-ref-type'), group]),
      h('span', { class: 'sep' }),
      ...chips,
      h('span', { class: 'sep' }),
      searchBox,
      h('span', { class: 'grow' }),
      session ? button(session.locked ? 'lock' : 'unlock', session.locked ? 'Unlock Session (runs from the editor will reuse it)' : 'Lock Session (runs from the editor will open a new session)', () => send({ type: 'lock', id: session.id, locked: !session.locked }), { active: session.locked, pressed: session.locked ? 'true' : 'false' }) : null,
      button('symbol-variable', 'Environment Variables', () => send({ type: 'toggleEnv' }), { active: state.envOpen, pressed: state.envOpen ? 'true' : 'false' }),
      button('expand-all', 'Expand All', () => expandAll(true)),
      button('collapse-all', 'Collapse All', () => expandAll(false)),
      button('refresh', 'Find Tests Again', () => send({ type: 'refresh' })),
      button('search-fuzzy', 'Test Discovery: What Was Found and Why', () => send({ type: 'showDiscovery' })),
      button('output', 'Show Run Output', () => send({ type: 'showOutput' })),
    ].filter(Boolean));
  }

  function renderStatus() {
    const c = state.counts;
    const parts = [];
    if (state.running && state.progress) {
      const pct = state.progress.total ? Math.round((state.progress.done / state.progress.total) * 100) : 0;
      statusBar.className = `statusbar running${c.failed ? ' has-failed' : ''}`;
      statusBar.style.setProperty('--progress', pct + '%');
      parts.push(`Running: ${state.progress.done} of ${state.progress.total} tests done`);
    } else {
      statusBar.className = `statusbar${c.failed ? ' has-failed' : c.passed && !c.none ? ' all-passed' : ''}`;
      statusBar.style.setProperty('--progress', c.total && (c.failed || c.passed || c.skipped) ? '100%' : '0%');
    }
    const counts = [];
    if (c.failed) counts.push(`${c.failed} failed`);
    if (c.passed) counts.push(`${c.passed} passed`);
    if (c.skipped) counts.push(`${c.skipped} ignored`);
    if (c.none) counts.push(`${c.none} not run`);
    const summary = `${counts.join(', ') || 'No tests'}${c.total ? ` of ${c.total} test${c.total === 1 ? '' : 's'}` : ''}`;
    parts.push(summary);
    if (!state.running && state.lastRun) parts.push(`last run ${formatMs(state.lastRun.ms)}`);
    if (!state.running && state.lastRun && state.lastRun.buildFailed) parts.push(`build failed: ${state.lastRun.buildFailed.join(', ')}`);
    statusBar.replaceChildren(h('div', { class: 'bar' }), h('span', { class: 'summary', text: parts.join(' · '), role: 'status' }));
  }

  // ---------- tree ----------
  function renderTree() {
    flatten();
    treeSpacer.style.height = rows.length * ROW + 'px';
    drawRows();
  }

  function drawRows() {
    const top = treeScroll.scrollTop;
    const height = treeScroll.clientHeight || 400;
    const first = Math.max(0, Math.floor(top / ROW) - 5);
    const last = Math.min(rows.length, Math.ceil((top + height) / ROW) + 5);
    const sel = new Set(selection());
    const focus = view.anchor[tabKey()];
    const els = [];
    for (let i = first; i < last; i++) {
      const { node, depth } = rows[i];
      const hasKids = node.children && node.children.length;
      const open = hasKids && isExpanded(node);
      const el = h('div', {
        class: `row${sel.has(node.id) ? ' selected' : ''}${focus === node.id ? ' focused' : ''} k-${node.kind}`,
        role: 'treeitem', 'aria-level': depth + 1, 'aria-expanded': hasKids ? String(!!open) : undefined, 'aria-selected': sel.has(node.id) ? 'true' : 'false',
        style: `top:${i * ROW}px;padding-left:${6 + depth * 16}px`, 'data-index': i,
      }, [
        h('span', { class: `twistie codicon ${hasKids ? (open ? 'codicon-chevron-down' : 'codicon-chevron-right') : ''}`, 'data-toggle': hasKids ? '1' : undefined }),
        status(node.status, node.outdated),
        node.gherkin && node.kind === 'class' ? icon('book', 'kind') : node.isFile ? icon('file-code', 'kind') : node.isFolder ? icon('folder', 'kind') : kindIcon[node.kind] ? icon(kindIcon[node.kind], 'kind') : null,
        h('span', { class: 'label', text: node.label, title: node.label }),
        node.detail ? h('span', { class: 'detail', text: node.detail }) : null,
        node.kind !== 'test' && node.kind !== 'case' ? h('span', { class: 'detail', text: `${node.tests} test${node.tests === 1 ? '' : 's'}` }) : null,
        h('span', { class: 'duration', text: formatMs(node.durationMs) }),
      ]);
      els.push(el);
    }
    treeScroll.replaceChildren(treeSpacer, ...els);
  }
  treeScroll.addEventListener('scroll', () => requestAnimationFrame(drawRows));
  new ResizeObserver(() => drawRows()).observe(treeScroll);

  const rowAt = (target) => { const r = target.closest('.row'); return r ? rows[Number(r.dataset.index)] : undefined; };

  function select(id, e) {
    const key = tabKey();
    let sel = selection();
    if (e && (e.metaKey || e.ctrlKey)) sel = sel.includes(id) ? sel.filter(x => x !== id) : [...sel, id];
    else if (e && e.shiftKey && view.anchor[key]) {
      const a = rows.findIndex(r => r.node.id === view.anchor[key]);
      const b = rows.findIndex(r => r.node.id === id);
      if (a >= 0 && b >= 0) sel = rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(r => r.node.id);
      else sel = [id];
    } else sel = [id];
    view.selection[key] = sel;
    if (!(e && e.shiftKey)) view.anchor[key] = id;
    saveView();
    send({ type: 'select', id });
    drawRows();
    renderToolbar();
  }

  treeScroll.addEventListener('mousedown', (e) => {
    const r = rowAt(e.target);
    if (!r) return;
    if (e.target.dataset && e.target.dataset.toggle) { setExpanded(r.node, !isExpanded(r.node)); renderTree(); return; }
    if (e.button === 2 && selection().includes(r.node.id)) return;
    select(r.node.id, e);
  });
  treeScroll.addEventListener('dblclick', (e) => {
    const r = rowAt(e.target);
    if (!r || (e.target.dataset && e.target.dataset.toggle)) return;
    if (r.node.canOpen) send({ type: 'open', id: r.node.id });
    else if (r.node.children && r.node.children.length) { setExpanded(r.node, !isExpanded(r.node)); renderTree(); }
  });
  treeScroll.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const r = rowAt(e.target);
    if (r && !selection().includes(r.node.id)) select(r.node.id);
    if (selection().length) openMenu(e.clientX, e.clientY);
  });
  treeScroll.addEventListener('keydown', (e) => {
    const key = tabKey();
    const i = rows.findIndex(r => r.node.id === view.anchor[key]);
    const cur = rows[i];
    const go = (j) => { const r = rows[Math.max(0, Math.min(rows.length - 1, j))]; if (r) { select(r.node.id, e.shiftKey ? e : undefined); reveal(rows.indexOf(r)); } };
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); go(i < 0 ? 0 : i + 1); break;
      case 'ArrowUp': e.preventDefault(); go(i < 0 ? 0 : i - 1); break;
      case 'Home': e.preventDefault(); go(0); break;
      case 'End': e.preventDefault(); go(rows.length - 1); break;
      case 'PageDown': e.preventDefault(); go(i + Math.floor(treeScroll.clientHeight / ROW)); break;
      case 'PageUp': e.preventDefault(); go(i - Math.floor(treeScroll.clientHeight / ROW)); break;
      case 'ArrowRight':
        e.preventDefault();
        if (cur && cur.node.children && cur.node.children.length) { if (!isExpanded(cur.node)) { setExpanded(cur.node, true); renderTree(); } else go(i + 1); }
        break;
      case 'ArrowLeft':
        e.preventDefault();
        if (cur && cur.node.children && cur.node.children.length && isExpanded(cur.node)) { setExpanded(cur.node, false); renderTree(); }
        else if (cur) { for (let j = i - 1; j >= 0; j--) if (rows[j].depth < cur.depth) { go(j); break; } }
        break;
      case 'Enter': e.preventDefault(); runSelected(e.shiftKey); break;
      case 'F4': e.preventDefault(); if (cur && cur.node.canOpen) send({ type: 'open', id: cur.node.id }); break;
      case 'Delete': case 'Backspace': if (state.active) { e.preventDefault(); send({ type: 'removeFromSession', ids: selection() }); } break;
      case 'a': if (e.metaKey || e.ctrlKey) { e.preventDefault(); view.selection[key] = rows.map(r => r.node.id); saveView(); drawRows(); renderToolbar(); } break;
      case 'ContextMenu': e.preventDefault(); { const el = treeScroll.querySelector('.row.focused'); const b = el ? el.getBoundingClientRect() : treeScroll.getBoundingClientRect(); openMenu(b.left + 24, b.bottom); } break;
    }
  });
  function reveal(i) {
    const top = i * ROW;
    if (top < treeScroll.scrollTop) treeScroll.scrollTop = top;
    else if (top + ROW > treeScroll.scrollTop + treeScroll.clientHeight) treeScroll.scrollTop = top + ROW - treeScroll.clientHeight;
  }
  function runSelected(debug) {
    const ids = selection();
    if (ids.length) send({ type: 'run', ids, debug });
  }
  function expandAll(open) {
    const visit = (nodes) => { for (const n of nodes) if (n.children && n.children.length) { view.expanded[tabKey() + '\n' + n.id] = open; visit(n.children); } };
    visit(state.tree);
    saveView();
    renderTree();
  }

  // ---------- context menu ----------
  function openMenu(x, y) {
    const ids = selection();
    const first = rows.find(r => r.node.id === ids[0]);
    const items = [
      ['run', 'Run', () => runSelected(false), 'Enter'],
      ['debug-alt', 'Debug', () => runSelected(true), 'Shift+Enter'],
      null,
      first && first.node.canOpen ? ['go-to-file', 'Go to Source', () => send({ type: 'open', id: first.node.id }), 'F4'] : null,
      ['add', 'Append to Session…', () => send({ type: 'append', ids })],
      state.active ? ['remove', 'Remove from Session', () => send({ type: 'removeFromSession', ids }), 'Delete'] : null,
      null,
      first ? ['copy', 'Copy Name', () => send({ type: 'copy', text: first.node.label })] : null,
    ].filter((x, i, a) => x !== null || (i > 0 && a[i - 1] !== null));
    menu.replaceChildren(...items.filter(x => x !== undefined).map(it => it ? h('button', { class: 'menu-item', role: 'menuitem', onClick: () => { closeMenu(); it[2](); } }, [icon(it[0]), h('span', { text: it[1] }), it[3] ? h('span', { class: 'key', text: it[3] }) : null]) : h('div', { class: 'menu-sep' })));
    menu.hidden = false;
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.min(x, window.innerWidth - r.width - 4) + 'px';
    menu.style.top = Math.min(y, window.innerHeight - r.height - 4) + 'px';
    const firstItem = menu.querySelector('button');
    if (firstItem) firstItem.focus();
  }
  function closeMenu() { menu.hidden = true; }
  document.addEventListener('mousedown', (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); });
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('button')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { closeMenu(); treeScroll.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  });
  window.addEventListener('blur', closeMenu);

  // ---------- details ----------
  function line(parts) {
    return h('div', { class: 'line' }, parts.map(p => p.file
      ? h('a', { href: '#', class: 'link', title: `Open ${p.file}:${p.line}`, onClick: (e) => { e.preventDefault(); send({ type: 'openLocation', file: p.file, line: p.line }); } }, [p.text])
      : document.createTextNode(p.text)));
  }
  function renderDetails() {
    const d = state.details;
    if (!d) {
      details.replaceChildren(h('div', { class: 'placeholder', text: state.tree.length ? 'Select a test to see its result and output.' : '' }));
      return;
    }
    const header = h('div', { class: 'details-head' }, [
      status(d.status, d.outdated),
      h('span', { class: 'title', text: d.title, title: d.title }),
      d.duration ? h('span', { class: 'duration', text: formatMs(d.duration) }) : null,
      d.outdated ? h('span', { class: 'badge', text: 'outdated' }) : null,
      d.canOpen ? h('button', { class: 'icon', title: 'Go to Source (F4)', 'aria-label': 'Go to Source', onClick: () => send({ type: 'open', id: state.selected }) }, [icon('go-to-file')]) : null,
    ]);
    const body = h('div', { class: 'details-body' });
    for (const s of d.sections) {
      const block = h('div', { class: `section${s.tone ? ' ' + s.tone : ''}` }, [
        s.title ? h('div', { class: 'section-title', text: s.title }) : null,
        s.lines.length ? h('pre', {}, s.lines.map(line)) : null,
      ]);
      body.append(block);
    }
    if (d.failed && d.failed.length) {
      body.append(h('div', { class: 'section' }, [h('div', { class: 'section-title', text: 'Failed tests' }),
        h('ul', { class: 'failed-list' }, d.failed.map(f => h('li', {}, [
          h('a', { href: '#', class: 'link', onClick: (e) => { e.preventDefault(); selectRef(f.ref); } }, [f.label]),
          f.message ? h('span', { class: 'muted', text: ' — ' + f.message }) : null,
        ])))]));
    }
    details.replaceChildren(header, body);
  }
  /** Selects the first row standing for a ref, expanding its parents. */
  function selectRef(ref) {
    const path = [];
    const find = (nodes) => { for (const n of nodes) { path.push(n); if (n.ref === ref) return true; if (n.children && find(n.children)) return true; path.pop(); } return false; };
    if (!find(state.tree)) return;
    for (const n of path.slice(0, -1)) setExpanded(n, true);
    renderTree();
    const target = path[path.length - 1];
    select(target.id);
    reveal(rows.findIndex(r => r.node.id === target.id));
  }

  // ---------- environment variables ----------
  let envSignature = '';
  function renderEnv() {
    main.classList.toggle('env-open', !!state.envOpen);
    if (!state.envOpen) { envSignature = ''; return; }
    const sig = JSON.stringify(state.env);
    if (sig === envSignature && env.childElementCount) return;
    if (env.contains(document.activeElement) && env.childElementCount && envSignature) { envSignature = sig; return; } // do not disturb typing
    envSignature = sig;
    const table = (scope, title, hint, vars) => {
      const list = vars.map(v => ({ ...v }));
      const commit = () => send({ type: 'env', scope, vars: list });
      let timer;
      const later = () => { clearTimeout(timer); timer = setTimeout(commit, 300); };
      const rowsEl = h('div', { class: 'env-rows' });
      const drawRowsEnv = () => {
        rowsEl.replaceChildren(...list.map((v, i) => h('div', { class: `env-row${v.enabled ? '' : ' disabled'}` }, [
          h('input', { type: 'checkbox', checked: v.enabled, title: v.enabled ? 'Turn off' : 'Turn on', 'aria-label': `Use ${v.name || 'variable'}`, onChange: (e) => { v.enabled = e.target.checked; commit(); drawRowsEnv(); } }),
          h('input', { type: 'text', class: 'env-name', value: v.name, placeholder: 'NAME', spellcheck: 'false', 'aria-label': 'Name', onInput: (e) => { v.name = e.target.value; later(); } }),
          h('span', { class: 'eq', text: '=' }),
          h('input', { type: 'text', class: 'env-value', value: v.value, placeholder: 'value', spellcheck: 'false', 'aria-label': `Value of ${v.name || 'variable'}`, onInput: (e) => { v.value = e.target.value; later(); } }),
          h('button', { class: 'icon', title: 'Remove', 'aria-label': `Remove ${v.name || 'variable'}`, onClick: () => { list.splice(i, 1); commit(); drawRowsEnv(); } }, [icon('trash')]),
        ])));
      };
      drawRowsEnv();
      const add = h('button', { class: 'link-button', onClick: () => {
        list.push({ name: '', value: '', enabled: true });
        drawRowsEnv();
        const inputs = rowsEl.querySelectorAll('.env-name');
        inputs[inputs.length - 1].focus();
      } }, [icon('add'), h('span', { text: 'Add variable' })]);
      return h('div', { class: 'env-section' }, [h('div', { class: 'section-title', text: title }), h('div', { class: 'muted hint', text: hint }), rowsEl, add]);
    };
    const parts = [h('div', { class: 'env-head' }, [icon('symbol-variable'), h('span', { text: 'Environment Variables' }), h('span', { class: 'grow' }),
      h('button', { class: 'icon', title: 'Close', 'aria-label': 'Close environment variables', onClick: () => send({ type: 'toggleEnv' }) }, [icon('close')])])];
    parts.push(table('workspace', 'Workspace', 'Passed to every run and debug session in this workspace.', state.env.workspace));
    if (state.env.session) parts.push(table(state.env.session.id, `Session: ${state.env.session.name}`, 'Added to the workspace variables for this session; same names override them.', state.env.session.vars));
    else parts.push(h('div', { class: 'muted hint', text: 'Open a session tab to set variables for that session only.' }));
    env.replaceChildren(...parts);
  }

  // ---------- empty states ----------
  function renderEmpty() {
    let text = '';
    if (state.noProjects) text = 'No test projects found. Testelligent looks for .NET projects (xUnit, NUnit, MSTest, Reqnroll), Gradle and Maven modules (JUnit, TestNG, Kotest, Cucumber), Python tests (pytest, unittest, behave), npm packages that use Jest, Vitest, Mocha, Playwright Test or Cucumber.js, Swift packages (XCTest, Swift Testing) and Go modules (go test, testify, godog).';
    else if (state.sessionEmpty) text = 'This session is empty. Run tests from the Explorer tab or the editor, or use "Append to Session" on tests in the Explorer.';
    else if (!state.tree.length) text = state.search ? `No tests match "${state.search}".` : 'No tests match the filter.';
    empty.replaceChildren(text, ...(state.noProjects ? [h('p', {}, [h('a', { class: 'link', href: '#', role: 'button', text: 'Show why a file is not found', onClick: (e) => { e.preventDefault(); send({ type: 'showDiscovery' }); } })])] : []));
    empty.hidden = !text;
    main.classList.toggle('no-tree', !!text && (state.noProjects || state.sessionEmpty));
  }

  // ---------- resizing ----------
  function applySplit() {
    main.style.setProperty('--tree', Math.round(view.split * 100) + '%');
    main.style.setProperty('--env', view.envWidth + 'px');
  }
  function drag(el, onMove) {
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const move = (ev) => onMove(ev);
      const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); saveView(); };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }
  drag(splitter, (e) => {
    const r = main.getBoundingClientRect();
    if (main.classList.contains('stacked')) return;
    view.split = Math.max(0.15, Math.min(0.85, (e.clientX - r.left) / r.width));
    applySplit();
  });
  drag(envSplitter, (e) => {
    const r = main.getBoundingClientRect();
    view.envWidth = Math.max(220, Math.min(r.width * 0.7, r.right - e.clientX));
    applySplit();
  });
  new ResizeObserver(() => main.classList.toggle('stacked', main.clientWidth < 640)).observe(main);
  applySplit();

  // ---------- messages ----------
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m.type !== 'state') return;
    state = m;
    // Drop selections of nodes that are gone.
    const ids = new Set();
    const visit = (nodes) => { for (const n of nodes) { ids.add(n.id); if (n.children) visit(n.children); } };
    visit(state.tree);
    view.selection[tabKey()] = selection().filter(id => ids.has(id));
    renderTabs();
    renderToolbar();
    renderStatus();
    renderTree();
    renderDetails();
    renderEnv();
    renderEmpty();
  });
  send({ type: 'ready' });
})();
