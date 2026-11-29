// The reader owns its DOM; no document content or styles enter the host window.
const viewport = document.getElementById('viewport');
const content = document.getElementById('document');
const box = document.getElementById('page-box');
const outline = document.getElementById('outline');
const styles = document.getElementById('document-styles');
let bridge, session = '', format = '', abort, deck, renderer, observer;
let scale = 1, zoom = 'fit', brightness = 100, page = 0, nativeWidth = 800, nativeHeight = 600;
let query = '', found = [], hit = 0, lastWheel = -Infinity, generation = 0;
let blobUrls = [], thumbnailStages = [], renderWarnings = new Set(), positionTimer;

function reportState() {
  bridge.previewState(session, {page:page + 1, pages:deck?.slides.length || 0, zoom,
    outline:!outline.hidden, canOutline:outline.childElementCount > 0, matches:found.length, hit:found.length ? hit + 1 : 0});
}
function warn(message) {
  if (renderWarnings.has(message)) return;
  renderWarnings.add(message); bridge.previewWarning(session, message);
}
function dispose() {
  ++generation; abort?.abort(); observer?.disconnect();clearTimeout(positionTimer);
  if (renderer) {
    renderer.disposePptxRenderStage(content);
    thumbnailStages.forEach(node => renderer.disposePptxRenderStage(node));
  }
  deck?.handler.dispose(); deck = null; renderer = null;
  [...blobUrls].forEach(url => URL.revokeObjectURL(url)); blobUrls = []; thumbnailStages = [];
  content.replaceChildren(); outline.replaceChildren(); styles.replaceChildren();
  CSS.highlights?.delete('office-find'); CSS.highlights?.delete('office-current');
  found = []; renderWarnings.clear();
}
function fitScale() {
  const padding = parseFloat(getComputedStyle(viewport).paddingLeft) * 2;
  const width = Math.max(120, viewport.clientWidth - padding);
  return Math.min(1, width / nativeWidth, ...(format === 'pptx' ? [Math.max(120, viewport.clientHeight - padding) / nativeHeight] : []));
}
function resize(anchor) {
  // Cached workspace tabs have no layout while hidden. Keep their last scale
  // and scroll range until the viewport is visible again.
  if (!viewport.clientWidth || !viewport.clientHeight) return;
  const before = content.getBoundingClientRect();
  const point = anchor && {x:(anchor.x - before.left) / scale, y:(anchor.y - before.top) / scale};
  scale = zoom === 'fit' ? fitScale() : Number(zoom) / 100;
  content.style.width = nativeWidth + 'px';
  content.style.transform = `scale(${scale})`;
  const height = format === 'pptx' ? nativeHeight : content.scrollHeight;
  box.style.width = nativeWidth * scale + 'px'; box.style.height = height * scale + 'px';
  if (point) {
    const after = content.getBoundingClientRect();
    viewport.scrollLeft += after.left + point.x * scale - anchor.x;
    viewport.scrollTop += after.top + point.y * scale - anchor.y;
  }
}
new ResizeObserver(() => {if (session) resize();}).observe(viewport);
new ResizeObserver(() => {if (session && format === 'docx') resize();}).observe(content);

function stage(index, thumbnail = false) {
  return renderer.renderSlideStage({document, slide:deck.slides[index], slides:deck.slides,
    currentSlideIndex:index, canvasSize:deck.canvasSize, mediaDataUrls:deck.mediaDataUrls,
    colorScheme:deck.colorScheme, fontScheme:deck.fontScheme, formatScheme:deck.formatScheme,
    tableStyleMap:deck.tableStyleMap, registry:renderer.registry, t:renderer.translate,
    reading:!thumbnail, interactive:false, linkedContent:false,
    onElementRenderError:() => warn('有图形未能显示，可通过打印版式或本机应用查看。')});
}
function showPage(index) {
  if (!deck) return;
  page = Math.max(0, Math.min(deck.slides.length - 1, index));
  renderer.disposePptxRenderStage(content);
  content.replaceChildren(stage(page));
  viewport.scrollTop = 0; viewport.scrollLeft = 0;
  outline.querySelectorAll('button').forEach((button, i) => button.setAttribute('aria-current',String(i === page)));
  outline.children[page]?.scrollIntoView({block:'nearest'});
  resize(); highlight(); reportState();
}
function makeThumbnails() {
  observer = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
      const index = Number(entry.target.dataset.page);
      const host = entry.target.querySelector('.thumbnail');
      const node = stage(index, true); thumbnailStages.push(node);
      const width = host.clientWidth || 112;
      node.style.transform = `scale(${width / nativeWidth})`;
      host.style.height = nativeHeight * width / nativeWidth + 'px';
      host.replaceChildren(node); observer.unobserve(entry.target);
    }
  }, {root:outline, rootMargin:'150px'});
  deck.slides.forEach((slide, index) => {
    const button = document.createElement('button'); button.type = 'button'; button.dataset.page = index;
    button.setAttribute('aria-label',`第 ${index + 1} 页`); button.setAttribute('aria-current',String(index === page));
    const thumb = document.createElement('span'); thumb.className = 'thumbnail';
    thumb.style.height = nativeHeight * 112 / nativeWidth + 'px';
    const number = document.createElement('span'); number.className = 'slide-number'; number.textContent = index + 1;
    button.append(thumb, number); button.onclick = () => showPage(index); outline.append(button); observer.observe(button);
  });
}
function makeOutline() {
  const headings = content.querySelectorAll('h1,h2,h3,p[class*="heading"],p[class*="Heading"]');
  for (const heading of [...headings].slice(0, 200)) {
    if (!heading.textContent.trim()) continue;
    const button = document.createElement('button'); button.type='button'; button.className='heading-link';
    button.textContent=heading.textContent; button.title=heading.textContent;
    button.onclick=()=>heading.scrollIntoView({block:'start'}); outline.append(button);
  }
}
function ranges() {
  const matches = [], needle = query.toLocaleLowerCase();
  if (!needle) return matches;
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT); let node;
  while ((node=walker.nextNode())) {
    if (node.parentElement.closest('style,script')) continue;
    const text = node.textContent.toLocaleLowerCase(); let at=0;
    while ((at=text.indexOf(needle,at)) !== -1) {
      const range=document.createRange(); range.setStart(node,at); range.setEnd(node,at+needle.length); matches.push(range); at+=needle.length;
    }
  }
  return matches;
}
function slideText(value) {
  if (!value || typeof value !== 'object') return '';
  if (typeof value.text === 'string') return value.text;
  return Object.entries(value).map(([key, item]) => key === 'text' && typeof item === 'string' ? item :
    Array.isArray(item) ? item.map(slideText).join(' ') : item && typeof item === 'object' ? slideText(item) : '').join(' ');
}
function highlight(scroll=false) {
  const matches=ranges();
  if (CSS.highlights) {
    CSS.highlights.set('office-find',new Highlight(...matches));
    const localIndex=format==='pptx'?found[hit]?.local || 0:hit;
    const current=matches[localIndex];
    CSS.highlights.set('office-current',new Highlight(...(current?[current]:[])));
    if(scroll&&current)current.startContainer.parentElement.scrollIntoView({block:'center'});
  }
}
function search(text, step=0) {
  if (query !== text) {query=text; hit=0; found=[];
    if (deck && query) deck.slides.forEach((slide,index)=>{
      const text=slideText(slide).toLocaleLowerCase(), needle=query.toLocaleLowerCase(); let at=0,local=0;
      while((at=text.indexOf(needle,at))!==-1){found.push({page:index,local:local++});at+=needle.length;}
    });
    else if(query)found=ranges().map((_,index)=>({local:index}));
  }
  if(found.length){hit=(hit+step+found.length)%found.length;if(deck&&found[hit].page!==page)showPage(found[hit].page);}
  highlight(Boolean(query)); reportState();
}

async function load(id, payload, view={}) {
  dispose(); const ticket=generation, started=performance.now(); session=id; format=payload.native_format;
  zoom=view.zoom || 'fit'; brightness=view.brightness || 100; page=0; query=''; hit=0; abort=new AbortController();
  outline.hidden=format !== 'pptx'; document.documentElement.style.setProperty('--reading-brightness',String(brightness/100));
  try {
    const response=await fetch(payload.url,{signal:abort.signal});
    if(!response.ok)throw Error('文件预览已失效，请重新打开。');
    const bytes=await response.arrayBuffer();
    if(ticket!==generation)return;
    if(format==='docx') {
      const {renderAsync}=await import('docx-preview');
      if(ticket!==generation)return;
      await renderAsync(bytes,content,styles,{inWrapper:true,ignoreHeight:true,breakPages:false,
        ignoreLastRenderedPageBreak:true,renderAltChunks:false,renderComments:false,useBase64URL:true});
      const first=content.querySelector('section.docx');
      nativeWidth=first?.offsetWidth || 800; makeOutline(); resize();
      content.querySelectorAll('img').forEach(image=>image.addEventListener('load',()=>resize(),{once:true}));
    } else if(format==='pptx') {
      const api=await import('./pptx-preview.js');
      if(ticket!==generation)return;
      renderer=api;
      const loaded=await api.loadPresentation(bytes,{allowExternalImages:false,maxUncompressedBytes:150*1024*1024,limits:{maxSlides:500,maxShapes:50000}});
      if(ticket!==generation){loaded.handler.dispose();api.revokeBlobUrls(loaded.blobUrls);return;}
      deck=loaded;
      if(!deck.slides.length)throw Error('演示文稿中没有幻灯片。');
      blobUrls.push(...deck.blobUrls); nativeWidth=deck.canvasSize.width; nativeHeight=deck.canvasSize.height;
      const fonts=api.buildEmbeddedFontStyles(deck.embeddedFonts,(bytes,mime)=>{const url=URL.createObjectURL(new Blob([bytes],{type:mime}));blobUrls.push(url);return url;});
      if(fonts.fontFaceCss){const style=document.createElement('style');style.textContent=fonts.fontFaceCss;styles.append(style);}
      makeThumbnails(); showPage(Math.min(Number(view.page || 1)-1,deck.slides.length-1));
      if(deck.warnings.length)warn('部分对象可能未完整显示，可通过打印版式或本机应用核对。');
    } else throw Error('此文件类型暂不支持原生预览。');
    if(ticket!==generation)return;
    // The host keeps a new frame hidden until this acknowledgement. Chromium
    // pauses animation frames there, so readiness must follow completed layout,
    // not wait for a paint that only becomes possible after previewLoaded.
    resize();if(format==='docx')viewport.scrollTop=(Number(view.scrollY)||0)*scale;
    reportState(); bridge.previewLoaded(session,{elapsed_ms:performance.now()-started});
  } catch(error) {if(ticket===generation&&error.name!=='AbortError')bridge.reportError(String(error.message || error));}
}
window.coworkEditor={load,dispose,
  setTheme(theme){for(const [key,value] of Object.entries(theme || {}))document.documentElement.style.setProperty('--preview-'+key,value);},
  command(value){
    if(value.type==='zoom'){zoom=value.step?Math.round(Math.max(25,Math.min(300,scale*100+value.step))):value.value;resize();reportState();}
    if(value.type==='brightness'){brightness=value.value;document.documentElement.style.setProperty('--reading-brightness',String(brightness/100));}
    if(value.type==='outline'){outline.hidden=!outline.hidden;resize();reportState();}
    if(value.type==='page')showPage(value.value-1);
    if(value.type==='find')search(value.query,value.step || 0);
  },getViewState(){return {session,page:page+1,zoom,brightness,scrollY:viewport.scrollTop/scale};}
};
viewport.addEventListener('scroll',()=>{
  if(format!=='docx')return;
  clearTimeout(positionTimer);positionTimer=setTimeout(()=>bridge.previewState(session,{scrollY:viewport.scrollTop/scale}),100);
},{passive:true});
viewport.addEventListener('wheel',event=>{
  if(event.ctrlKey||event.metaKey){event.preventDefault();zoom=Math.round(Math.max(25,Math.min(300,scale*100+(event.deltaY<0?10:-10))));resize({x:event.clientX,y:event.clientY});reportState();return;}
  if(!deck||Math.abs(event.deltaY)<=Math.abs(event.deltaX))return;
  const direction=Math.sign(event.deltaY),canScroll=direction>0?viewport.scrollTop+viewport.clientHeight<viewport.scrollHeight-2:viewport.scrollTop>2;
  if(canScroll)return;
  event.preventDefault();if(performance.now()-lastWheel<300)return;
  const next=Math.max(0,Math.min(deck.slides.length-1,page+direction));if(next===page)return;
  lastWheel=performance.now();showPage(next);
},{passive:false});
document.addEventListener('keydown',event=>{
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'){event.preventDefault();bridge.previewFind(session);}
  if((event.ctrlKey||event.metaKey)&&['+','=','-','0'].includes(event.key)){
    event.preventDefault();window.coworkEditor.command(event.key==='0'?{type:'zoom',value:'fit'}:{type:'zoom',step:event.key==='-'?-10:10});
  }
  if(deck&&['ArrowDown','ArrowRight','PageDown','ArrowUp','ArrowLeft','PageUp'].includes(event.key)){event.preventDefault();showPage(page+(['ArrowDown','ArrowRight','PageDown'].includes(event.key)?1:-1));}
});
document.addEventListener('click',event=>{const link=event.target.closest('a');if(link){event.preventDefault();if(link.hash){document.getElementById(link.hash.slice(1))?.scrollIntoView();}}},true);
window.addEventListener('pagehide',dispose);
window.connectDesktopBridge('officePreview',value=>{bridge=value;bridge.ready('office-preview');});
