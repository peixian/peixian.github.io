'use strict';
// A concordance is an index into the same public pages used for ordinary
// transclusions. Never load a source until a reader asks to see its context.
window.ForestConcordance = function ({ loadNote, previewBody, renderMath, narrow, modifiedClick, announce, leave }) {
  const list = document.querySelector('.references'), entries = [];
  const count = document.querySelector('#backlinks .relation-count');
  const noteCount = count?.textContent;
  const controls = document.querySelectorAll('[data-order]');
  const byRow = new Map();
  const collator = new Intl.Collator(document.documentElement.lang, { sensitivity:'base', numeric:true });
  let spread, order;
  function element(tag, className, text) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text) n.textContent = text;
    return n;
  }
  function button(text, click, className = '') {
    const b = element('button', 'text-control ' + className, text);
    b.type = 'button';
    b.addEventListener('click', click);
    return b;
  }
  function arrange(mode) {
    if (!list || order === mode) return;
    order = mode;
    list.closest('#backlinks').dataset.order = mode;
    if (count) count.textContent = mode === 'phrase' ? entries.length + ' passages' : noteCount;
    controls.forEach(control => control.setAttribute('aria-pressed', String(mode === control.dataset.order)));
    const sorted = entries.slice();
    if (order === 'phrase') sorted.sort((a, b) => collator.compare(a.word, b.word));
    sorted.forEach((item, i) => {
      const repeated = order === 'note' && sorted[i-1]?.url.pathname === item.url.pathname;
      item.row.classList.toggle('same-source', repeated);
      // Keep the keyboard sequence in the same order as the printed lines.
      if (order === 'phrase') item.row.prepend(item.details);
      else item.row.append(item.details);
      list.append(item.row);
    });
  }
  controls.forEach(control => control.addEventListener('click', () => {
    const focused = document.activeElement === control;
    arrange(control.dataset.order);
    if (focused) document.querySelector('[data-order][aria-pressed=false]')?.focus({ preventScroll:true });
    list.dispatchEvent(new Event('reordered'));
  }));

  function context(node, hit, fromEnd = false) {
    if (!node) return null;
    // Keep just the citing block. Never reproduce a second interactive
    // subtree, duplicate an id, or quote the children of a list item.
    const line = element('p');
    line.dir = 'auto';
    function visit(n) {
      if (n.nodeType === Node.TEXT_NODE) line.append(n.textContent);
      else if (n === hit) line.append(element('mark', '', n.textContent));
      else if (n.matches?.('br')) line.append(' ');
      else if (!n.matches?.('ul,ol,section,details,pre,table,figure,img,script,style')) {
        for (const child of n.childNodes) visit(child);
        if (n.matches?.('p,th,td')) line.append(' ');
      }
    }
    visit(node);
    line.normalize();
    // An Org paragraph may cover many screens. Cut only the adjacent
    // prose, leaving the marked phrase and its original spelling intact.
    for (const part of line.childNodes) {
      if (part.nodeType !== Node.TEXT_NODE) continue;
      const text = Array.from(part.textContent.replace(/\s+/g, ' '));
      const limit = hit ? 340 : 220;
      if (text.length <= limit) continue;
      if (fromEnd || part.nextSibling?.matches?.('mark')) {
        part.textContent = '…' + text.slice(-limit).join('').replace(/^\S{1,32}\s/, '');
      } else {
        part.textContent = text.slice(0, limit).join('').replace(/\s\S{1,32}$/, '') + '…';
      }
    }
    return line.textContent.trim() ? line : null;
  }
  function showContext(item, hit) {
    let node = hit.closest('li,tr,p,dt,dd,figcaption,h1,h2,h3,h4,h5,h6') || hit;
    if (node.matches('li > p:only-of-type')) node = node.parentElement;
    const parent = node.parentElement.closest('li');
    const name = context(parent)?.textContent.trim() ||
      item.row.querySelector('.section-name')?.textContent || 'In context';
    const lines = [];
    const add = (n, target) => {
      if (n?.tagName !== node.tagName) return;
      const line = context(n, target, n === node.previousElementSibling);
      if (!line) return;
      if (target) line.className = 'cited-line';
      lines.push(line);
    };
    // In Org an entire bullet can be the link, with the actual discussion
    // immediately below it. Read just the first two subpoints as context.
    const subpoints = node.matches('li') && item.summary.querySelector('.bare') &&
      node.querySelector(':scope > :is(ul,ol)');
    if (subpoints) {
      add(node, hit);
      const list = element('ul');
      for (const child of Array.from(subpoints.children).slice(0, 2)) {
        const line = context(child);
        if (!line) continue;
        const li = element('li');
        li.append(line);
        list.append(li);
      }
      if (list.childElementCount) lines.push(list);
    } else {
      add(node.previousElementSibling);
      add(node, hit);
      add(node.nextElementSibling);
    }
    // Unfold the saved excerpt into the passage. Switch the summary to
    // its location only when the citing line has actually arrived.
    if (lines.some(line => line.classList.contains('cited-line'))) {
      item.summary.append(element('bdi', 'passage-heading', name));
    }
    item.context.replaceChildren(...lines);
  }
  function showError(item, body) {
    const message = element('p', 'preview-error');
    message.setAttribute('role', 'status');
    message.append(element('strong', '', 'Passage unavailable. '), body ?
      'The saved line is still here. Its address no longer finds the sentence.' :
      'Could not load this note. The saved line is still here.');
    item.context.replaceChildren(message);
    const section = body && item.details.dataset.section;
    if (section && body.querySelector('#' + CSS.escape(section))) {
      item.link.hash = section;
      const number = item.row.querySelector('.section-name')?.textContent.match(/^§\s*[\d.]+/);
      item.link.textContent = number ? 'Start at ' + number[0] : 'Start at section';
    } else if (body) item.link.hash = '';
    item.source.href = item.link.href;
    item.retry.hidden = false;
  }
  async function read(item, retry = false) {
    if (item.pending) return item.pending;
    if (item.loaded && !retry) return;
    item.context.setAttribute('aria-busy', 'true');
    item.context.textContent = 'Loading passage…';
    item.source.href = item.link.href = item.url.href;
    item.link.textContent = 'Read full note';
    item.retry.hidden = true;
    item.pending = (async () => {
      let body;
      try {
        body = await loadNote(item.url, retry);
      } catch { showError(item); return; }
      const hit = body.querySelector('#' + CSS.escape(item.url.hash.slice(1)));
      // An ordinal can survive an edit but come to point at another link.
      if (!hit || hit.textContent.trim().replace(/\s+/g, ' ') !== item.word) {
        showError(item, body);
        return;
      }
      showContext(item, hit);
      item.loaded = true;
      item.beside.hidden = false;
    })();
    try { await item.pending; }
    finally {
      item.pending = null;
      item.context.removeAttribute('aria-busy');
    }
  }
  function remember(item, event) {
    if (modifiedClick(event)) return;
    const { row, summary, link, source } = item;
    const title = event.currentTarget === source && !row.classList.contains('same-source');
    const state = {
      order, row:row.id, title, top:(title ? source : summary).getBoundingClientRect().top, linkTop:link.getBoundingClientRect().top,
      open:entries.filter(i => i.details.open).map(i => i.row.id),
    };
    history.replaceState({ ...history.state, departure:null, concordance:state }, '', '#' + row.id);
    leave(event.currentTarget);
  }
  function install(row, details) {
    const summary = details.querySelector('summary');
    const link = details.querySelector('a.passage');
    const url = new URL(link.href);
    const source = row.querySelector('.source-link');
    const title = source.querySelector('bdi').textContent;
    const excerpt = summary.querySelector('.excerpt');
    const word = excerpt.querySelector('mark').textContent.trim();
    const context = element('div', 'context-lines');
    const actions = element('div', 'passage-actions');
    const beside = button('Read alongside', () => alongside(item), 'beside');
    const retry = button('Try again', () => {
      summary.focus({ preventScroll:true });
      read(item, true);
    });
    beside.hidden = retry.hidden = true;
    const close = button('Close', () => {
      details.open = false;
      summary.focus({ preventScroll:true });
      summary.scrollIntoView({ block:'nearest' });
    });
    const item = { row, source, title, url, word, details, summary, link, context, beside, retry };
    entries.push(item);
    byRow.set(row, item);
    actions.append(link, retry, beside, close);
    details.querySelector('.passages').append(context, actions);
    details.addEventListener('toggle', () => {
      if (details.open) read(item);
    });
    link.addEventListener('click', event => remember(item, event));
    // The title goes straight to the occurrence. The separate disclosure
    // reads the surrounding lines in place, without navigating or prefetching.
    source.href = url.href;
    source.title = summary.querySelector('.section-name')?.textContent || title;
    source.setAttribute('aria-label', 'Go to passage in ' + title);
    source.addEventListener('click', event => remember(item, event));
  }
  if (list) {
    // Static HTML groups a source and all of its occurrences. Give each
    // additional occurrence its own sortable row and permanent return id.
    for (const row of Array.from(list.children)) {
      const source = row.querySelector('.source-link');
      row.querySelectorAll('details.mention').forEach((details, index) => {
        let dest = row;
        if (index) {
          dest = element('li');
          dest.id = details.id;
          details.removeAttribute('id');
          dest.append(source.cloneNode(true), details);
        }
        install(dest, details);
      });
    }
    arrange(history.state?.concordance?.order || 'note');
  }
  function restore(row) {
    const item = byRow.get(row);
    if (!item) return false;
    const saved = history.state?.concordance;
    const same = saved?.row === row.id;
    if (same) arrange(saved.order);
    const opened = new Set(same ? saved.open : [row.id]);
    const promises = entries.filter(i => opened.has(i.row.id)).map(i => {
      i.details.open = true;
      return read(i);
    });
    // A long context can put the disclosure entirely above the viewport.
    // In that case preserve the visible "Read full note" line itself.
    const roof = document.querySelector('.header').offsetHeight + 12;
    const useLink = same && !saved.title && saved.top < roof && saved.linkTop > 0;
    const anchor = same && saved.title ? item.source : useLink ? item.link : item.summary;
    const position = useLink ? saved.linkTop : saved?.top;
    anchor.focus({ preventScroll:true });
    const place = () => {
      if (document.activeElement !== anchor) return;
      const y = same ? Math.min(innerHeight - anchor.offsetHeight, Math.max(roof, position)) : roof;
      window.scrollBy(0, anchor.getBoundingClientRect().top - y);
    };
    place();
    Promise.all(promises).then(() => requestAnimationFrame(place));
    return true;
  }
  // Two independently scrollable leaves. A native modal keeps tab order
  // inside the spread and returns to the initiating row on Escape.
  function alongside(original) {
    if (narrow.matches || spread?.open) return;
    const dialog = element('dialog', 'spread');
    spread = dialog;
    dialog.setAttribute('aria-label', 'Read alongside');
    const close = () => dialog.close();
    const top = element('div', 'spread-head');
    const back = button('« Back to text', close);
    top.append(back);
    const logo = document.querySelector('.logo');
    if (logo) top.append(element('bdi', 'logo', logo.textContent));
    const left = element('div', 'left-leaf'), right = element('div', 'right-leaf');
    const title = document.querySelector('.document-header h1 [dir]').textContent;
    left.append(element('h2', '', title));
    const meta = document.querySelector('.document-header .metadata');
    if (meta) left.append(meta.cloneNode(true));
    left.append(element('h3', '', 'Backlinks'));
    const choices = element('ol');
    left.append(choices, button('Close split', close));
    right.tabIndex = 0;
    let selected;
    async function select(item, choice) {
      selected?.removeAttribute('aria-current');
      selected = choice;
      selected.setAttribute('aria-current', 'true');
      back.textContent = '« ' + title;
      const name = element('div', 'spread-title');
      const open = item.link.cloneNode(true);
      open.textContent = item.title;
      open.addEventListener('click', event => remember(item, event));
      name.append(open, element('span', '', item.row.querySelector('.section-name')?.textContent));
      right.replaceChildren(name, element('p', '', 'Loading note…'));
      let source;
      try { source = await loadNote(item.url); }
      catch {
        if (choice === selected) {
          right.replaceChildren(name, element('p', '', 'Could not load this note.'), button('Try again', () => select(item, choice)));
        }
        return;
      }
      if (choice !== selected || !dialog.open) return;
      const copy = previewBody(source, 'along-');
      copy.querySelector('.further')?.remove();
      const hit = copy.querySelector('#' + CSS.escape('along-' + item.url.hash.slice(1)));
      if (!hit || hit.textContent.trim().replace(/\s+/g, ' ') !== item.word) {
        right.replaceChildren(name, element('p', '', 'Passage unavailable. The saved line is still here.'));
        return;
      }
      for (let parent = hit.parentElement; parent; parent = parent.parentElement) {
        if (parent.tagName === 'DETAILS') parent.open = true;
      }
      const line = hit.closest('p,li,dt,dd,td,.fold-label') || hit;
      line.classList.add('cited-line');
      hit.classList.add('cited-word');
      renderMath(copy);
      right.replaceChildren(name, copy);
      right.scrollTop += hit.getBoundingClientRect().top - right.getBoundingClientRect().top - right.clientHeight * .34;
      announce('Reading ' + item.title + ' alongside ' + title);
    }
    // Footnotes and same-leaf references stay within this copy.
    right.addEventListener('click', event => {
      const link = event.target.closest('a[href^="#along-"]');
      if (!link || modifiedClick(event)) return;
      const dest = document.getElementById(link.hash.slice(1));
      if (!dest) return;
      event.preventDefault();
      dest.tabIndex = -1;
      dest.focus({ preventScroll:true });
      dest.scrollIntoView({ block:'center' });
    });
    let current;
    for (const row of list.children) {
      const item = byRow.get(row);
      if (!item) continue;
      const choice = button('', () => select(item, choice));
      choice.append(item.summary.querySelector('.excerpt').cloneNode(true), item.summary.querySelector('.locator').cloneNode(true));
      const li = element('li');
      li.append(choice); choices.append(li);
      if (item === original) current = choice;
    }
    dialog.append(top, left, right);
    dialog.addEventListener('close', () => {
      dialog.remove();
      original.beside.focus({ preventScroll:true });
      if (narrow.matches) original.summary.focus({ preventScroll:true });
    });
    document.body.append(dialog);
    dialog.showModal();
    current.scrollIntoView({ block:'nearest' });
    select(original, current);
  }
  narrow.addEventListener('change', () => { if (narrow.matches && spread?.open) spread.close(); });
  return { restore };
};
