(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const search = $('#search'), input = $('#query'), results = $('#results'), status = $('#search-status');
  const help = $('#shortcuts'), singleKeys = $('#single-keys'), themeButton = $('#theme-toggle');
  const main = $('#main'), readerStatus = $('#reader-status');
  let indexPromise, version = 0, selected = -1, utilityOrigin, prefix = '', prefixTimer;
  try { singleKeys.checked = localStorage.getItem('forest-single-keys') !== 'off'; } catch { /* Use defaults. */ }
  singleKeys.addEventListener('change', () => {
    try { localStorage.setItem('forest-single-keys', singleKeys.checked ? 'on' : 'off'); } catch { /* Session only. */ }
  });
  function announce(message) { readerStatus.textContent = message; }
  // A code block or equation only needs a tab stop when it can scroll.
  const scrollable = new ResizeObserver(entries => {
    for (const { target } of entries) {
      target.tabIndex = target.scrollWidth > target.clientWidth + 1 ? 0 : -1;
    }
  });
  function scrollLine(event) {
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    // Mobile WebKit can focus an overflowing block without scrolling it
    // in response to the hardware arrow keys.
    event.preventDefault();
    event.target.scrollBy(event.key === 'ArrowLeft' ? -48 : 48, 0);
  }
  function renderMath(root) {
    if (window.katex) root.querySelectorAll('.org-math').forEach(node => {
      try { katex.render(node.dataset.tex, node, { displayMode:node.dataset.display === 'true', throwOnError:false, trust:false }); }
      catch { /* Keep original Org math when unsupported. */ }
    });
    root.querySelectorAll('pre, .katex-display, .org-math[data-display=false]>.katex').forEach(node => {
      scrollable.observe(node);
      node.addEventListener('keydown', scrollLine);
    });
  }
  // Read the same published pages nginx serves. Only load a body when requested.
  const notePages = new Map(), previews = new WeakMap(), expanders = new WeakMap();
  let previewSerial = 0;
  function noteURL(link) {
    if (!link?.matches('a[href]')) return null;
    const url = new URL(link.href, location.href);
    if (link.matches('.source-link')) url.hash = '';
    return url.origin === location.origin && /^\/notes\/[^/]+\/$/.test(url.pathname) && !url.search && !url.hash ? url : null;
  }
  function loadNote(url, retry = false) {
    const key = url.pathname;
    if (retry) notePages.delete(key);
    if (!notePages.has(key)) {
      if (notePages.size >= 20) notePages.delete(notePages.keys().next().value);
      const pending = fetch(key, retry ? { cache:'reload' } : {}).then(response => {
        if (!response.ok) throw Error('note');
        return response.text();
      }).then(text => {
        const page = new DOMParser().parseFromString(text, 'text/html');
        const body = page.querySelector('#note');
        if (!body) throw Error('note');
        // Let a short subject lead somewhere even in an inline reading.
        // Use the same public titles, without importing another full index.
        const rows = page.querySelectorAll('#filed > .backlinks > li > a, #backlinks .source-link');
        if (rows.length) {
          const paths = page.createElement('div');
          paths.className = 'further';
          const label = page.createElement('a');
          label.className = 'link local';
          const filed = rows[0].closest('#filed');
          label.href = key + (filed ? '#filed' : '#backlinks');
          label.textContent = filed ? 'Filed here' : 'Backlinks';
          const list = page.createElement('ul');
          for (const a of rows) {
            if (list.children.length === 3 || a.closest('section') !== rows[0].closest('section')) break;
            const item = page.createElement('li');
            const copy = a.cloneNode(true);
            copy.classList.remove('source-link');
            item.append(copy); list.append(item);
          }
          paths.append(label, list);
          body.append(paths);
        }
        return body;
      });
      notePages.set(key, pending);
      pending.catch(() => { if (notePages.get(key) === pending) notePages.delete(key); });
    }
    return notePages.get(key);
  }
  function previewBody(source, prefix) {
    const body = source.cloneNode(true), ids = new Map();
    body.removeAttribute('id');
    body.className = 'preview-body';
    // Each occurrence owns its section anchors and footnotes.
    body.querySelectorAll('[id]').forEach(node => {
      const old = node.id; node.id = prefix + old; ids.set(old, node.id);
    });
    body.querySelectorAll('[href^="#"]').forEach(link => {
      let id;
      try { id = decodeURIComponent(link.getAttribute('href').slice(1)); } catch { return; }
      if (ids.has(id)) link.setAttribute('href', '#' + ids.get(id));
    });
    body.querySelectorAll('[aria-labelledby],[aria-describedby],[aria-controls],[for]').forEach(node => {
      for (const attribute of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'for']) {
        if (node.hasAttribute(attribute)) node.setAttribute(attribute, node.getAttribute(attribute).split(/\s+/).map(id => ids.get(id) || id).join(' '));
      }
    });
    return body;
  }
  function makePreview(link, kind = 'inline') {
    const url = noteURL(link);
    if (!url) return null;
    const relation = kind === 'relation';
    const wrapper = document.createElement('section'), details = document.createElement('details');
    const summary = document.createElement('summary'), heading = document.createElement('header');
    const content = document.createElement('div'), serial = ++previewSerial;
    wrapper.className = 'block transclusion linked-note' + (relation ? ' relation-note' : '');
    details.id = `preview-${serial}`;
    summary.title = 'Expand to read here. Click the title to open the note.';
    const title = relation ? link : link.cloneNode(true);
    if (!relation) { title.removeAttribute('id'); title.removeAttribute('data-mention'); }
    if (!relation && title.classList.contains('slug')) {
      const label = link.closest('header')?.querySelector('.section-title, h1')?.cloneNode(true);
      if (label) {
        label.querySelectorAll('a.slug').forEach(node => node.remove());
        title.textContent = label.textContent.trim();
        title.classList.remove('slug'); title.removeAttribute('aria-label');
      }
    }
    summary.setAttribute('aria-label', `Read ${title.textContent.trim()} here`);
    title.classList.add('preview-title');
    heading.className = 'fold-label';
    heading.append(title);
    wrapper.append(heading);
    details.append(summary, content); wrapper.append(details);
    previews.set(link, details); previews.set(title, details);
    let state = 'empty';
    details.addEventListener('toggle', async () => {
      if (kind === 'inline') {
        if (!details.open && details.contains(document.activeElement)) {
          const origin = link.matches('.source-link') ? link.parentElement.querySelector('.mention>summary') : link;
          origin.focus({ preventScroll:true });
        }
        wrapper.hidden = !details.open;
      }
      if (!details.open || state !== 'empty') return;
      state = 'loading';
      content.setAttribute('aria-busy', 'true');
      const message = document.createElement('p');
      message.className = 'preview-status'; message.textContent = 'Loading note…'; content.replaceChildren(message);
      try {
        const body = previewBody(await loadNote(url), `preview-${serial}-`);
        manuscript.prepare(body);
        renderMath(body);
        enhanceNoteLinks(body);
        content.replaceChildren(body); state = 'loaded';
      } catch {
        state = 'empty';
        message.textContent = 'Could not load this note. ';
        const retry = document.createElement('button');
        retry.type = 'button'; retry.className = 'text-control'; retry.textContent = 'Retry';
        retry.addEventListener('click', () => {
          summary.focus({ preventScroll:true });
          details.dispatchEvent(new Event('toggle'));
        });
        message.append(retry);
      } finally {
        content.removeAttribute('aria-busy'); scheduleOutline();
      }
    });
    return { wrapper, details, heading };
  }
  function expandLink(link) {
    if (!noteURL(link)) return false;
    if (link.matches('.note-index > li > .note-link')) unfoldableRow(link.parentElement);
    let details = previews.get(link);
    if (!details) {
      const preview = makePreview(link);
      // Keep a complete block outside paragraphs, headings, tables and lists.
      const anchor = link.closest('.table-scroll') || link.closest('table, summary, .fold-label, .branch[tabindex] > header, p, li, blockquote, .document-header') || link;
      if (anchor.tagName === 'LI') anchor.append(preview.wrapper);
      else if (anchor.classList.contains('fold-label')) anchor.nextElementSibling.querySelector('summary').after(preview.wrapper);
      else anchor.after(preview.wrapper);
      details = preview.details;
    }
    details.open = !details.open;
    const control = expanders.get(link);
    const inline = !details.parentElement.matches('.relation-note');
    if (inline) details.parentElement.hidden = !details.open;
    focusNode(!details.open && inline ? control || link : details.querySelector(':scope>summary'));
    return true;
  }
  function enhanceNoteLinks(root) {
    root.querySelectorAll('a[href]').forEach(link => {
      if (!noteURL(link) || link.closest('summary, .fold-label, .index-context, .topics, .footnote-definition, table') || link.classList.contains('slug')) return;
      const item = link.parentElement;
      // A list entry consisting of one linked note is already a tree row.
      // Reuse that title and replace its bullet with a native disclosure.
      const standalone = item.tagName === 'LI' && item.parentElement.tagName === 'UL' &&
        Array.from(item.childNodes).every(node => node === link || (node.nodeType === 3 && !node.textContent.trim()));
      if (standalone) {
        const preview = makePreview(link, 'relation');
        item.append(preview.wrapper); item.classList.add('foldable-note');
        return;
      }
      // Inline links read as prose. Alt-click and e still unfold them.
      link.setAttribute('aria-keyshortcuts', 'e');
    });
  }
  const noteBody = $('#note');
  // An alphabetical index can have thousands of rows. Build a full branch
  // only for a title the reader actually opens, leaving one keyboard stop.
  const directory = $('.index-groups');
  if (directory) {
    for (const link of directory.querySelectorAll('.note-link')) {
      const arrow = document.createElement('button');
      arrow.type = 'button'; arrow.className = 'index-expander'; arrow.textContent = '▸';
      arrow.setAttribute('aria-expanded', 'false');
      arrow.setAttribute('aria-label', 'Read ' + link.getAttribute('aria-label') + ' here');
      expanders.set(arrow, link);
      link.before(arrow);
    }
    directory.addEventListener('click', event => {
      if (event.target.matches('.index-expander')) expandLink(expanders.get(event.target));
    });
  }
  function unfoldableRow(item) {
    const link = item.querySelector(':scope>a');
    const preview = makePreview(link, 'relation');
    if (!preview) return;
    item.querySelector(':scope>.index-expander')?.remove();
    preview.heading.append(...item.childNodes);
    item.append(preview.wrapper); item.classList.add('expandable-relation');
    item.parentElement.classList.add('expandable-relations');
  }
  main.querySelectorAll('footer .backlinks>li').forEach(unfoldableRow);
  main.addEventListener('click', event => {
    const label = event.target.closest('.fold-label');
    if (label && !event.target.closest('a,button') && !modifiedClick(event) && getSelection()?.isCollapsed) {
      label.nextElementSibling.querySelector('summary').click();
      return;
    }
    if (event.button !== 0 || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (expandLink(event.target.closest('a'))) event.preventDefault();
  });
  function updateTheme() {
    const theme = document.documentElement.dataset.theme || 'system';
    const name = theme[0].toUpperCase() + theme.slice(1);
    const next = { system:'Light', light:'Dark', dark:'System' }[theme];
    themeButton.textContent = 'Theme · ' + name;
    themeButton.setAttribute('aria-label', `Theme: ${name}. Switch to ${next}`);
    themeButton.title = `Theme: ${name}. Switch to ${next} (t)`;
  }
  function cycleTheme() {
    const theme = { system:'light', light:'dark', dark:'system' }[document.documentElement.dataset.theme || 'system'];
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('forest-theme', theme); } catch { /* Session only. */ }
    updateTheme();
    announce(`Theme: ${theme}`);
  }
  updateTheme();
  themeButton.addEventListener('click', cycleTheme);
  window.addEventListener('storage', event => {
    if (event.key === 'forest-theme') {
      document.documentElement.dataset.theme = ['light','dark'].includes(event.newValue) ? event.newValue : 'system';
      updateTheme();
    }
    if (event.key === 'forest-single-keys') singleKeys.checked = event.newValue !== 'off';
  });
  const modifiedClick = event => event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
  const isOpen = panel => panel.classList.contains('is-open') || location.hash === '#' + panel.id;
  function rememberPosition() {
    const origin = document.activeElement;
    utilityOrigin ??= { element:narrow.matches && contents?.contains(origin) ? tocOpen : origin,
      x:window.scrollX, y:window.scrollY };
  }
  function restorePosition(trigger) {
    const origin = utilityOrigin;
    utilityOrigin = null;
    (origin?.element?.isConnected ? origin.element : trigger).focus({ preventScroll:true });
    if (origin) window.scrollTo({ left:origin.x, top:origin.y, behavior:'instant' });
    scheduleOutline();
  }
  function hidePanel(panel, trigger, restore) {
    const wasOpen = isOpen(panel);
    panel.classList.remove('is-open');
    trigger.setAttribute('aria-expanded', 'false');
    if (location.hash === '#' + panel.id) history.replaceState(history.state, '', location.pathname + location.search);
    if (restore && wasOpen) restorePosition(trigger);
  }
  function closeSearch(restore = true) {
    hidePanel(search, $('#search-toggle'), restore);
    input.setAttribute('aria-expanded', 'false');
  }
  function closeHelp(restore = true) { hidePanel(help, $('#help-toggle'), restore); }
  function openSearch() {
    rememberPosition();
    closeOutline();
    closeHelp(false);
    search.classList.add('is-open');
    $('#search-toggle').setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-expanded', String(results.children.length > 0));
    search.scrollIntoView({ block:'nearest' });
    input.focus({ preventScroll:true });
    input.select();
  }
  function openHelp() {
    rememberPosition();
    closeOutline();
    closeSearch(false);
    help.classList.add('is-open');
    $('#help-toggle').setAttribute('aria-expanded', 'true');
    help.scrollIntoView({ block:'nearest' });
    help.focus({ preventScroll:true });
  }
  $('#search-toggle').addEventListener('click', event => { if (modifiedClick(event)) return; event.preventDefault(); isOpen(search) ? closeSearch() : openSearch(); });
  document.querySelectorAll('[data-open-search]').forEach(link => link.addEventListener('click', event => { if (modifiedClick(event)) return; event.preventDefault(); openSearch(); }));
  $('#search-close').addEventListener('click', () => closeSearch());
  $('#help-toggle').addEventListener('click', event => { if (modifiedClick(event)) return; event.preventDefault(); isOpen(help) ? closeHelp() : openHelp(); });
  $('#help-close').addEventListener('click', () => closeHelp());
  function selectResult(position) {
    if (!results.children.length) return;
    selected = Math.max(0, Math.min(position, results.children.length - 1));
    Array.from(results.children).forEach((node, i) => node.firstElementChild.setAttribute('aria-selected', String(i === selected)));
    const item = results.children[selected].firstElementChild;
    input.setAttribute('aria-activedescendant', item.id);
    if (isOpen(search) && document.activeElement === input) item.scrollIntoView({ block:'nearest' });
  }
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    const down = event.key === 'ArrowDown' || (event.ctrlKey && event.key === 'n');
    const up = event.key === 'ArrowUp' || (event.ctrlKey && event.key === 'p');
    if (down || up) { event.preventDefault(); selectResult(selected + (down ? 1 : -1)); }
    if (event.key === 'Enter' && !event.altKey && !event.metaKey && !event.ctrlKey) {
      const link = results.children[selected]?.querySelector('a');
      if (link) { event.preventDefault(); link.click(); }
    }
  });
  // Keep match offsets aligned with the unmodified text. Lowercasing
  // capital dotted I otherwise inserts a combining mark into the index.
  const fold = s => s.replace(/İ/g, 'i').toLowerCase();
  function resultPassage(text, positions, where, found, length) {
    const p = document.createElement('p');
    p.dir = 'auto';
    const start = positions[where]?.start || 0;
    const limit = found < 0 ? text.length : Math.max(found + length, positions[where + 1]?.start ?? text.length);
    let at = Math.max(start, found - 44), end = Math.min(limit, Math.max(at + 155, found + length));
    // When the matched section fits, show just its text. Otherwise cut
    // at nearby word boundaries without dropping the matched phrase.
    if (at > start && text[at-1] !== ' ') {
      const gap = text.indexOf(' ', at);
      if (gap >= at && gap < found) at = gap + 1;
    }
    if (end < limit) {
      const gap = text.lastIndexOf(' ', end);
      if (gap > Math.max(end - 26, found + length)) end = gap;
    }
    if (at > start) p.append('…');
    if (found >= 0) {
      const mark = document.createElement('mark');
      mark.textContent = text.slice(found, found + length);
      p.append(text.slice(at, found), mark, text.slice(found + length, end).trimEnd());
    } else p.append(text.slice(0, end));
    if (end < limit) p.append('…');
    return p;
  }
  input.addEventListener('input', async () => {
    const mine = ++version, q = fold(input.value.trim());
    results.replaceChildren(); selected = -1;
    input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-expanded', 'false');
    if (!q) { status.textContent = 'Search titles or text, or paste an Org link'; return; }
    status.textContent = 'Searching…';
    try {
      indexPromise ??= fetch('/search.json').then(response => {
        if (!response.ok) throw Error('search'); return response.json();
      }).then(index => index.map(n => ({
        ...n, text:n.text || '', address:n.url.split('/')[2], titleLower:fold(n.title),
        parentLower:fold(n.parentTitle || ''), textLower:fold(n.text || '')
      })))
        .catch(error => { indexPromise = null; throw error; });
      const index = await indexPromise;
      if (mine !== version) return;
      const terms = q.split(/\s+/);
      // An Org link names exactly one note. Its description can differ
      // from the published title and should never bring up another note.
      const org = q.match(/^\[\[id:([^\]]+)\](?:\[.*\])?\]$/)?.[1] || q.match(/^id:(\S+)$/)?.[1];
      const address = org || q.replace(/^\[|\]$/g, '');
      const hits = [];
      for (const n of index) {
        const byID = address && (n.address === address || (!org && address.length >= 4 && n.address.startsWith(address)));
        if (org && !byID) continue;
        if (!byID && !terms.every(t => n.titleLower.includes(t) || n.parentLower.includes(t) || n.textLower.includes(t))) continue;
        const score = byID || n.titleLower === q ? 0 : n.titleLower.includes(q) ? 1 :
          terms.every(t => n.titleLower.includes(t)) ? 2 : n.textLower.includes(q) ? 3 : 4;
        hits.push({ n, score, byID });
      }
      hits.sort((a,b) => a.score - b.score || a.n.title.localeCompare(b.n.title));
      status.textContent = hits.length ? `${hits.length} ${hits.length === 1 ? 'match' : 'matches'}${hits.length > 40 ? ' · first 40 shown' : ''}`
        : org ? 'No published note found for this address.' : 'No matches. Try a shorter title or another keyword.';
      for (const { n, byID } of hits.slice(0, 40)) {
        const li = document.createElement('li'), a = document.createElement('a'), title = document.createElement('span');
        li.setAttribute('role', 'presentation');
        a.id = `search-result-${results.children.length}`;
        a.setAttribute('role', 'option'); a.setAttribute('aria-selected', 'false');
        a.href = n.url; a.tabIndex = -1;
        title.className = 'result-title'; title.dir = 'auto'; title.textContent = n.title;
        a.append(title);
        // A term supplied by the parent/title should not divert the jump
        // from the term actually found in the body.
        const needed = terms.filter(t => !n.titleLower.includes(t) && !n.parentLower.includes(t));
        const match = !byID && needed.length ? (n.textLower.includes(q) ? q : needed[0]) : '';
        const found = match ? n.textLower.indexOf(match) : -1;
        const positions = n.locations || [];
        const where = positions.findLastIndex(pos => pos.start <= found);
        const section = positions[where];
        if (section?.id) a.hash = section.id;
        const context = [byID && '[' + n.address + ']', n.parentTitle && 'in ' + n.parentTitle, section?.title].filter(Boolean).join(' · ');
        if (context) {
          const subtitle = document.createElement('span');
          subtitle.className = 'result-context'; subtitle.textContent = context;
          a.append(subtitle);
        }
        if (n.text) a.append(resultPassage(n.text, positions, where, found, match.length));
        li.append(a); results.append(li);
      }
      input.setAttribute('aria-expanded', String(isOpen(search) && hits.length > 0));
      selectResult(0);
    } catch {
      if (mine === version) status.textContent = 'Search could not load. Edit the query to retry, or browse All notes.';
    }
  });
  results.addEventListener('click', event => {
    const a = event.target.closest('a');
    if (a && !modifiedClick(event) && a.hash && a.pathname === location.pathname) {
      event.preventDefault();
      if (location.hash !== a.hash) history.pushState(localVisit(), '', a.hash);
      reveal();
    }
  });
  function focusNode(node) {
    if (!node) return;
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      if (parent.tagName === 'DETAILS' && !(node.tagName === 'SUMMARY' && parent === node.parentElement)) parent.open = true;
    }
    node.focus({ preventScroll:true });
    node.scrollIntoView({ block:'nearest' });
    if (!node.closest('#toc')) markOutline(node.matches('.branch[tabindex]') ? node : node.closest('details'), true);
  }
  // One same-tab handoff. Keep the place in the browser history entry
  // that owns it, so a second detour doesn't overwrite the first one.
  // Shared URLs still work without storage or a referring page.
  function leave(link, id) {
    const from = new URL(location.href);
    if (id) from.hash = id;
    try {
      sessionStorage.setItem('forest-visit', JSON.stringify({
        from:from.href, to:link.href, title:$('.document-header h1 [dir]').textContent,
      }));
    } catch { /* Ordinary links and permanent citations still work. */ }
  }
  function arrival() {
    try {
      const visit = JSON.parse(sessionStorage.getItem('forest-visit'));
      if (!visit) return;
      sessionStorage.removeItem('forest-visit');
      if (visit.to !== location.href) return;
      const from = new URL(visit.from);
      if (from.origin === location.origin && document.referrer === from.origin + from.pathname + from.search) {
        history.replaceState({ ...history.state, arrival:visit }, '');
      }
    } catch { /* Storage can be disabled. */ }
  }
  arrival();
  // A trip through the contents or a footnote adds local history entries.
  // Keep Back working one step at a time, and let the named return go
  // directly to the note that led here.
  function localVisit(replace = false) {
    const visit = history.state?.arrival;
    if (!visit) return {};
    return { arrival:{ ...visit, steps:(visit.steps || 1) + (replace ? 0 : 1) } };
  }
  function returnLink(node) {
    const visit = history.state?.arrival;
    const direct = node?.matches('a[data-mention]');
    if (!main.dataset.note || (!visit && !direct)) return;
    const a = document.createElement('a'), title = document.createElement('bdi');
    a.id = 'return-to-reference';
    a.className = 'link local';
    if (visit) {
      a.href = visit.from;
      title.textContent = visit.title;
      a.addEventListener('click', event => {
        const steps = history.state?.arrival?.steps || 1;
        if (modifiedClick(event) || !history.state?.arrival || history.length <= steps) return;
        event.preventDefault();
        history.go(-steps);
      });
    } else {
      const occurrence = Number(node.id.split('-').at(-1));
      a.href = node.href + (occurrence > 1 ? '#cite-' + (occurrence - 1) + '-' : '#backlink-') + main.dataset.note;
      title.textContent = node.title || node.textContent.trim();
    }
    a.title = title.textContent;
    a.append('« ', title);
    $('.nav').prepend(a);
  }
  main.addEventListener('click', event => {
    if (!main.dataset.note || document.body.classList.contains('home-page') || event.defaultPrevented || modifiedClick(event)) return;
    const link = event.target.closest('a');
    if (!noteURL(link) || link.pathname === location.pathname || link.matches('.source-link') ||
        link.closest('.preview-body, #toc') || link.target || link.hasAttribute('download')) return;
    const id = link.id || link.closest('li[id],#next-filing')?.id;
    const departure = id && !link.closest('.pairs') ? { id, top:link.getBoundingClientRect().top } : null;
    history.replaceState({ ...history.state, departure }, '');
    leave(link, id);
  });
  function restoreDeparture({ id, top }) {
    const row = document.getElementById(id);
    const link = row?.matches('a') ? row : row?.querySelector('a');
    if (!link) return;
    if (pairs && row.closest('#filed > .backlinks')) pairs.open = false;
    if (row.hidden) lists.get(row.closest('footer>section'))?.(true);
    focusNode(link);
    const y = Math.max($('.header').offsetHeight + 8, Math.min(top, innerHeight - link.offsetHeight));
    window.scrollBy(0, link.getBoundingClientRect().top - y);
  }
  const narrow = window.matchMedia('(max-width:999px)');
  const contents = $('.toc-disclosure');
  const tocOpen = $('#toc-open'), actions = $('.site-actions');
  const manuscript = window.ForestManuscript({ narrow, modifiedClick, scheduleOutline, announce, localVisit });
  const concordance = window.ForestConcordance({ loadNote, previewBody, renderMath, narrow, modifiedClick, announce, leave });
  // A note should show its neighbours without requiring a reader to get
  // past an entire bibliography. Without scripting every row is a link.
  const lists = new Map();
  function shorten(list, limit, noun) {
    if (!list || list.children.length <= limit + 1) return;
    const key = list.parentElement.id;
    const more = document.createElement('button');
    more.className = 'more-notes text-control';
    more.type = 'button';
    list.id = key + '-list';
    more.setAttribute('aria-controls', list.id);
    list.after(more);
    function show(all) {
      more.setAttribute('aria-expanded', String(all));
      more.textContent = all ? 'Show fewer' : 'Show all ' + list.children.length + ' ' + noun;
      for (let i = limit; i < list.children.length; i++) list.children[i].hidden = !all;
    }
    function change(all) {
      show(all);
      history.replaceState({ ...history.state, [key]:all }, '');
    }
    more.addEventListener('click', () => {
      const expand = more.getAttribute('aria-expanded') === 'false';
      change(expand);
      if (expand) {
        const row = list.children[limit];
        focusNode(row.querySelector(row.matches('.same-source') ? 'summary' : 'a,summary'));
      } else focusNode(more);
    });
    list.addEventListener('reordered', () => change(true));
    show(Boolean(history.state?.[key]));
    lists.set(list.parentElement, change);
  }
  shorten($('#filed > .backlinks'), 5, 'notes');
  shorten($('#related > .backlinks'), 3, 'notes');
  shorten($('#backlinks > .references'), 6, 'passages');

  const crossings = $('.crossings details');
  if (crossings) {
    const position = () => {
      // Follow the visual order. On a phone this is a single disclosure
      // before the full index. On a wide page it follows the main column.
      const aside = crossings.parentElement;
      if (narrow.matches) aside.parentElement.prepend(aside);
      else $('.imprint').before(aside);
      crossings.open = !narrow.matches;
    };
    narrow.addEventListener('change', position);
    position();
  }
  const pairs = $('#filed > .pairs');
  if (pairs) pairs.addEventListener('toggle', () => {
    pairs.querySelector('summary').textContent = pairs.open ? 'By title' : 'By subject';
  });
  // A long outline of headings alone is a tree, not an article with a
  // second, identical contents column. Leave the first two levels visible.
  const branches = document.querySelectorAll('.outline-note #note > .branch > details > .branch > details');
  if (branches.length && noteBody.querySelectorAll('.branch').length > 15) {
    branches.forEach(d => { d.open = false; });
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'text-control';
    button.dataset.action = 'expand';
    button.textContent = 'Open all';
    $('.document-header').append(button);
  }
  if (!directory) {
    manuscript.prepare(noteBody);
    enhanceNoteLinks(noteBody);
  }

  function closeOutline() {
    if (contents && narrow.matches) {
      contents.open = false;
      syncContents();
    }
  }
  function syncContents() {
    const shown = narrow.matches && contents.open;
    document.body.classList.toggle('outline-open', shown);
    tocOpen.setAttribute('aria-expanded', String(shown));
    tocOpen.querySelector('span').textContent = shown ? 'Close' : 'Contents';
    $('.root-tree').inert = shown;
    $('article > footer').inert = shown;
    scheduleOutline();
  }
  function showOutline() {
    contents.open = true;
    syncContents();
    const current = contents.querySelector('a[aria-current]') || contents.querySelector('a, button');
    if (current) focusNode(current);
  }
  function layoutContents() {
    contents.open = !narrow.matches;
    if (narrow.matches) contents.querySelector('.toc-body').append(actions);
    else $('.nav').insertBefore(actions, $('.logo'));
    syncContents();
  }
  if (contents) {
    contents.addEventListener('toggle', syncContents);
    narrow.addEventListener('change', layoutContents);
    tocOpen.addEventListener('click', () => {
      if (contents.open) closeOutline();
      else {
        closeSearch(false); closeHelp(false);
        showOutline();
      }
    });
    document.addEventListener('click', event => {
      if (!contents.contains(event.target) && !tocOpen.contains(event.target)) closeOutline();
    });
    // WebKit briefly focuses the article between touchend and click.
    // Closing on focusout would remove the tapped link before activation.
    document.addEventListener('focusin', event => {
      if (event.target.closest('.nav,.utility') && event.target !== tocOpen) closeOutline();
    });
  }
  document.querySelectorAll('.pairs a').forEach(link => {
    link.addEventListener('click', event => {
      if (!modifiedClick(event)) history.replaceState(history.state, '', '#' + link.closest('[id]').id);
    });
  });
  // Fragment IDs address the whole section, including linked headings
  // that sit just above their native disclosure.
  const branchDetails = node => node?.matches('section.block') ? node.querySelector(':scope > details') : null;
  let citedLink;
  function reveal() {
    if (manuscript.restore()) return;
    document.getElementById('return-to-reference')?.remove();
    main.querySelector('.source-line')?.classList.remove('source-line');
    scheduleOutline();
    if (citedLink) {
      citedLink.style.removeProperty('scroll-margin-top');
      citedLink = null;
    }
    let id;
    try { id = decodeURIComponent(location.hash.slice(1)); } catch { return; }
    if (id === 'search') { openSearch(); return; }
    if (id === 'shortcuts') { openHelp(); return; }
    if (isOpen(search)) closeSearch(false);
    if (isOpen(help)) closeHelp(false);
    utilityOrigin = null;
    const node = document.getElementById(id);
    returnLink(node);
    if (!node) return;
    closeOutline();
    const section = node.closest('footer>section');
    if (node === section || node.closest('li[hidden]')) lists.get(section)?.(true);
    if (pairs && (node.id === 'filed' || node.closest('#filed > .backlinks'))) pairs.open = false;
    for (let parent = node; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true;
    if (node.closest('.pairs')) {
      const heading = node.closest('details').querySelector('summary');
      const item = node.matches('a') ? node : heading;
      item.focus({ preventScroll:true });
      item.scrollIntoView({ block:'center' });
      return;
    }
    if (concordance.restore(node)) return;
    if (node.matches('footer>section')) {
      const title = node.querySelector('h2');
      if (title) {
        title.tabIndex = -1;
        title.focus({ preventScroll:true });
      }
    }
    if (node.matches('footer .backlinks > li, #next-filing')) {
      const toggle = node.closest('#backlinks') && node.querySelector('summary');
      (toggle || node.querySelector('a'))?.focus({ preventScroll:true });
    }
    if (node.matches('a[data-mention]') && main.dataset.note) {
      citedLink = node;
      const block = node.closest('p,li,td,th,dd,dt,.fold-label') || node;
      block.classList.add('source-line');
      node.focus({ preventScroll:true });
      node.style.scrollMarginTop = Math.max($('.header').offsetHeight + 12, innerHeight * .35) + 'px';
    } else if (node.matches('.footnote-reference a, .passage-label, .footnote-definition sup')) {
      node.tabIndex = node.matches('a') ? 0 : -1;
      node.focus({ preventScroll:true });
    }
    if (node.matches('.branch[tabindex]')) node.focus({preventScroll:true});
    const branch = branchDetails(node) || (node.matches('details') && node);
    if (branch) {
      branch.open = true;
      branch.querySelector('summary').focus({preventScroll:true});
    }
    node.scrollIntoView({ block:'start' });
  }
  window.addEventListener('hashchange', reveal);
  // On a fresh load the browser's fragment navigation can run after
  // deferred scripts and override focus or obscure the return link.
  window.addEventListener('pageshow', event => {
    const hash = location.hash;
    if (isOpen(search) || isOpen(help)) return;
    const back = event.persisted || performance.getEntriesByType('navigation')[0]?.type === 'back_forward';
    const departure = back && history.state?.departure;
    const jump = hash && (!back || /^#(backlink|cite|ref|with)-/.test(hash) || history.state?.footnote);
    if (!jump && !departure) return;
    document.fonts.ready.then(() => requestAnimationFrame(() => {
      if (location.hash !== hash) return;
      // A previous subject or backlink fragment can now be out of date.
      // Only a cited passage still needs its marginal mark on return.
      if (jump && (!departure || hash.startsWith('#ref-'))) reveal();
      else if (hash && !$('#return-to-reference')) returnLink();
      if (departure) restoreDeparture(departure);
    }));
  });
  document.querySelectorAll('#toc a[href^="#"], .index-jump a, .letter-heading a').forEach(link => link.addEventListener('click', event => {
    if (modifiedClick(event)) return;
    if (filter && !filter.hidden) scopeOutline(false);
    const node = document.getElementById(decodeURIComponent(link.hash.slice(1)));
    if (node) {
      event.preventDefault();
      if (location.hash !== link.hash) history.pushState(localVisit(), '', link.hash);
      reveal();
      if (node.matches('.branch[tabindex]')) markOutline(node, true);
      else if (branchDetails(node)) markOutline(branchDetails(node), true);
      else node.focus({ preventScroll:true });
    }
  }));
  const outline = $('#toc'), scope = $('#toc-scope'), filter = $('#toc-filter');
  const currentSection = $('#current-section'), running = $('.running');
  const outlineItems = Array.from(document.querySelectorAll('#section-list li')).map(item => {
    const node = document.getElementById(item.dataset.target);
    const target = branchDetails(node) || node;
    const link = item.querySelector('a');
    return { item, target, link, number:link.querySelector('.taxon')?.textContent.trim().replace(/\.$/, ''),
      title:link.querySelector('bdi').textContent };
  });
  let outlineFrame = 0, activeRow;
  function filterOutline() {
    if (!scope) return;
    const here = Math.max(0, outlineItems.indexOf(activeRow));
    const query = filter.value.trim().toLowerCase().replace(/^§\s*/, '');
    let count = 0, last = -1;
    outlineItems.forEach(({ number, title, item }, i) => {
      const near = Math.abs(here - i) <= 4 || activeRow?.number?.startsWith(number + '.') ||
        (!number?.includes('.') && (i < 3 || i >= outlineItems.length - 2));
      const show = query ? (number + ' ' + title).toLowerCase().includes(query) : !filter.hidden || near;
      item.hidden = !show;
      item.classList.toggle('context-gap', !query && show && last + 1 < i);
      if (show) { last = i; count++; }
    });
    $('#toc-empty').hidden = count > 0;
  }
  function scopeOutline(all) {
    scope.textContent = all ? 'Near here' : 'All ' + outlineItems.length;
    scope.setAttribute('aria-expanded', String(all));
    filter.hidden = !all;
    filter.value = '';
    filterOutline();
    if (all) filter.focus();
  }
  scope?.addEventListener('click', () => scopeOutline(filter.hidden));
  filter?.addEventListener('input', filterOutline);
  filter?.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      const exact = filter.value.trim().replace(/^§\s*/, '');
      const hit = outlineItems.find(row => row.number === exact) || outlineItems.find(row => !row.item.hidden);
      if (hit) { scopeOutline(false); hit.link.click(); }
    } else if (event.key === 'Escape') {
      event.preventDefault(); scopeOutline(false); scope.focus();
    }
  });
  function markOutline(target, bringIntoView = false) {
    if (!outline) return;
    if (activeRow?.target !== target) {
      activeRow?.link.removeAttribute('aria-current');
      activeRow = outlineItems.find(r => r.target === target);
      activeRow?.link.setAttribute('aria-current', 'location');
      filterOutline();
    }
    if (activeRow && bringIntoView && !narrow.matches && !activeRow.item?.hidden) {
      const bounds = outline.getBoundingClientRect(), rect = activeRow.link.getBoundingClientRect();
      if (rect.top < bounds.top) outline.scrollTop -= bounds.top - rect.top;
      else if (rect.bottom > bounds.bottom) outline.scrollTop += rect.bottom - bounds.bottom;
    }
  }
  function updateOutline() {
    outlineFrame = 0;
    const roof = $('.header').offsetHeight;
    const passed = $('.document-header').getBoundingClientRect().bottom < roof;
    if (running) running.classList.toggle('visible', passed);
    if (!outline || isOpen(search) || isOpen(help) || (narrow.matches && contents.open)) return;
    const line = roof + Math.min(150, innerHeight * .22);
    let current;
    for (const row of outlineItems) {
      if (!row.target?.getClientRects().length) continue;
      if (!current || row.target.getBoundingClientRect().top <= line) current = row.target;
    }
    markOutline(current);
    const section = activeRow?.number ? '§ ' + activeRow.number : '';
    const title = activeRow?.title || activeRow?.link.textContent || '';
    const short = section || title;
    const full = (section ? section + ' ' : '') + title;
    if (currentSection.textContent !== short) currentSection.textContent = short;
    if (running && $('#running-section').textContent !== full) $('#running-section').textContent = full;
  }
  function scheduleOutline() {
    if (!outlineFrame) outlineFrame = requestAnimationFrame(updateOutline);
  }
  main.addEventListener('toggle', scheduleOutline, true);
  window.addEventListener('scroll', scheduleOutline, { passive:true });
  window.addEventListener('resize', scheduleOutline);
  if (contents) layoutContents();
  filterOutline();
  updateOutline();
  const allTargets = () => Array.from(document.querySelectorAll('.document-header, #main .block>details>summary, #main .branch[tabindex], #main .mention>summary, #main .note-index>li>.note-link'));
  const visibleTargets = () => allTargets().filter(node =>
    !node.parentElement.parentElement.closest('details:not([open])') && node.getClientRects().length);
  function currentTarget() {
    const el = document.activeElement;
    return el.closest('.document-header, summary, .branch[tabindex], .note-index>li>.note-link') ||
      el.closest('.fold-label')?.nextElementSibling.querySelector('summary') ||
      (el.matches('.index-expander') && expanders.get(el));
  }
  function focusedLink() {
    const el = document.activeElement;
    if (el.matches('.index-expander')) return expanders.get(el);
    if (el.closest('a')) return el.closest('a');
    const row = currentTarget();
    if (row?.parentElement?.matches('.mention')) return row.closest('li').querySelector('.source-link');
    const label = row?.tagName === 'SUMMARY' ? row.parentElement.previousElementSibling : row;
    return label?.querySelector?.('a.slug') || label?.querySelector?.('a');
  }
  function move(direction) {
    const nodes = visibleTargets(), current = currentTarget(), at = nodes.indexOf(current);
    // Start near the reading position if focus is in prose or navigation.
    const next = at < 0 ? nodes.findIndex(node => node.getBoundingClientRect().top >= 0) : at + direction;
    focusNode(nodes[Math.max(0, Math.min(next < 0 ? nodes.length - 1 : next, nodes.length - 1))]);
  }
  function branch(direction) {
    const summary = currentTarget();
    if (!summary) return;
    if (summary.classList.contains('document-header')) {
      if (direction > 0) focusNode(main.querySelector('.block>details>summary'));
      return;
    }
    if (summary.matches('.note-link') && direction > 0) expandLink(summary);
    if (summary.tagName !== 'SUMMARY') return;
    const details = summary.parentElement;
    if (direction < 0) {
      if (details.open) details.open = false;
      else focusNode(details.parentElement.parentElement.closest('details')?.querySelector(':scope>summary') || $('.document-header'));
    } else if (!details.open) details.open = true;
    else focusNode(details.querySelector(':scope .block>details>summary'));
  }
  function clearPrefix() { prefix = ''; clearTimeout(prefixTimer); }
  function jump(key) {
    if (key === 'g') focusNode(visibleTargets()[0]);
    else if (key === 'h') location.assign('/');
    else if (key === 'a') location.assign('/all/');
    else if (key === 'b') {
      const backlinks = $('#backlinks') || $('#filed');
      if (backlinks) focusNode(backlinks.querySelector('li summary') || backlinks.querySelector('li a')); else announce('This note has no backlinks.');
    } else if (key === 't') {
      const toc = $('.toc-disclosure');
      if (toc) showOutline(); else announce('This note has no table of contents.');
    }
  }
  document.addEventListener('keydown', event => {
    if (event.isComposing || event.defaultPrevented || $('dialog[open]')) return;
    const key = event.key;
    if ((event.metaKey || event.ctrlKey) && !event.altKey && key.toLowerCase() === 'k') { event.preventDefault(); clearPrefix(); openSearch(); return; }
    if (key === 'Escape') {
      clearPrefix();
      if (isOpen(search)) { event.preventDefault(); closeSearch(); }
      else if (isOpen(help)) { event.preventDefault(); closeHelp(); }
      else if (contents?.open && narrow.matches) {
        event.preventDefault(); closeOutline(); tocOpen.focus({ preventScroll:true });
      } else if (manuscript.escape()) {
        event.preventDefault();
      } else if (document.activeElement.closest('.mention[open]')) {
        event.preventDefault();
        const row = document.activeElement.closest('.mention');
        row.open = false;
        focusNode(row.querySelector('summary'));
      } else {
        const preview = document.activeElement.closest('.linked-note')?.querySelector(':scope>details');
        if (preview?.open) { event.preventDefault(); preview.open = false; focusNode(preview.querySelector(':scope>summary')); }
      }
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || !singleKeys.checked) return;
    if (document.activeElement.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]')) return;
    if (prefix) { clearPrefix(); if ('ghabt'.includes(key)) { event.preventDefault(); jump(key); } return; }
    if (key === '/') { event.preventDefault(); openSearch(); }
    else if (key === '?') { event.preventDefault(); isOpen(help) ? closeHelp() : openHelp(); }
    else if (key === 't') { event.preventDefault(); cycleTheme(); }
    else if (isOpen(search) || isOpen(help)) return;
    else if (key === 'g') { event.preventDefault(); prefix = 'g'; prefixTimer = setTimeout(clearPrefix, 1200); }
    else if (key === 'G') { event.preventDefault(); focusNode(visibleTargets().at(-1)); }
    else if (key === 'j' || key === 'k') { event.preventDefault(); move(key === 'j' ? 1 : -1); }
    else if (key === 'h' || key === 'l') { event.preventDefault(); branch(key === 'h' ? -1 : 1); }
    else if (key === 'e') {
      if (expandLink(focusedLink())) event.preventDefault();
    }
    else if (key === 'o') {
      const link = focusedLink();
      if (link) { event.preventDefault(); link.click(); }
    }
  });
  document.querySelectorAll('[data-action]').forEach(button => button.addEventListener('click', () => {
    noteBody.querySelectorAll('.block>details').forEach(details => {
      // Expand all must not fetch an entire backlink graph.
      if (!details.closest('.linked-note') || button.dataset.action === 'collapse') details.open = button.dataset.action === 'expand';
    });
    const folded = button.dataset.action === 'collapse';
    if (folded && document.body.classList.contains('outline-note')) {
      noteBody.querySelectorAll(':scope > .branch > details').forEach(d => { d.open = true; });
    }
    button.dataset.action = folded ? 'expand' : 'collapse';
    button.textContent = folded ? 'Open all' : document.body.classList.contains('outline-note') ? 'Main branches' : 'Fold all';
    closeOutline();
    if (narrow.matches) tocOpen?.focus({ preventScroll:true });
  }));
  // Print a complete authored tree. A print dialog must never traverse
  // the link graph, or leave the reader's folded sections open.
  const printFolds = new Set();
  window.addEventListener('beforeprint', () => {
    noteBody.querySelectorAll('details:not([open])').forEach(details => {
      if (details.closest('.linked-note')) return;
      printFolds.add(details);
      details.open = true;
    });
  });
  window.addEventListener('afterprint', () => {
    for (const details of printFolds) details.open = false;
    printFolds.clear();
  });
  renderMath(document);
  if (location.hash === '#search' || location.hash === '#shortcuts') reveal();
  else if (!location.hash) returnLink();
})();
