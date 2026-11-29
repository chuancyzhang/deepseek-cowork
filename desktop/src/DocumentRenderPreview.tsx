import {useCallback, useEffect, useRef, useState} from 'react';
import {CircleAlert, ClipboardCheck, Image as ImageIcon, Info} from 'lucide-react';
import {ImagePreview} from './ImageAttachment';

type PageImage = {path?: string; sha256?: string; pages: number[]; width: number; height: number};
type LoadedImage = {url?: string; error?: string};
type Conclusion = {page: number; summary: string; issues: {type: string; description: string}[]};
type Gallery = {identity: string; images: PageImage[]; loaded: Record<number, LoadedImage>; error?: string};
const pageNumbers = (value: any): number[] => Array.isArray(value) ? value.filter(page => Number.isInteger(page) && page > 0) : [];

export function documentRenderTitle(result: any, args: any) {
  const review = result?.visual_review;
  const overview = (review?.kind || args?.review_kind) === 'overview';
  const pages = (result?.pages || []).flatMap((image: any) => pageNumbers(image.page_numbers || [image.page]));
  const count = pages.length || pageNumbers(review?.page_numbers).length;
  const title = overview ? '渲染文档总览' : review?.state === 'completed' ? '渲染并检查文档' : '渲染文档';
  return title + (count && !overview ? ` · ${count} 页` : '');
}

export function documentRenderScope(args: any) {
  const options = args?.excel_options;
  if (!options || !/\.(?:xlsx?|xlsm|xltx|xltm)$/i.test(args?.path || '')) return '';
  return options.mode === 'region' ? ['区域阅读', options.sheet, options.range].filter(Boolean).join(' · ') : options.mode === 'print' ? '打印预览' : '';
}

export default function DocumentRenderPreview({cid, callId, sourcePath, result, onFile}: {
  cid: string; callId: string; sourcePath: string; result: any; onFile: (path: string) => void;
}) {
  const review = result.visual_review;
  const batchId = String(review?.id || '');
  const plainImages = JSON.stringify((result.pages || []).map((page: any) => ({
    path: page.path, pages: pageNumbers(page.page_numbers || [page.page]), width: page.width, height: page.height,
  })));
  const identity = JSON.stringify([cid, callId, sourcePath, batchId, plainImages]);
  const [gallery, setGallery] = useState<Gallery | null>(null);
  const [selected, setSelected] = useState<{index: number; url: string; trigger: HTMLButtonElement} | null>(null);
  const loader = useRef<(index: number) => Promise<string>>(async () => {throw new Error('页面图片尚未准备好');});
  const loadImage = useCallback((index: number) => loader.current(index), []);
  const current = gallery?.identity === identity ? gallery : null;
  const images = current?.images || [];
  const conclusions: Conclusion[] = Array.isArray(review?.conclusions) ? review.conclusions : [];
  const overview = review?.kind === 'overview' || (result.pages || []).some((page: any) => Array.isArray(page.page_numbers));
  const fileName = sourcePath.split(/[\\/]/).pop() || '文档';
  const label = (image: PageImage, index: number) => overview ? `总览 ${index + 1}` : image.pages.length ? `第 ${image.pages.join('、')} 页` : '页面图片';
  const rows = (image: PageImage) => conclusions.filter(row => image.pages.includes(row.page));

  useEffect(() => {
    let active = true;
    const urls = new Set<string>(), requests = new Map<number, Promise<string>>();
    const trace = {conversation_id: cid, call_id: callId, batch_id: batchId || undefined};
    const release = (url: string) => void window.cowork.call('file.release_preview', {url})
      .catch(error => console.warn('document_render_preview.release_failed', trace, error.message));
    setSelected(null);
    setGallery(null);
    console.info('document_render_preview.start', trace);
    async function prepare() {
      try {
        const batch = batchId ? await window.cowork.call('file.review_batch', {conversation_id: cid, path: sourcePath, batch_id: batchId}) : null;
        if (!active) return;
        const items: PageImage[] = batch ? batch.images : JSON.parse(plainImages);
        if (!Array.isArray(items) || !items.length) throw new Error('本次结果未包含可预览的图片。');
        loader.current = (index: number) => {
          const cached = requests.get(index);
          if (cached) return cached;
          const image = items[index];
          if (!active || !image) return Promise.reject(new Error('页面预览已关闭'));
          const request = window.cowork.call(batchId ? 'file.review_image' : 'file.open', {
            conversation_id: cid, transient: true,
            ...(batchId ? {path: sourcePath, batch_id: batchId, sha256: image.sha256} : {path: image.path}),
          }).then(file => {
            const url = file.payload?.url;
            if (!url) throw new Error('图片读取未返回预览地址');
            // A late IPC result still owns a grant, even after this expansion is gone.
            if (!active) {release(url); throw new Error('页面预览已关闭');}
            urls.add(url);
            return url;
          }).catch(error => {
            if (!batchId && error.message === '文件不存在或已被移动，请恢复原文件后重新打开。') {
              throw new Error('历史预览图片不存在或已清理。');
            }
            throw error;
          });
          requests.set(index, request);
          return request;
        };
        setGallery({identity, images: items, loaded: {}});
        await Promise.all(items.map(async (_, index) => {
          let value: LoadedImage;
          try {value = {url: await loadImage(index)};}
          catch (error) {
            value = {error: (error as Error).message};
            if (active) console.warn('document_render_preview.image_failed', {...trace, index}, value.error);
          }
          if (active) setGallery(previous => previous?.identity === identity
            ? {...previous, loaded: {...previous.loaded, [index]: value}} : previous);
        }));
        if (active) console.info('document_render_preview.complete', {...trace, images: items.length, loaded: urls.size});
      } catch (error) {
        if (!active) return;
        console.warn('document_render_preview.failed', trace, (error as Error).message);
        setGallery({identity, images: [], loaded: {}, error: (error as Error).message});
      }
    }
    void prepare();
    return () => {active = false; urls.forEach(release);};
  }, [cid, callId, sourcePath, batchId, plainImages, identity, loadImage]);

  const issues = conclusions.filter(row => row.issues?.length).length;
  const reviewText = !review ? '尚未进行视觉检查。'
    : review.state === 'completed' ? (overview ? '总览检查完成，不代表逐页细节已检查。' : `检查完成${issues ? ` · ${issues} 页有意见` : ' · 本批未返回问题'}`)
      : review.reason || ({reviewing: '正在进行视觉检查…', failed: '视觉检查未完成。', interrupted: '视觉检查已中断。'}[review.state as string] || '尚未完成视觉检查。');
  const ReviewIcon = review?.state === 'completed' ? ClipboardCheck : Info;
  return <div className="document-render-preview">
    {!current ? <p className="muted" role="status">正在读取页面图片…</p>
      : current.error ? <p className="error-text" role="alert">{current.error}</p>
        : <div className="document-render-thumbnails" aria-label="本次生成的图片">
          {images.map((image, index) => {
            const loaded = current.loaded[index];
            const ready = Boolean(loaded?.url && !loaded.error);
            const opinions = rows(image).reduce((sum, row) => sum + row.issues.length, 0);
            const ratio = image.width > 0 && image.height > 0 ? image.width / image.height : 1;
            const width = Math.max(96, Math.min(178, 124 * ratio));
            return <button type="button" className="document-render-thumbnail" key={index + ':' + (image.sha256 || image.path || '')}
              style={{width}} aria-haspopup="dialog" aria-label={'查看' + label(image, index)}
              onClick={event => setSelected({index, url: loaded?.error ? '' : loaded?.url || '', trigger: event.currentTarget})}>
              <span className="document-render-picture" data-placeholder={!ready || undefined} style={{height: ready ? Math.min(124, width / ratio) : undefined}}>
                {ready ? <img src={loaded.url} alt={label(image, index)} onError={() => setGallery(previous => previous?.identity === identity
                  ? {...previous, loaded: {...previous.loaded, [index]: {error: '图片读取失败'}}} : previous)}/>
                  : <span className="document-render-image-status">{loaded?.error ? <CircleAlert size={18}/> : <ImageIcon size={18}/>}<span>{loaded?.error || '正在加载…'}</span></span>}
              </span>
              <span className="document-render-caption"><span>{label(image, index)}</span>{opinions > 0 && <span className="document-render-opinions"><CircleAlert size={12}/>{opinions} 条意见</span>}</span>
              {overview && <span className="document-render-pages">第 {image.pages.join('、')} 页</span>}
            </button>;
          })}
        </div>}
    <p className="document-render-review"><ReviewIcon size={13}/><span>{overview && images.length ? `${images.length} 张总览图 · ` : ''}{reviewText}</span></p>
    {selected && current && <ImagePreview cid={cid} files={images.map((image, index) => ({path: image.sha256 || image.path || String(index), name: fileName + ' · ' + label(image, index)}))}
      selected={selected} onClose={() => setSelected(null)} loadImage={loadImage}
      actions={<button type="button" className="chat-image-source" onClick={() => {setSelected(null); onFile(sourcePath);}}>打开原文档</button>}
      renderDetails={index => <>{rows(images[index]).map(row => <section className="document-render-conclusion" key={row.page}>
        <p>{overview ? `第 ${row.page} 页：` : '本页检查：'}{row.summary}</p>
        {row.issues.map((issue, i) => <p key={i}>意见：{issue.description}</p>)}
      </section>)}</>}/>}
  </div>;
}
