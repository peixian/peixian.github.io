'use strict';
// Enhancements to the published Org body, including copies read in place.
// Keep native text, table cells and targets as the source of truth.
window.ForestManuscript = function ({ narrow, modifiedClick, scheduleOutline, announce, localVisit }) {
  const $ = selector => document.querySelector(selector);
  const note = $('#note'), toc = $('#toc');
  const create = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  function button(text, action) {
    const node = create('button', 'text-control', text);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }
  function blockPairs(body) {
    // In a bilingual example, the translation often occupies a one-item
    // sublist. Keep the list semantics and stack pairs that need more room.
    for (const list of body.querySelectorAll('li > p:first-child + ul:last-child')) {
      const translation = list.firstElementChild, prompt = list.previousElementSibling;
      if (list.children.length !== 1 || translation.children.length || /\p{Script=Latin}/u.test(translation.textContent) ||
          !/^\s*\p{Script=Arabic}/u.test(translation.textContent) ||
          !/^\s*\p{Script=Latin}/u.test(prompt.textContent)) continue;
      const item = list.parentElement;
      translation.lang = 'ar';
      item.classList.add('translation');
      if (prompt.textContent.trim().length > 30 || translation.textContent.trim().length > 24) {
        item.classList.add('stacked');
      }
    }
    for (const title of body.querySelectorAll('.section-title, .tree-heading > a:not(.slug)')) {
      title.dir = 'auto';
      if (/\p{Script=Arabic}/u.test(title.textContent) && !/\p{Script=Latin}/u.test(title.textContent)) title.lang = 'ar';
    }
  }

  // Remember a visible word when changing the line setting in a long
  // paragraph. A paragraph top can be several screens above the reader.
  function firstVisibleWord() {
    const top = $('.header').getBoundingClientRect().bottom + 10;
    const line = Array.from(note.querySelectorAll('.prose-line')).find(e => e.getBoundingClientRect().bottom > top);
    if (!line || line.getBoundingClientRect().top >= innerHeight) return null;
    const text = line.firstChild, range = document.createRange();
    let start = 0, end = text.length - 1;
    while (start < end) {
      const i = Math.floor((start + end) / 2);
      range.setStart(text, i); range.setEnd(text, i + 1);
      if (range.getBoundingClientRect().top < top) start = i + 1;
      else end = i;
    }
    range.setStart(text, start); range.setEnd(text, start + 1);
    return range;
  }
  const breaks = $('#line-breaks');
  breaks?.addEventListener('click', () => {
    const word = firstVisibleWord(), y = word?.getBoundingClientRect().top;
    const joined = note.classList.toggle('join-lines');
    breaks.textContent = joined ? 'Show original line breaks' : 'Join soft lines';
    breaks.setAttribute('aria-pressed', String(joined));
    if (word) window.scrollBy(0, word.getBoundingClientRect().top - y);
    scheduleOutline();
  });

  function prepareTable(table) {
    const frame = create('div', 'table-scroll');
    frame.setAttribute('role', 'region');
    frame.setAttribute('aria-label', table.caption?.textContent || 'Table');
    table.before(frame); frame.append(table);
    const header = table.tHead?.rows[0], count = header?.cells.length - 1;
    // Only page simple comparison tables. A second header row or a
    // merged cell would make "one column" an ambiguous unit.
    const simple = count >= 2 && table.tHead.rows.length === 1 &&
      !table.querySelector('[colspan],[rowspan]') &&
      Array.from(table.rows).every(row => row.cells.length === count + 1);
    const controls = create('div', 'columns');
    const prev = button('‹ Prev', () => move(-1)), next = button('Next ›', () => move(1));
    const label = create('span');
    label.setAttribute('role', 'status');
    controls.append(prev, label, next);
    controls.hidden = true;
    if (simple) {
      frame.before(controls);
      for (const th of header.cells) th.scope = 'col';
    }
    let column = 0, step = 0;
    function describe() {
      if (!step) return;
      column = Math.min(count - 1, Math.max(0, Math.round(frame.scrollLeft / step)));
      const text = 'Column ' + (column + 1) + ' of ' + count;
      if (label.textContent !== text) label.textContent = text;
      prev.setAttribute('aria-disabled', String(column === 0));
      next.setAttribute('aria-disabled', String(column === count - 1));
    }
    function move(delta) {
      if (step) frame.scrollLeft = step * (column + delta);
      describe();
    }
    frame.addEventListener('scroll', describe, { passive:true });
    let lastWidth = 0;
    function measure() {
      const width = frame.clientWidth;
      if (!width || width === lastWidth) return;
      lastWidth = width;
      frame.classList.remove('paged');
      const em = parseFloat(getComputedStyle(table).fontSize);
      // Leave a compact table alone when it already fits. The minimum
      // readable width of a long heading counts, even if CSS can break it.
      const paged = simple && (table.scrollWidth > width + 1 ||
        (width < 9 * em * (count + 1) && Array.from(header.cells).some(c => c.textContent.length > 14)));
      controls.hidden = !paged;
      if (paged) {
        const pin = Math.min(Math.round(em * 6.45), Math.floor(width * .39));
        step = width - pin;
        frame.style.setProperty('--pin', pin + 'px');
        frame.style.setProperty('--column', step + 'px');
        frame.style.setProperty('--total', (pin + step * count) + 'px');
        frame.classList.add('paged');
        move(0);
      } else step = 0;
      const overflow = frame.scrollWidth > width + 1;
      frame.tabIndex = overflow ? 0 : -1;
      if (overflow) frame.setAttribute('aria-label', 'Scroll table horizontally');
    }
    // Paging also changes the height of the observed frame. Apply the
    // new widths outside ResizeObserver's delivery cycle (notably WebKit).
    const observer = new ResizeObserver(() => {
      if (frame.clientWidth !== lastWidth) requestAnimationFrame(measure);
    });
    observer.observe(frame);
    measure();
  }

  let viewer;
  function viewFigure(target, caption) {
    if (viewer?.open) return;
    const dialog = create('dialog', 'figure-view');
    viewer = dialog;
    dialog.setAttribute('aria-label', caption);
    const back = button('« Back to text', () => dialog.close());
    const head = create('div', 'figure-head');
    head.append(back);
    const logo = $('.logo');
    if (logo) {
      const name = create('bdi', 'logo', logo.textContent);
      head.append(name);
    }
    const canvas = create('div', 'figure-canvas');
    canvas.tabIndex = 0;
    const image = new Image();
    image.alt = target.alt;
    image.src = target.currentSrc || target.src;
    canvas.append(image);
    const foot = create('div', 'figure-foot');
    const scale = button('Enlarge', () => zoom(!large));
    foot.append(create('span', '', caption), scale);
    dialog.append(head, canvas, foot);
    document.body.append(dialog);
    let large = false;
    function zoom(expand) {
      large = expand;
      image.style.width = large ? Math.max(canvas.clientWidth * 1.5,
        Math.min(image.naturalWidth, 2 * canvas.clientWidth)) + 'px' : '';
      image.classList.toggle('large', large);
      canvas.scrollLeft = (canvas.scrollWidth - canvas.clientWidth) / 2;
      canvas.scrollTop = (canvas.scrollHeight - canvas.clientHeight) / 2;
      scale.textContent = large ? 'Full figure »' : 'Enlarge';
    }
    const resize = () => zoom(large);
    window.addEventListener('resize', resize);
    image.addEventListener('click', () => zoom(!large));
    dialog.addEventListener('close', () => {
      window.removeEventListener('resize', resize);
      dialog.remove();
      target.focus({ preventScroll:true });
    });
    target.focus({ preventScroll:true });
    dialog.showModal();
    image.decode().then(() => {
      if (dialog.open) zoom(narrow.matches && image.naturalWidth > canvas.clientWidth * 1.12);
    }).catch(() => { if (dialog.open) foot.firstChild.textContent = 'Figure unavailable'; });
  }
  function prepare(body) {
    blockPairs(body);
    body.querySelectorAll('table').forEach(prepareTable);
    body.querySelectorAll('img').forEach((image, i) => {
      if (image.closest('a, button, summary')) return;
      const caption = image.closest('figure')?.querySelector('figcaption')?.textContent || 'Fig. ' + (i + 1);
      image.tabIndex = 0;
      image.setAttribute('role', 'button');
      image.setAttribute('aria-haspopup', 'dialog');
      image.setAttribute('aria-label', 'Enlarge ' + caption + (image.alt ? ' · ' + image.alt : ''));
      image.addEventListener('click', () => viewFigure(image, caption));
      image.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); viewFigure(image, caption); }
      });
    });
  }

  // The destination is the original Org definition. The reading position is
  // the *call*, including its occurrence when a number is used more than once.
  const calls = new Map();
  let active, endnotes = false;
  const ordinal = n => ['first', 'second', 'third', 'fourth', 'fifth'][n] || 'reference ' + (n + 1) + ' to';
  const mode = button('Use endnotes', () => {
    endnotes = !endnotes;
    mode.textContent = endnotes ? 'Use nearby footnotes' : 'Use endnotes';
    if (endnotes && active?.aside) jump(active, false, true);
  });
  for (const def of note.querySelectorAll('.footnote-definition')) {
    const sup = def.querySelector(':scope > sup'), body = def.querySelector('.footnote-body');
    if (!sup || !body) continue;
    const links = Array.from(sup.querySelectorAll('a'));
    const number = links[0]?.textContent;
    const returns = create('div', 'footnote-returns');
    links.forEach((link, i) => {
      const call = document.getElementById(link.hash.slice(1));
      if (!call) return;
      const name = (links.length > 1 ? ordinal(i) + ' ' : '') + number;
      const info = { call, def, body, link, name, number, index:i, repeated:links.length > 1 };
      calls.set(call.id, info);
      call.setAttribute('aria-label', 'Footnote ' + number + (info.repeated ? ', reference ' + (i + 1) : ''));
      link.textContent = '« Back to ' + name;
      link.addEventListener('click', event => {
        if (modifiedClick(event)) return;
        event.preventDefault();
        returnTo(info);
      });
      returns.append(link);
      call.addEventListener('click', event => {
        if (modifiedClick(event)) return;
        event.preventDefault();
        if (active === info && info.aside) returnTo(info);
        else jump(info, !endnotes, Boolean(active?.aside));
      });
    });
    if (returns.childElementCount) {
      sup.textContent = number + '.';
      def.append(returns);
      def.tabIndex = -1;
    }
  }
  if (calls.size) {
    const tools = toc?.querySelector('.tree-tools');
    if (tools) tools.before(mode);
    else (toc?.querySelector('.toc-body') || $('.document-header')).append(mode);
  }
  function clear() {
    if (!active) return;
    active.call.removeAttribute('aria-current');
    active.link.removeAttribute('aria-current');
    active.def.classList.remove('reading-definition');
    active.aside?.remove();
    active.aside = null;
    active = null;
  }
  function placeAside() {
    if (!active?.aside) return;
    const { call, aside } = active;
    const focus = aside.contains(document.activeElement) ? document.activeElement : null;
    const y = call.getBoundingClientRect().top;
    if (!narrow.matches && toc) {
      toc.prepend(aside);
      toc.scrollTop = 0;
    } else {
      const block = call.closest('table')?.closest('.table-scroll') || call.closest('p, blockquote');
      if (block) block.after(aside);
      else (call.closest('li,dd') || call.parentElement).append(aside);
    }
    if (focus) focus.focus({ preventScroll:true });
    if (y > 0 && y < innerHeight) window.scrollBy(0, call.getBoundingClientRect().top - y);
  }
  narrow.addEventListener('change', placeAside);
  function jump(info, nearby, replace) {
    const top = replace && active === info ? info.top : info.call.getBoundingClientRect().top;
    if (!replace) history.replaceState({ ...history.state, returnCall:info.call.id, callTop:top }, '');
    const state = { ...localVisit(replace), footnote:info.call.id, callTop:top, nearby };
    history[replace ? 'replaceState' : 'pushState'](state, '', info.call.hash);
    show(info, state);
  }
  function show(info, state) {
    const { call, link, body, def, number, name } = info;
    clear();
    active = info;
    info.top = state.callTop;
    call.setAttribute('aria-current', 'true');
    link.setAttribute('aria-current', 'true');
    if (!state.nearby) {
      for (let parent = def.parentElement; parent; parent = parent.parentElement) {
        if (parent.tagName === 'DETAILS') parent.open = true;
      }
      def.classList.add('reading-definition');
      def.focus({ preventScroll:true });
      def.scrollIntoView({ block:'center' });
      return;
    }
    const aside = create('aside', 'near-note');
    const heading = 'Footnote ' + number + (info.repeated ? ' · ' +
      (info.index < 5 ? ordinal(info.index) + ' reference' : 'reference ' + (info.index + 1)) : '');
    aside.tabIndex = -1;
    aside.setAttribute('aria-label', heading);
    const copy = body.cloneNode(true);
    copy.querySelectorAll('.linked-note').forEach(n => n.remove());
    copy.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
    const actions = create('div', 'footnote-returns');
    actions.append(button('« Back to ' + name, () => returnTo(info)),
      button('All footnotes', () => jump(info, false, true)));
    aside.append(create('strong', '', heading), copy, actions);
    info.aside = aside;
    placeAside();
    aside.focus({ preventScroll:true });
    if (narrow.matches || !toc) {
      if (aside.getBoundingClientRect().bottom > innerHeight - 10) aside.scrollIntoView({ block:'nearest' });
    }
    announce(heading);
  }
  function returnTo(info) {
    const state = history.state;
    if (state?.footnote === info.call.id) {
      history.back();
      return;
    }
    clear();
    history.pushState(localVisit(), '', '#' + info.call.id);
    focusCall(info.call);
  }
  function focusCall(call, top) {
    for (let parent = call.parentElement; parent; parent = parent.parentElement) {
      if (parent.tagName === 'DETAILS') parent.open = true;
    }
    call.focus({ preventScroll:true });
    if (top >= $('.header').offsetHeight && top < innerHeight - 10) {
      window.scrollBy(0, call.getBoundingClientRect().top - top);
    } else call.scrollIntoView({ block:'center' });
  }
  function restore() {
    const state = history.state;
    const info = calls.get(state?.footnote);
    if (info && location.hash === info.call.hash) {
      if (active !== info || Boolean(info.aside) !== state.nearby) show(info, state);
      return true;
    }
    clear();
    const origin = calls.get(state?.returnCall);
    if (origin) { focusCall(origin.call, state.callTop); return true; }
    return false;
  }
  window.addEventListener('popstate', () => {
    // Opening a second call replaces the first margin note. Back should
    // still land at the most recent call, without a stack of old asides.
    if (active && history.state?.returnCall && history.state.returnCall !== active.call.id) {
      history.replaceState({ ...history.state, returnCall:active.call.id, callTop:active.top }, '');
    }
    if (active || history.state?.footnote || history.state?.returnCall) requestAnimationFrame(restore);
  });
  return {
    prepare, restore,
    escape() {
      if (!active) return false;
      returnTo(active);
      return true;
    },
  };
};
