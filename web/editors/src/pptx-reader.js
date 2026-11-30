// Owns only presentation layout. The host owns the controls and the saved file view.
export function createSlideReader({session, deck, render, release, view, report, highlight}) {
  const viewport = document.getElementById('viewport');
  const content = document.getElementById('document');
  const film = document.getElementById('filmstrip');
  const jump = document.getElementById('slide-jump');
  const {width, height} = deck.canvasSize;
  const last = deck.slides.length - 1;
  const titles = deck.slides.map(slide => slide.elements.find(element =>
    ['title','ctrTitle'].includes(element.placeholderType) && element.text?.trim())?.text.replace(/\s+/g,' ').trim());
  let page = Math.max(0, Math.min(last, (view.page || 1) - 1));
  let offset = page + 1 === view.page ? view.offset || 0 : 0;
  let layout = view.layout || 'auto', strip = view.strip !== false, overview = false;
  let mode = '', scale = 1, zoom = view.zoom || 'fit', geometry = '', programScroll = -1;
  let scrollTimer, selected = -1, measuredWidth = 0, measuredHeight = 0;
  const mounted = new Map();
  const slots = new Map();
  const observers = new Map();
  document.body.classList.add('ppt-reader');
  document.body.style.setProperty('--slide-ratio', width + ' / ' + height);

  function state() {
    return {page:page + 1, layout, mode, strip, offset, compact:document.documentElement.clientWidth < 420};
  }
  function scaleNode(slot, node) {
    node.style.transform = 'scale(' + (slot.getBoundingClientRect().width / width) + ')';
  }
  function mount(slot) {
    if (mounted.has(slot)) return;
    const node = render(Number(slot.dataset.slideIndex), slot.dataset.thumbnail === 'true');
    slot.append(node);
    mounted.set(slot,node);
    scaleNode(slot,node);
  }
  function unmount(slot) {
    const node = mounted.get(slot);
    if (node) { release(node); node.remove(); mounted.delete(slot); }
  }
  function clear(container) {
    observers.get(container)?.disconnect();
    observers.delete(container);
    for (const slot of mounted.keys()) if (container.contains(slot)) unmount(slot);
    container.replaceChildren();
    if (container === content) slots.clear();
  }
  function fill(container, indices, thumbnails) {
    clear(container);
    const observer = new IntersectionObserver(entries => {
      if (observers.get(container) !== observer) return;
      for (const entry of entries) {
        if (entry.isIntersecting) mount(entry.target);
        else if (thumbnails || mode === 'flow') unmount(entry.target);
      }
      if (!thumbnails) highlight();
    }, {root:container === content ? viewport : container,rootMargin:'200px'});
    observers.set(container,observer);
    const fragment = document.createDocumentFragment();
    for (const i of indices) {
      const item = document.createElement(thumbnails ? 'button' : 'figure');
      const name = '第 ' + (i+1) + ' 页' + (titles[i] ? '　' + titles[i] : '');
      const slot = document.createElement('span');
      slot.className = 'slide-surface';
      slot.dataset.slideIndex = i;
      slot.dataset.thumbnail = String(thumbnails);
      if (thumbnails) {
        item.type = 'button'; item.setAttribute('aria-label',name); item.title = name;
        item.setAttribute('aria-current',String(i === page));
        item.onclick = () => { go(i); viewport.focus({preventScroll:true}); };
      } else slots.set(i,slot);
      const label = document.createElement('span');
      label.className = 'slide-caption'; label.textContent = container === film ? i+1 : name;
      item.append(slot,label); fragment.append(item); observer.observe(slot);
    }
    container.append(fragment);
  }
  function selectPage() {
    for (const nav of [film,jump,...(overview ? [content] : [])]) {
      nav.children[selected]?.setAttribute('aria-current','false');
      nav.children[page]?.setAttribute('aria-current','true');
    }
    selected = page;
    const thumb = film.children[page];
    if (thumb) {
      const left = thumb.getBoundingClientRect().left - film.getBoundingClientRect().left;
      if (left < 0) film.scrollLeft += left;
      else if (left + thumb.offsetWidth > film.clientWidth) film.scrollLeft += left + thumb.offsetWidth - film.clientWidth;
    }
  }
  function closeJump() {
    if (!jump.hidden) { jump.hidden = true; clear(jump); }
  }
  function toggleJump() {
    if (!jump.hidden) { closeJump(); return; }
    jump.hidden = false;
    fill(jump,deck.slides.keys(),true);
    jump.children[page].focus();
  }
  function resize(value = zoom, anchor) {
    zoom = value;
    const paneWidth = document.documentElement.clientWidth;
    if (!paneWidth || !viewport.clientHeight) {
      // A cached/pending iframe can load before it has a viewport. Render
      // its saved slide synchronously for readiness, then fit it when shown.
      if (!mode && !slots.size) { fill(content,[page],false); mount(slots.get(page)); }
      return;
    }
    const target = anchor && document.elementFromPoint(anchor.x,anchor.y)?.closest('.slide-surface');
    const before = target?.getBoundingClientRect();
    const next = overview ? 'grid' : layout === 'auto' ? (paneWidth < 640 ? 'flow' : 'stage') : layout;
    const changed = next !== mode;
    if (changed) {
      mode = next; document.body.dataset.slideMode = mode;
      fill(content,mode === 'stage' ? [page] : deck.slides.keys(),mode === 'grid');
      console.info('native_preview_layout',JSON.stringify({session,page:page+1,mode,width:paneWidth}));
    }
    const showFilm = mode === 'stage' && strip;
    if (film.hidden === showFilm) {
      film.hidden = !showFilm;
      if (showFilm) fill(film,deck.slides.keys(),true);
      else clear(film);
    }
    const availableWidth = Math.max(1,viewport.clientWidth - 32);
    scale = zoom === 'fit' ? availableWidth / width : Number(zoom) / 100;
    if (mode === 'stage' && zoom === 'fit') scale = Math.min(scale,Math.max(1,viewport.clientHeight - 32) / height);
    content.style.setProperty('--slide-width',Math.floor(width * scale) + 'px');
    const key = [mode,viewport.clientWidth,viewport.clientHeight,scale,paneWidth].join('/');
    if (key !== geometry || changed) {
      geometry = key;
      measuredWidth = paneWidth; measuredHeight = viewport.clientHeight;
      for (const [slot,node] of mounted) scaleNode(slot,node);
      if (mode === 'flow') restoreFlow();
      else if (changed) viewport.scrollTo(0,0);
      if (changed && slots.has(page)) mount(slots.get(page));
      if (changed && mode === 'grid') content.children[page]?.focus();
      selectPage();
      if (changed) highlight();
      report();
    }
    if (before?.width && target.isConnected) {
      const after = target.getBoundingClientRect();
      viewport.scrollLeft += after.left + (anchor.x-before.left)*after.width/before.width - anchor.x;
      viewport.scrollTop += after.top + (anchor.y-before.top)*after.height/before.height - anchor.y;
    }
  }
  function restoreFlow() {
    const slot = slots.get(page);
    viewport.scrollTop += slot.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 16 + offset * slot.offsetHeight;
    programScroll = viewport.scrollTop;
  }
  function go(index) {
    const next = Math.max(0,Math.min(last,index));
    if (page !== next) offset = 0;
    page = next; overview = false; closeJump();
    resize();
    if (mode === 'stage' && !slots.has(page)) fill(content,[page],false);
    const slot = slots.get(page);
    if (slot) mount(slot);
    if (mode === 'flow') restoreFlow();
    else viewport.scrollTo(0,0);
    selectPage();
    highlight(); report();
  }
  function scroll() {
    if (mode !== 'flow' || document.documentElement.clientWidth !== measuredWidth || viewport.clientHeight !== measuredHeight || viewport.scrollTop === programScroll) return;
    programScroll = -1;
    const stride = content.children[1]?.offsetTop - content.children[0].offsetTop;
    const index = stride > 0 ? Math.min(last,Math.floor(viewport.scrollTop / stride)) : 0;
    page = viewport.scrollTop > 0 && viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 1 ? last : index;
    const slot = slots.get(page);
    offset = Math.max(0,Math.min(1,(viewport.getBoundingClientRect().top + 16 - slot.getBoundingClientRect().top) / slot.offsetHeight));
    selectPage(); clearTimeout(scrollTimer); scrollTimer = setTimeout(report,80);
  }
  function command(value) {
    if (value.type === 'layout') { layout = value.value; overview = false; closeJump(); }
    if (value.type === 'overview') { overview = !overview; closeJump(); }
    if (value.type === 'strip') strip = !strip;
    if (value.type === 'jump') toggleJump();
    resize(); report();
  }
  function escape() {
    if (!jump.hidden) closeJump();
    else if (overview) command({type:'overview'});
    else return false;
    viewport.focus({preventScroll:true});
    return true;
  }
  function dismiss(event) {
    if (!jump.contains(event.target)) closeJump();
  }
  viewport.addEventListener('scroll',scroll,{passive:true});
  document.addEventListener('pointerdown',dismiss);
  return {state, resize, go, command, escape, slots, get scale(){return scale;}, dispose(){
    clearTimeout(scrollTimer);
    viewport.removeEventListener('scroll',scroll); document.removeEventListener('pointerdown',dismiss);
    [content,film,jump].forEach(clear);
    film.hidden = jump.hidden = true;
    document.body.classList.remove('ppt-reader'); delete document.body.dataset.slideMode;
  }};
}
