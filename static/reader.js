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
  function renderMath(root) {
    if (!window.katex) return;
    root.querySelectorAll('.org-math').forEach(node => {
      try { katex.render(node.dataset.tex, node, { displayMode:node.dataset.display === 'true', throwOnError:false, trust:false }); }
      catch { /* Keep original Org math when unsupported. */ }
    });
  }
  // Read the same published pages nginx serves. Only load a body when requested.
  const notePages = new Map(), previews = new WeakMap(), expanders = new WeakMap();
  let previewSerial = 0;
  function noteURL(link) {
    if (!link?.matches('a[href]')) return null;
    const url = new URL(link.href, location.href);
    return url.origin === location.origin && /^\/notes\/[^/]+\/$/.test(url.pathname) && !url.search && !url.hash ? url : null;
  }
  function loadNote(url) {
    const key = url.pathname;
    if (!notePages.has(key)) {
      if (notePages.size >= 20) notePages.delete(notePages.keys().next().value);
      const pending = fetch(key).then(response => {
        if (!response.ok) throw Error('note');
        return response.text();
      }).then(text => {
        const page = new DOMParser().parseFromString(text, 'text/html');
        const body = page.querySelector('#note');
        if (!body) throw Error('note');
        // Many topic notes consist of a filing line and an incoming index.
        // Take a short, static selection so unfolding one leads somewhere.
        const filed = page.querySelectorAll('#filed .backlinks > li > a');
        if (filed.length) {
          const paths = page.createElement('div');
          paths.className = 'further';
          const label = page.createElement('a');
          label.className = 'link local'; label.href = key + '#filed';
          label.textContent = `Filed here (${filed.length})`;
          paths.append(label);
          const list = page.createElement('ul');
          for (const a of Array.from(filed).slice(0, 5)) {
            const item = page.createElement('li');
            item.append(a.cloneNode(true)); list.append(item);
          }
          paths.append(list);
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
    const relation = kind === 'relation', passage = kind === 'passage';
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
    if (!passage) {
      heading.className = 'fold-label';
      heading.append(title);
      wrapper.append(heading);
    }
    details.append(summary, content); wrapper.append(details);
    if (passage) {
      wrapper.classList.add('full-note');
      summary.className = 'read-here text-control';
      summary.removeAttribute('title');
      summary.removeAttribute('aria-label');
      summary.textContent = 'Read note here';
      expanders.set(summary, link);
    }
    previews.set(link, details); previews.set(title, details);
    const control = expanders.get(link);
    if (control) control.setAttribute('aria-controls', details.id);
    let state = 'empty';
    details.addEventListener('toggle', async () => {
      if (control) {
        control.setAttribute('aria-expanded', String(details.open));
        control.textContent = details.open ? '−' : '+';
        control.setAttribute('aria-label', `${details.open ? 'Collapse' : 'Read'} ${link.textContent.trim()} here`);
      }
      if (kind === 'inline') {
        if (!details.open && details.contains(document.activeElement)) (control || link).focus({ preventScroll:true });
        wrapper.hidden = !details.open;
      }
      if (passage) {
        if (details.open) {
          wrapper.querySelector('.preview-error')?.remove();
          summary.removeAttribute('aria-describedby');
        }
        summary.textContent = details.open ? 'Close note' : wrapper.querySelector('.preview-error') ? 'Retry' : 'Read note here';
      }
      if (!details.open || state !== 'empty') return;
      state = 'loading';
      content.setAttribute('aria-busy', 'true');
      const message = document.createElement('p');
      message.className = 'preview-status'; message.textContent = 'Loading note…'; content.replaceChildren(message);
      try {
        const body = previewBody(await loadNote(url), `preview-${serial}-`);
        renderMath(body);
        enhanceNoteLinks(body);
        content.replaceChildren(body); state = 'loaded';
      } catch {
        state = 'empty';
        message.textContent = 'Could not load this note. ';
        if (passage) {
          // Close the empty disclosure. The same focusable control retries
          // the request, while the citing passage remains available.
          message.className = 'preview-error';
          message.setAttribute('role', 'status');
          message.id = details.id + '-error';
          wrapper.prepend(message);
          summary.setAttribute('aria-describedby', message.id);
          details.open = false;
          announce(message.textContent + 'Retry.');
          return;
        }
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
      const anchor = link.closest('table, summary, .fold-label, p, li, blockquote, .document-header') || link;
      if (anchor.tagName === 'LI') anchor.append(preview.wrapper);
      else if (anchor.classList.contains('fold-label')) anchor.nextElementSibling.querySelector('summary').after(preview.wrapper);
      else anchor.after(preview.wrapper);
      details = preview.details;
    }
    details.open = !details.open;
    const control = expanders.get(link);
    const inline = !details.parentElement.matches('.relation-note,.full-note');
    if (inline) details.parentElement.hidden = !details.open;
    focusNode(!details.open && inline ? control || link : details.querySelector(':scope>summary'));
    return true;
  }
  function enhanceNoteLinks(root) {
    root.querySelectorAll('a[href]').forEach(link => {
      if (!noteURL(link) || link.closest('summary, .fold-label, .index-context, .topics') || link.classList.contains('slug') || expanders.has(link)) return;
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
      const control = document.createElement('button');
      control.type = 'button'; control.className = 'note-expander'; control.textContent = '+';
      control.setAttribute('aria-expanded', 'false');
      control.setAttribute('aria-label', `Read ${link.textContent.trim()} here`);
      control.title = 'Read this note here (e)';
      expanders.set(link, control); expanders.set(control, link);
      control.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); expandLink(link); });
      // Bind the control to the preceding word without preventing a
      // long title from wrapping. Keep punctuation next to the word.
      const reference = document.createElement('span');
      reference.className = 'inline-reference';
      reference.append(control);
      const tail = link.nextSibling;
      const punctuation = tail?.nodeType === Node.TEXT_NODE && tail.data.match(/^[.,!?،؛:;؟]+/u);
      if (punctuation) {
        tail.deleteData(0, punctuation[0].length);
        link.after(punctuation[0], reference);
      } else link.after(reference);
    });
  }
  const noteBody = $('#note');
  if (noteBody && !noteBody.querySelector('.index-groups')) enhanceNoteLinks(noteBody);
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
  main.querySelectorAll('.mention').forEach(note => {
    const link = note.previousElementSibling.querySelector('a');
    const preview = makePreview(link, 'passage');
    note.querySelector('.passages').append(preview.wrapper);
  });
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
    themeButton.textContent = name;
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
    utilityOrigin ??= { element:document.activeElement, x:window.scrollX, y:window.scrollY };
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
    closeOutline();
    rememberPosition();
    closeHelp(false);
    search.classList.add('is-open');
    $('#search-toggle').setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-expanded', String(results.children.length > 0));
    search.scrollIntoView({ block:'nearest' });
    input.focus({ preventScroll:true });
    input.select();
  }
  function openHelp() {
    closeOutline();
    rememberPosition();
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
      if (location.hash !== a.hash) history.pushState(null, '', a.hash);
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
    markOutline(node.closest('details'), true);
  }
  // Keep the source jump and the return independently addressable. Plain
  // links (including modified clicks) work without a stored reading history.
  const narrow = window.matchMedia('(max-width:999px)');
  const contents = $('.toc-disclosure');
  const crossings = $('.crossings details');
  if (crossings) {
    crossings.open = !narrow.matches;
    narrow.addEventListener('change', () => { crossings.open = !narrow.matches; });
  }
  function closeOutline() {
    if (contents && narrow.matches) contents.open = false;
  }
  if (contents) {
    contents.open = !narrow.matches;
    contents.addEventListener('toggle', scheduleOutline);
    narrow.addEventListener('change', () => { contents.open = !narrow.matches; });
    document.addEventListener('click', event => {
      if (!contents.contains(event.target)) closeOutline();
    });
    contents.addEventListener('focusout', event => {
      if (event.relatedTarget && !contents.contains(event.relatedTarget)) closeOutline();
    });
  }
  document.querySelectorAll('a.passage, .pairs a').forEach(link => {
    link.addEventListener('click', event => {
      if (modifiedClick(event)) return;
      history.replaceState(history.state, '', '#' + link.closest('[id]').id);
    });
  });
  // Fragment IDs address the whole section, including linked headings
  // that sit just above their native disclosure.
  const branchDetails = node => node?.matches('section.block') ? node.querySelector(':scope > details') : null;
  let citedLink;
  function reveal() {
    document.getElementById('return-to-reference')?.remove();
    if (citedLink) {
      citedLink.style.removeProperty('scroll-margin-top');
      expanders.get(citedLink)?.removeAttribute('hidden');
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
    if (!node) return;
    closeOutline();
    for (let parent = node; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true;
    // Keep the document title in view. Only the index needs to scroll.
    // Each entry has an address of its own, even on a fresh visit.
    if (node.closest('.pairs')) {
      const panel = narrow.matches ? contents.querySelector('.toc-body') : $('#toc');
      const heading = node.closest('details').querySelector('summary');
      const item = node.matches('a') ? node : heading;
      item.focus({ preventScroll:true });
      window.scrollTo({ top:0, behavior:'instant' });
      const inset = item === heading ? 4 : heading.offsetHeight + 12;
      node.style.scrollMarginTop = inset + 'px';
      panel.scrollTop += node.getBoundingClientRect().top - panel.getBoundingClientRect().top - inset;
      return;
    }
    const mention = node.querySelector(':scope > .mention');
    const group = node.querySelector(':scope > .outgoing');
    if (group) group.open = true;
    if (mention) {
      mention.open = true;
      mention.querySelector('summary').focus({ preventScroll:true });
    } else if (node.id.startsWith('backlink-')) {
      (node.querySelector('summary') || node.querySelector('a'))?.focus({ preventScroll:true });
    }
    if (node.matches('a[data-mention]') && main.dataset.note) {
      citedLink = node;
      // A link back to the note we just left needs no second control.
      const control = expanders.get(node);
      if (control) control.hidden = true;
      const back = document.createElement('a');
      back.id = 'return-to-reference'; back.className = 'link local';
      back.href = node.href + '#backlink-' + main.dataset.note;
      back.textContent = '‹ Return to ' + (node.title || node.textContent.trim()) + ' · Backlinks';
      const block = node.closest('table') || node.closest('summary, .fold-label, p, li, dt, dd') || node;
      if (block.matches('summary, .fold-label')) block.parentElement.before(back);
      else if (block.matches('li, dt, dd')) block.prepend(back);
      else block.before(back);
      node.focus({ preventScroll:true });
      // Long paragraphs still land at the link itself.
      const rect = node.getBoundingClientRect(), before = back.getBoundingClientRect();
      if (rect.bottom + window.scrollY < window.innerHeight * .75) {
        node.style.scrollMarginTop = (rect.top + window.scrollY) + 'px';
        window.scrollTo({ top:0, behavior:'instant' });
        return;
      }
      // WebKit can repeat native fragment scrolling *after* pageshow.
      // Give the fragment the same landing position as the return link.
      const margin = parseFloat(getComputedStyle(back).scrollMarginTop);
      if (rect.bottom - before.top < window.innerHeight * .65) {
        node.style.scrollMarginTop = (margin + rect.top - before.top) + 'px';
        back.scrollIntoView({ block:'start' });
        return;
      }
      if (block.matches('p,li,dd,dt')) {
        block.prepend(back);
        back.classList.add('long-passage');
      }
      node.style.scrollMarginTop = (margin + before.height + 12) + 'px';
    }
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
    if (!hash || isOpen(search) || isOpen(help)) return;
    const back = event.persisted || performance.getEntriesByType('navigation')[0]?.type === 'back_forward';
    if (back && !/^#(backlink|ref|with)-/.test(hash)) return;
    document.fonts.ready.then(() => requestAnimationFrame(() => {
      if (location.hash === hash) reveal();
    }));
  });
  document.querySelectorAll('#toc a[href^="#"], .index-jump a, .letter-heading a').forEach(link => link.addEventListener('click', event => {
    if (modifiedClick(event)) return;
    const node = document.getElementById(decodeURIComponent(link.hash.slice(1)));
    if (node) {
      event.preventDefault();
      if (location.hash !== link.hash) history.pushState(null, '', link.hash);
      reveal();
      if (branchDetails(node)) markOutline(branchDetails(node), true);
      else node.focus({ preventScroll:true });
    }
  }));
  const outline = $('#toc');
  const currentSection = $('#current-section');
  const pageName = $('.document-header h1 [dir]').textContent;
  const endLinks = Array.from(document.querySelectorAll('.end-links a')).map(link => ({
    link, target:document.getElementById(link.hash.slice(1))
  }));
  const outlineItems = Array.from(document.querySelectorAll('#toc li[data-target]')).map(item => ({
    item, target:branchDetails(document.getElementById(item.dataset.target)), link:item.querySelector('a')
  }));
  let outlineFrame = 0;
  let activeRow;
  function markOutline(target, bringIntoView = false) {
    if (!outline) return;
    if (activeRow?.target !== target) {
      activeRow?.link.removeAttribute('aria-current');
      activeRow = outlineItems.find(r => r.target === target) || endLinks.find(r => r.target === target);
      activeRow?.link.setAttribute('aria-current', 'location');
    }
    if (activeRow && bringIntoView && !narrow.matches) {
      const bounds = outline.getBoundingClientRect(), rect = activeRow.link.getBoundingClientRect();
      if (rect.top < bounds.top) outline.scrollTop -= bounds.top - rect.top;
      else if (rect.bottom > bounds.bottom) outline.scrollTop += rect.bottom - bounds.bottom;
    }
  }
  function updateOutline() {
    outlineFrame = 0;
    if (!outline) return;
    let current = null;
    for (const row of outlineItems) {
      let hidden = !row.target;
      for (let parent = row.target?.parentElement; parent; parent = parent.parentElement) {
        if (parent.tagName === 'DETAILS' && !parent.open) hidden = true;
      }
      if (row.item.hidden !== hidden) row.item.hidden = hidden;
      if (!hidden && row.target.querySelector('summary').getBoundingClientRect().top <= 100) current = row.target;
    }
    if (!isOpen(search) && !isOpen(help)) {
      for (const { target } of endLinks) {
        if (target.getBoundingClientRect().top <= 100) current = target;
      }
      markOutline(current);
      const summary = current?.querySelector(':scope > summary');
      let text = current || contents.open || citedLink ? pageName : '';
      if (summary && current.contains($('#return-to-reference'))) {
        text = pageName + ' · § ' + summary.dataset.number;
      } else if (summary) {
        text = summary.dataset.number + '. ' + summary.dataset.title;
      }
      if (currentSection.textContent !== text) currentSection.textContent = text;
    }
  }
  function scheduleOutline() {
    if (outline && !outlineFrame) outlineFrame = requestAnimationFrame(updateOutline);
  }
  main.addEventListener('toggle', scheduleOutline, true);
  window.addEventListener('scroll', scheduleOutline, { passive:true });
  window.addEventListener('resize', scheduleOutline);
  updateOutline();
  const allTargets = () => Array.from(main.querySelectorAll('.document-header, .block>details>summary, .mention>summary, .note-index>li>.note-link'));
  const visibleTargets = () => allTargets().filter(node => {
    for (let parent = node.parentElement?.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS' && !parent.open) return false;
    return true;
  });
  function currentTarget() {
    const el = document.activeElement;
    return el.closest('.document-header, summary, .note-index>li>.note-link') ||
      el.closest('.fold-label')?.nextElementSibling.querySelector('summary') ||
      (el.matches('.index-expander') && expanders.get(el));
  }
  function focusedLink() {
    const el = document.activeElement;
    if (el.matches('.note-expander,.index-expander,.read-here')) return expanders.get(el);
    if (el.closest('a')) return el.closest('a');
    const row = currentTarget();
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
      if (toc) { toc.open = true; focusNode(toc.querySelector('a')); } else announce('This note has no table of contents.');
    }
  }
  document.addEventListener('keydown', event => {
    if (event.isComposing || event.defaultPrevented) return;
    const key = event.key;
    if ((event.metaKey || event.ctrlKey) && !event.altKey && key.toLowerCase() === 'k') { event.preventDefault(); clearPrefix(); openSearch(); return; }
    if (key === 'Escape') {
      clearPrefix();
      if (isOpen(search)) { event.preventDefault(); closeSearch(); }
      else if (isOpen(help)) { event.preventDefault(); closeHelp(); }
      else if (contents?.open && narrow.matches) {
        event.preventDefault(); closeOutline(); contents.querySelector('summary').focus({ preventScroll:true });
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
    document.querySelectorAll('article .block:not(.root-tree)>details').forEach(details => {
      // Expand all must not fetch an entire backlink graph.
      if (!details.closest('.linked-note') || button.dataset.action === 'collapse') details.open = button.dataset.action === 'expand';
    });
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
})();
