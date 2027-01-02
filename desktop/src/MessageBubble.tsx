import {AlertCircle, ArrowLeftRight, Share2} from 'lucide-react';
import { Component, createContext, createRef, useContext, memo, useMemo, useRef, useState, useEffect, useLayoutEffect, type ReactNode } from 'react';
import {WindowRow, LongText} from './HistoryWindow';
import {MarkdownBlocks,plainFence} from './markdownBlocks';
import ReactMarkdown, {type Components, type UrlTransform} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Blocks, Star, FileOutput, Presentation, FileSpreadsheet, BookOpen, Check, ChevronDown, ChevronUp, ChevronRight, CircleHelp, Copy, ExternalLink, FileText, GitBranch, PanelRightOpen, Image as ImageIcon, LoaderCircle, MessageSquare, MoreHorizontal, Pencil, RefreshCw, Sparkles, Trash2, Users, Wrench } from 'lucide-react';
import {agentRecords, agentTools} from './subagents';
import {browserGroups} from './browserActivity';
import {BrowserProcess} from './BrowserProcess';
import type { FileReference, Message, TurnFile } from './types';
import {FileSummary} from './WorkspaceChanges';
import {LinkedText,useMarkdownChats} from './ChatLinks';
import { messageText, toolErrorText, messageTime, replyParts, historySource, elapsedTime, thinkingTime, formatDuration, type TurnTiming, type QuestionRecord } from './runtime';
import {useDisclosure} from './host/context';
import {videoPathKey} from './host/videoTasks';
import InlineVisualization from './InlineVisualization';
import { markdownFilePath, markdownUrl, messageAttachments, remarkReferences } from './attachments';
import Interaction from './Interaction';
import MermaidDiagram from './MermaidDiagram';
import SnippetPreview from './SnippetPreview';
import ImageAttachments, {ImagePreviewLink, isImageAttachment} from './ImageAttachment';
import {reviewTitle, type ReviewSummary} from './reviews';
import {ParallelToolProcess,ToolProcess} from './ToolOutput';
import DocumentRenderPreview, {documentRenderScope, documentRenderTitle} from './DocumentRenderPreview';
import {historyTools,parallelProgressKey,toolRunId,type ParallelProgress} from './parallelTools';

export function MediaResult({file,cid,onFile,onPlayable,taskId,onMissing}: {
  file: FileReference; cid: string; onFile: (path: string) => void; onPlayable?: (playable: boolean) => void;
  taskId?: string; onMissing?: () => void;
}) {
  const [url, setUrl] = useState(''), [failure, setFailure] = useState('');
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let live = true, granted = '';
    setUrl(''); setFailure('');
    const release = () => {
      if (taskId && granted) void window.cowork.call('media.release_preview', {url: granted})
        .catch(error => console.warn('video_preview_release_failed', taskId, error.message));
    };
    void window.cowork.call(taskId ? 'media.preview' : 'file.open', {
      conversation_id: cid, path: file.path, ...(taskId ? {id: taskId} : {}),
    }).then(result => {
      if (result.missing) {
        if (live) onMissing?.();
        return;
      }
      granted = result.payload.url;
      if (live) setUrl(granted);
      else release();
    }).catch(error => { if (live) setFailure(error.message); });
    return () => { live = false; release(); };
  }, [cid, file.path, taskId, onMissing]);
  useLayoutEffect(() => {
    const player = video.current;
    if (!taskId || !url || !player) return;
    return () => { player.pause(); player.removeAttribute('src'); player.load(); };
  }, [taskId, url]);
  const playbackError = () => {setFailure('此格式无法在应用内播放，请打开文件查看。'); onPlayable?.(false);};
  return <figure>{url&&(file.kind==='video'?<video ref={video} src={url} controls preload={onPlayable ? 'auto' : 'metadata'} aria-label={file.name} onLoadedData={()=>onPlayable?.(true)} onError={playbackError}/>:<audio src={url} controls preload="metadata" aria-label={file.name} onError={playbackError}/>)}<figcaption><button className="text-link" onClick={()=>onFile(file.path)}>{file.name}</button></figcaption>{failure ? <p role="alert" className="error-text">{failure}</p> : taskId && !url && <p role="status">正在打开成片…</p>}</figure>;
}

function CodeBlock({ children, text }: { children?: React.ReactNode; text?:string }) {
  const source = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const [failure, setFailure] = useState('');
  return <div className="code-block"><button title="复制代码" onClick={async () => {
    try {await window.cowork.call('clipboard.write', {text: text ?? source.current?.textContent ?? ''}); setCopied(true); setFailure(''); setTimeout(() => setCopied(false), 1500);}
    catch (error) {setFailure('复制未完成：' + (error as Error).message);}
  }}>{copied ? <Check size={14}/> : <Copy size={14}/>}</button><pre ref={source}>{text!=null && (!children || text.length>=8192) ? <code><LongText text={text}/></code> : children}</pre>{failure && <p className="error-text" role="alert">{failure}</p>}</div>;
}

const MarkdownContext = createContext<{chats?:ReturnType<typeof useMarkdownChats>; previewScope: string; offset?:number; fenceSource?:string; cid?: string; files?: FileReference[]; onFile?: (path: string) => void}>({previewScope:''});
function remarkMarkdownLayout({streaming}: {streaming: boolean}) {
  return (tree: any, file: any) => {
    const visit = (node: any, topLevel=false) => {
      if (node.type === 'code') {
        const original = String(file.value).slice(node.position?.start.offset, node.position?.end.offset);
        const fence = original.match(/^\s*(`{3,}|~{3,})/);
        const closed = fence && new RegExp('\\n[ \\t]*' + fence[1][0] + '{' + fence[1].length + ',}[ \\t]*$').test(original);
        node.data = {...node.data, hProperties: {...node.data?.hProperties, 'data-diagram-pending': streaming && !closed, 'data-code-complete': Boolean(closed)}};
      } else if (topLevel && node.position) {
        // Rewrapping earlier paragraphs can move this one within the same block.
        node.data = {...node.data, hProperties: {...node.data?.hProperties, 'data-markdown-start':node.position.start.offset}};
      }
      node.children?.forEach((child:any)=>visit(child,node===tree));
    };
    visit(tree);
  };
}

// Keep the component identity stable when later tokens arrive in the same answer.
function MarkdownPre({children, node}: any) {
      const {previewScope: scope,offset=0,fenceSource} = useContext(MarkdownContext);
      const code = node?.children[0];
      if (code?.type === 'element' && code.tagName === 'code') {
        const source = fenceSource ?? code.children.map((child: any) => child.type === 'text' ? child.value : '').join('');
        const language = String(code.properties.className || '').toLowerCase();
        if (language === 'language-mermaid' || !language && /^\s*(?:flowchart|graph)\s+(?:TB|TD|BT|RL|LR)\b/.test(source)) {
          return <MermaidDiagram source={source} pending={Boolean(code.properties['data-diagram-pending'])}/>;
        }
        const snippetLanguage = language.replace(/^language-/, '');
        if (scope && ['html','js','javascript','jsx','tsx','node','nodejs'].includes(snippetLanguage)) {
          const identity = scope + ':' + (offset+(node.position?.start.offset ?? 0));
          return <SnippetPreview key={identity} source={source} language={snippetLanguage} complete={Boolean(code.properties['data-code-complete'])} scope={identity}/>;
        }
        return <CodeBlock text={source}>{children}</CodeBlock>;
      }
      return <CodeBlock>{children}</CodeBlock>;
}

const markdownComponents: Components = {
  pre: MarkdownPre,
  a: function MarkdownLink({href, children}) {
    const {cid, files, onFile, chats} = useContext(MarkdownContext);
    if (href && chats?.byUrl.has(href)) {
      const target = chats.byUrl.get(href);
      if (!target) return <span className="muted" title={chats.error}>{chats.loading ? '聊天' : '聊天不可用'}</span>;
      return <button className="text-link chat-inline-link" title={'打开'+target.title}
        onClick={()=>chats.open(target.id)}>{target.title}</button>;
    }
    const external = /^https?:/i.test(href || '');
    const image = cid && files?.find(file => file.kind === 'image' && file.url === href);
    if (image && cid) return <ImagePreviewLink cid={cid} file={image} onOpen={onFile}>{children}</ImagePreviewLink>;
    return <button className="text-link" onClick={() => {
      if (!href) return;
      if (external) void window.cowork.call('external.open', {url:href});
      else {
        const video = files?.find(file => file.kind === 'video' && (file.url === href || file.references.includes(href)));
        onFile?.(video?.path ?? markdownFilePath(href));
      }
    }}>{children}{external && <ExternalLink size={12}/>}</button>;
  },
  img: function MarkdownImage({src, alt}) {
    const {cid, onFile} = useContext(MarkdownContext);
    const path = typeof src === 'string' && !/^https?:/i.test(src) ? markdownFilePath(src) : '';
    if (cid && path) return <ImagePreviewLink cid={cid} file={{path,name:path.split(/[\\/]/).pop() || path}} onOpen={onFile}>{alt || '查看图片'}</ImagePreviewLink>;
    return <button className="inline-file" onClick={() => typeof src === 'string' && onFile?.(src)}><ImageIcon size={16}/>{alt || '查看图片'}</button>;
  }
};

type MarkdownProps={text:string;openChat?:(id:string)=>void;onFile?:(path:string)=>void;files?:FileReference[];streaming?:boolean;previewScope?:string;cid?:string};
const emptyFiles:FileReference[]=[];
const MarkdownPart=memo(function MarkdownPart({text,onFile,openChat,files=emptyFiles,streaming=false,previewScope='',cid,offset}:MarkdownProps & {offset:number}) {
  const fence=plainFence(text);
  const chats=useMarkdownChats(fence ? '' : text,cid,openChat,streaming);
  // A single ordinary paragraph has no Markdown constructs or cross-block references.
  if(text.length>=8192 && !files.length && /^[\p{L}\p{N} ，。！？、；：]+$/u.test(text))return <p>{text}</p>;

  const resolveUrl: UrlTransform = (url, key, node) => {
    if (key === 'href' && chats?.byUrl.has(url)) return url;
    if (key === 'href' && /^[a-z]:(?:%5c|%2f)/i.test(url)) {
      const path = videoPathKey(markdownFilePath(url));
      // Markdown escapes punctuation, including the backslash before a dotted Windows directory.
      const source = node.position && text.slice(node.position.start.offset, node.position.end.offset);
      const destination = source?.match(/\]\(\s*(?:<([^>]+)>|([^\s)]+))/);
      const reference = destination?.[1] || destination?.[2];
      const video = files.find(file => file.kind === 'video' &&
        (videoPathKey(file.path) === path || reference && file.references.includes(reference)));
      if (video) return video.url || video.path;
    }
    return markdownUrl(url);
  };
  return <MarkdownContext.Provider value={{previewScope, cid, files, onFile, chats, offset, fenceSource:fence?.source}}><ReactMarkdown urlTransform={resolveUrl}
    remarkPlugins={[remarkGfm, [remarkReferences, files, chats && [...chats.byUrl.keys()]], [remarkMarkdownLayout, {streaming}]]} components={markdownComponents}>{fence?.markdown ?? text}</ReactMarkdown></MarkdownContext.Provider>;
});

export function Markdown({part,...props}:MarkdownProps & {part?:number}) {
  const projection=useMemo(()=>new MarkdownBlocks(),[props.previewScope]);
  const blocks=useMemo(()=>projection.read(props.text,props.streaming),[projection,props.text,props.streaming]);
  return <>{blocks.map((block,index)=>
    <WindowRow key={block.offset} block={block.offset} part={part} virtual={blocks.length>1}
      eager={index===0} estimate={Math.max(50,block.text.length/50*22)}>
      <MarkdownPart {...props} text={block.text} offset={block.offset} streaming={props.streaming && index===blocks.length-1}/>
    </WindowRow>)}</>;
}

function Disclosure({ title, children, stateKey, kind = 'tool-entry' }: { title: React.ReactNode; children: React.ReactNode; stateKey: string; kind?: string }) {
  const [open, setOpen] = useDisclosure<boolean>('disclosure:' + stateKey, false);
  const Chevron = open ? ChevronDown : ChevronRight;
  return <details className={kind} open={open} onToggle={event => {if (open !== event.currentTarget.open) setOpen(event.currentTarget.open);}}><summary>{title}<Chevron size={13} aria-hidden="true"/></summary>{open && children}</details>;
}

function UserText({text, scope, links, open}: {text: string; scope: string; links?:Record<string,string>;open?:(id:string)=>void}) {
  const content = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [expanded, setExpanded] = useDisclosure<boolean>('user-text:' + scope, false);
  useLayoutEffect(() => {
    const node = content.current!;
    const measure = () => setLong(node.offsetHeight > parseFloat(getComputedStyle(node).lineHeight) * 11 + 0.5);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text]);
  function toggle() {
    const node = content.current!;
    const scroll = node.closest('.message-scroll, .snippet-source, .side-feed');
    const bubble = node.closest('article');
    if (expanded && scroll && bubble) {
      const offset = bubble.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
      if (offset < 0) scroll.scrollTop += offset;
    }
    setExpanded(!expanded);
  }
  return <><div className={'user-text' + (long && !expanded ? ' user-text-folded' : '')}>
    <div ref={content}>{links && open ? <LinkedText text={text} titles={links} open={open}/> : <LongText text={text} reading={!long || expanded}/>}</div>
  </div>{long && <button type="button" className="text-link user-text-toggle" aria-expanded={expanded} onClick={toggle}>
    {expanded ? '收起' : '展开全文'}{expanded ? <ChevronUp size={13}/> : <ChevronDown size={13}/>}
  </button>}</>;
}

function MessageTimestamp({createdAt}: {createdAt?: number}) {
  const time = messageTime(createdAt);
  return time ? <time className="message-time" dateTime={time.iso} title={time.full} aria-label={time.full}>{time.label}</time> : null;
}

function ViewedImages({cid, callId, images, onFile, onDetails}: {cid: string; callId: string; images: {path: string; name: string}[]; onFile: (path: string) => void; onDetails: () => void}) {
  const [open, setOpen] = useDisclosure<boolean>('viewed-images:' + cid + ':' + callId, false);
  return <div className="process-step tool-step viewed-images" data-reading-key={'tool:'+callId}><ImageIcon className="timeline-node" size={14}/>
    <div className="viewed-images-heading"><button className="process-tool" aria-expanded={open} onClick={() => setOpen(!open)}><span>已查看 {images.length} 张图片</span>{open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}</button><button className="text-link" onClick={onDetails}>详情</button></div>
    {open && <ImageAttachments cid={cid} files={images} onOpen={onFile}/>}
  </div>;
}

function PeerMessage({scope, title, verb, text, openPeer, details, time}: {
  scope:string; title:string; verb:string; text:string; openPeer:()=>void; details?:()=>void; time?:number;
}) {
  return <div className="peer-message">
    <div className="peer-heading">
      <ArrowLeftRight size={14} aria-hidden="true"/>
      <button className="text-link peer-title" onClick={openPeer} title={'打开'+title}>{title}</button>
      <span>{verb}</span>
      <MessageTimestamp createdAt={time}/>
      {details&&<button className="text-link" onClick={details}>详情</button>}
    </div>
    <div className="peer-text"><UserText text={text} scope={'peer:'+scope}/></div>
  </div>;
}

export const ShareAnswer = createContext<((text:string)=>void)|null>(null);
const MessageBubble = memo(function MessageBubble({ message, onAction, onFile, openChat, active, cid, answerOnly = false, changeSummary, readOnly = false, videoFiles }: {
  openChat?: (id:string)=>void;
  message: Message; active: boolean; cid: string; onAction: (action: string, message: Message) => void; onFile: (path: string) => void; answerOnly?: boolean; changeSummary?: ReactNode; readOnly?: boolean; videoFiles?: ReadonlyMap<string, unknown>;
}) {
  const share=useContext(ShareAnswer);
  const [copied, setCopied] = useState(false);
  const [more, setMore] = useState<'actions'|'formats'|null>(null), [failure, setFailure] = useState('');
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!more) return;
    const close = (event: PointerEvent) => {if (!menu.current?.contains(event.target as Node)) setMore(null);};
    const key = (event: KeyboardEvent) => {if (event.key === 'Escape') {
      setMore(more==='formats'?'actions':null);
      menu.current?.querySelector('button')?.focus({preventScroll:true});
    }};
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', key);
    return () => {document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', key);};
  }, [more]);
  const text = message.role === 'user' && typeof message.meta?.display_content === 'string' ? message.meta.display_content : messageText(message.content);
  const files = messageAttachments(message);
  const references = message.role === 'user' ? message.meta?.conversation_refs || [] : [];
  const context = message.role === 'user' ? message.meta?.ui_context || {} : {};
  const referencedFiles = useMemo(() => message.file_references?.filter(file => file.references.some(reference => text.includes(reference))) || emptyFiles,[message.file_references,text]);
  const documents = referencedFiles.filter(file => !['image','audio','video'].includes(file.kind));
  const media = referencedFiles.filter(file => file.kind === 'audio' || file.kind === 'video' && !videoFiles?.has(videoPathKey(file.path)));
  const imageFiles = message.role === 'user' ? files.filter(isImageAttachment) : referencedFiles.filter(file => file.kind === 'image');
  const otherFiles = files.filter((file: any) => !isImageAttachment(file));
  const peer=message.meta?.communication;
  if(peer && message.meta?.kind==='peer_message'){
    const verb = peer.type==='ask'?'发来提问':peer.type==='reply'?'发来回复':peer.type==='notify'?'发来提醒':peer.type==='summary'?'任务完成':'任务进展';
    return <article id={'message-'+message.id} data-reading-key={'message:'+message.id} className="message peer">
      <PeerMessage scope={cid+':'+message.id} title={peer.source_title} time={message.created_at}
        verb={message.meta?.passive?verb+' · 仅留言':verb} text={peer.text}
        openPeer={()=>onAction('peer',{...message,meta:{...message.meta,peer_id:peer.source_id}})}/>
    </article>;
  }
  if (message.role === 'tool') return <button className="message-tool-link" onClick={() => onAction('tool', message)}><Wrench size={14}/><span>{message.meta?.tool_name || '工具结果'}</span><ChevronDown size={13}/></button>;
  return <article id={'message-' + message.id} data-reading-key={'message:'+message.id} className={`message ${message.role}`}>
    {message.role !== 'user' && imageFiles.length > 0 && <ImageAttachments cid={cid} files={imageFiles} onOpen={onFile}/>}
    <div className="message-body" hidden={!text && !imageFiles.length && !otherFiles.length && !references.length && !context.skills?.length && !context.knowledge?.length && message.role === 'user'}>
    {media.length > 0 && <div className="message-media">{media.map(file => <MediaResult key={file.path} file={file} cid={cid} onFile={onFile}/>)}</div>}
    {(references.length > 0 || context.skills?.length > 0 || context.knowledge?.length > 0) && <div className="message-contexts" aria-label="发送时选中的上下文">
      {references.map((ref: any) => <span className="context-chip conversation-chip" key={ref.id || ref.session_id} title={'对话快照：' + ref.title}><MessageSquare size={13}/><span>对话 {ref.title}</span></span>)}
      {context.skills?.map((name: string) => <span className="context-chip skill-chip" key={name} title={name}><Wrench size={13}/><span>工具 {name}</span></span>)}
      {context.knowledge?.map((ref: any, index: number) => <span className="context-chip knowledge-chip" key={index} title={ref.title}><BookOpen size={13}/><span>资料 {ref.title}</span></span>)}
    </div>}
    {!answerOnly && !!message.reasoning_content && <Disclosure stateKey={cid + ':' + message.id} kind="thinking" title={<><Sparkles size={13}/>深度思考</>}><div className="markdown" data-reading-key={'thinking:'+message.id}><Markdown text={message.reasoning_content} streaming={message.live} onFile={onFile} cid={cid}/></div></Disclosure>}
    {!answerOnly && !!message.tool_calls?.length && <div className="message-tool-calls">{message.tool_calls.map((tool, index) => <button className="message-tool-link" key={tool.id || index} onClick={() => onAction('tool', {...message, tool_call_id: tool.id})}><Wrench size={14}/><span>{tool.function?.name || tool.name || '工具调用'}</span><ChevronDown size={13}/></button>)}</div>}
    {!!otherFiles.length && <div className="message-files">{otherFiles.map(file => <button key={file.path} title={file.path} onClick={() => onFile(file.path)}><FileText size={14}/>{file.pastedTextLabel || file.name}</button>)}</div>}
    {text && <div className="markdown">{message.role === 'user' ? <UserText text={text} scope={cid + ':' + message.id} links={message.meta?.chat_links} open={peer_id=>onAction('peer',{...message,meta:{peer_id}})}/> : text.split(/^::cowork-inline-vis\{file="([a-z0-9][a-z0-9.-]*\.html)"\}\s*$/m).map((part, index) => index % 2 ? <InlineVisualization key={part} cid={cid} file={part}/> : <Markdown key={index} part={index} text={part} openChat={openChat} streaming={message.live} onFile={onFile} files={referencedFiles} previewScope={cid+':'+message.id+':'+index} cid={cid}/>)}</div>}
    {message.meta?.late_replies?.map((reply:any)=><PeerMessage key={reply.reply_to}
      scope={cid+':late:'+reply.reply_to} title={reply.source_title} verb="稍后回复 · 未加入新任务" text={reply.text}
      openPeer={()=>onAction('peer',{...message,meta:{peer_id:reply.source_id}})}/>)}
    {message.role === 'user' && message.meta?.guidance_unconfirmed && <small className="error-text" role="status">
      <AlertCircle size={14} aria-hidden="true"/> 补充已保存，本轮未确认送达
    </small>}
    {message.role === 'user' && imageFiles.length > 0 && <ImageAttachments cid={cid} files={imageFiles} onOpen={onFile}/>}
    {message.role==='assistant'&&!!message.meta?.team_sources?.length&&<div className="message-files" aria-label="查阅的团队资料">
      {message.meta.team_sources.map((ref:any)=><button key={ref.revision_id+':'+(ref.page||0)}
        onClick={()=>onFile('team-file:'+JSON.stringify(ref))}><FileText size={14}/>{ref.name} · 第 {ref.version} 版{ref.page?' · 第 '+ref.page+' 页':''}</button>)}
    </div>}
    {changeSummary || <FileSummary references={documents} openFile={onFile}/>}
    </div>
    <div className="message-footer">{message.role !== 'assistant' && <MessageTimestamp createdAt={message.created_at}/>}
      <div className="message-actions">
      <button title="复制消息" aria-label="复制消息" onClick={async () => { try {await window.cowork.call('clipboard.write', {text}); setCopied(true); setFailure(''); setTimeout(() => setCopied(false), 1500);} catch (error) {setFailure('复制未完成：' + (error as Error).message);} }}>{copied ? <Check size={14}/> : <Copy size={14}/>}</button>
      {!readOnly && message.role === 'user' && !message.meta?.same_turn_guidance && <><button title="编辑消息" disabled={active} onClick={() => onAction('edit', message)}><Pencil size={14}/></button><button title="删除此处及后续对话" disabled={active} onClick={() => onAction('delete', message)}><Trash2 size={14}/></button></>}
      {!readOnly && message.role === 'assistant' && !message.live && <><button title="重新生成" disabled={active} onClick={() => onAction('retry', message)}><RefreshCw size={14}/></button><button title="从此轮开侧边聊天" onClick={() => onAction('side', message)}><PanelRightOpen size={14}/></button><button title="从这里创建分支" onClick={() => onAction('branch', message)}><GitBranch size={14}/></button></>}
      {!readOnly && message.role === 'assistant' && !message.live && <div className="message-more" ref={menu}>
        <button title="更多操作" aria-label="更多操作" aria-expanded={!!more} onClick={() => setMore(more?null:'actions')}><MoreHorizontal size={15}/></button>
        {more && <div className="message-more-menu" role="group" aria-label={more==='formats'?'选择文件格式':'回答操作'}>
          {more==='formats'?<>
            {([['docx','Word 文档',FileText],['xlsx','Excel 表格',FileSpreadsheet],['pptx','PPT 演示文稿',Presentation]] as const).map(([format,label,Icon])=>
              <button key={format} onClick={()=>{setMore(null);onAction('office:'+format,message);}}><Icon size={16}/>{label}</button>)}
          </>:<>
            {share&&!!text&&!message.tool_calls?.length&&<button onClick={()=>{setMore(null);share(text);}}><Share2 size={16}/>分享这一条</button>}
            <button onClick={()=>setMore('formats')}><FileOutput size={16}/>生成文件</button>
            <hr/>
            {!!text && !message.tool_calls?.length && <button onClick={()=>{setMore(null);onAction('task',message);}}><Star size={16}/>存为常用任务</button>}
            <button onClick={()=>{setMore(null);onAction('skill',message);}}><Blocks size={16}/>做成技能</button>
          </>}
        </div>}
      </div>}
      </div>
      {message.role === 'assistant' && <MessageTimestamp createdAt={message.created_at}/>}</div>
    {failure && <p className="error-text" role="alert">{failure}</p>}
  </article>;
});
export default MessageBubble;

const toolTitles = new Map([
  ['browser_tabs', '查看工作区标签页'],
  ['computer_windows', '查找桌面窗口'],
  ['computer_observe', '查看窗口内容'],
  ['computer_action', '操作桌面软件'],
  ['run_python_code', '运行 Python'],
  ['run_node_code', '运行 JavaScript'],
  ['bash', '运行命令'],
  ['install_package', '安装 Python 依赖'],
  ['run_skill_script', '运行技能脚本'],
  ['request_user_input', '向你提问'],
  ['request_user_approval', '请求确认'],
  ['read_file', '读取文件'],
  ['text_file_read', '读取文件'],
  ['write_file', '写入文件'],
]);

function processError(error: unknown) {
  const text = toolErrorText(error).trim();
  if (!text) return '工具执行失败';
  if (text.includes('Traceback (most recent call last):')) {
    const lines = text.split(/\r?\n/);
    return lines.findLast(line => /^[\w.]+(?:Error|Exception):\s/.test(line)) || lines[0];
  }
  return text;
}

export function RunStatus({label, duration}: {label: string; duration?: string}) {
  const Icon = label === '等待你的回答' ? CircleHelp : LoaderCircle;
  return <div className="run-state">
    {label !== '已停止' && <Icon className={Icon === LoaderCircle ? 'spin' : undefined} size={14} aria-hidden="true"/>}
    <span role="status">{label}</span>{duration && <small className="process-duration">{duration}</small>}
  </div>;
}

export function GenerationTaskStatus({task, statusLabel = '正在处理', duration, expanded, toggle, waiting = false}: {
  task: ReviewSummary; statusLabel?: string; duration?: number; expanded?: boolean; toggle?: () => void; waiting?: boolean;
}) {
  const office = task.kind === 'office';
  const target = office ? reviewTitle(task) : task.title;
  const format = office ? ({docx:'Word 文档',pptx:'PPT 演示文稿',xlsx:'Excel 工作簿'}[task.format] || task.format.toUpperCase()) : '可复用技能';
  const stage = statusLabel !== '正在处理' ? statusLabel : waiting ? '等待开始' : task.status !== 'generating' ? '草稿已提交，正在完成回复' : office ? '正在整理内容' : '正在提炼可复用方法';
  return <div className="generation-task">
    <div className="generation-task-heading"><span className="generation-task-icon" aria-hidden="true">{office ? <FileText size={22}/> : <Blocks size={22}/>}</span><div className="generation-task-identity"><strong role="status">{office ? '正在生成文件' : '正在整理技能'}</strong><div className="generation-task-target" title={target + ' · ' + format}>{target} · {format}</div></div></div>
    <div className="generation-task-footer"><span className="generation-task-stage" role="status"><LoaderCircle className="spin" size={14}/>{stage}</span><div className="generation-task-process">{toggle && <button className="process-summary" aria-expanded={expanded} onClick={toggle}>{expanded ? '收起执行过程' : '查看执行过程'}<ChevronRight size={13} className={expanded ? 'rotated' : ''}/></button>}{duration != null && <small className="process-duration">已用时 {formatDuration(duration)}</small>}</div></div>
  </div>;
}

type ProcessScrollSnapshot = {viewport: HTMLElement; anchor: Element; top: number} | null;
class ProcessScrollAnchor extends Component<{open: boolean; runId?:string; children: ReactNode}> {
  private section = createRef<HTMLElement>();
  getSnapshotBeforeUpdate(previous: Readonly<{open: boolean; children: ReactNode}>): ProcessScrollSnapshot {
    if (!previous.open || this.props.open) return null;
    const section = this.section.current, viewport = section?.closest<HTMLElement>('.message-scroll, .side-feed');
    if (!section || !viewport || !viewport.clientHeight) return null;
    const bounds = viewport.getBoundingClientRect(), top = section.getBoundingClientRect().top;
    if (top >= bounds.bottom) return null;
    const answer = section.querySelector(':scope > .message');
    // Measure before React removes the process; native anchoring may pick a disappearing step.
    return answer && answer.getBoundingClientRect().top < bounds.bottom
      ? {viewport, anchor: answer, top: answer.getBoundingClientRect().top}
      : {viewport, anchor: section, top: Math.max(bounds.top, top)};
  }
  componentDidUpdate(_previous: unknown, _state: unknown, snapshot: ProcessScrollSnapshot) {
    if (snapshot) snapshot.viewport.scrollTop += snapshot.anchor.getBoundingClientRect().top - snapshot.top;
  }
  render() {return <section className="assistant-turn" data-notice-run={this.props.runId} ref={this.section}>{this.props.children}</section>;}
}

export const AssistantTurn = memo(function AssistantTurn({messages, cid, active, onAction, onFile, openChat, timing, activeRun, interactionRun = activeRun, showDuration = true, showProcessingLabel = false, stopped = false, statusLabel = '正在处理', questions = [], onInteractionDone = () => {}, reviewTask, onHistory, onHistoryRetry, readOnly = false, allowAgents = !readOnly, browserTasks, videoFiles, videoTasks, parallelProgress}: {
  messages: Message[]; cid: string; active: boolean; onAction: (action: string, message: Message) => void; onFile: (path: string) => void; timing?: TurnTiming; activeRun?: string; interactionRun?: string; showDuration?: boolean; showProcessingLabel?: boolean; stopped?: boolean; statusLabel?: string; questions?: QuestionRecord[]; onInteractionDone?: (requestId: string) => void; reviewTask?: ReviewSummary; onHistory?: (files: TurnFile[], selected?: string) => void; onHistoryRetry?: () => void; readOnly?: boolean; allowAgents?:boolean; browserTasks?:ReadonlyMap<string,string>;
  openChat?: (id:string)=>void;
  videoFiles?: ReadonlyMap<string, unknown>; videoTasks?: ReactNode; parallelProgress?:ParallelProgress;
}) {
  const {answer, results, hasProcess: messageProcess} = useMemo(()=>replyParts(messages),[messages]);
  function sourceLink(name:string, result:any) {
    const source = historySource(name,result);
    if (!source || !openChat) return null;
    const origin = answer || messages[0];
    const time = messageTime(source.created_at);
    return <button className="text-link history-source" title={`查看原文 · ${source.title} ${time?.full || ''}`}
      onClick={()=>onAction('history-source',{...origin,meta:{...origin.meta,history_source:source,origin_chat:cid}})}>
      {source.title}
    </button>;
  }
  const summaryLinks = <FileSummary references={messages.flatMap(message => (message.file_references || []).filter(file => file.references.some(reference => messageText(message.content).includes(reference)))).filter(file => !['image','audio','video'].includes(file.kind))}
      records={onHistory ? messages.flatMap(message => message.turn_files || []) : []} openFile={onFile} openHistory={onHistory} failure={messages.find(message => message.file_history_error)?.file_history_error} retry={onHistoryRetry}/>;
  const hasProcess = messageProcess || questions.length > 0;
  const running = Boolean(activeRun && timing?.end == null);
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {if (!running) return; setNow(Date.now() / 1000); const timer = setInterval(() => setNow(Date.now() / 1000), 1000); return () => clearInterval(timer);}, [running]);
  const duration = showDuration ? elapsedTime(timing?.start, timing?.end ?? (running ? now : undefined)) : undefined;
  const durationLabel = duration == null ? undefined : (running ? '已用时 ' : '用时 ') + formatDuration(duration);
  function thoughtDuration(message: Message) {
    if (message.meta?.ui_split_reasoning) return null;
    const seconds = thinkingTime(timing, message.meta?.ui_source_message_id || message.id, running ? now : undefined);
    return seconds == null ? null : <small className="process-duration">{formatDuration(seconds)}</small>;
  }
  // A recorded run end starts a fresh disclosure choice, including after a background run.
  const [expanded, setExpanded] = useDisclosure<boolean | null>('reply:' + cid + ':' + messages[0].id + (timing?.end != null ? ':finished' : ''), null);
  const task = activeRun && reviewTask?.run_id === activeRun ? reviewTask : undefined;
  const sawRunning=useRef(false);
  useEffect(()=>{if(running && !task)sawRunning.current=true;},[running,task]);
  const currentTurn=messages[0].meta?.turn_id || messages[0].meta?.ui_turn_id;
  const autoOpen=timing?.end==null && !task && (running || sawRunning.current || Boolean(interactionRun && currentTurn===interactionRun));
  const previousTask = useRef(task);
  useEffect(() => {
    if (previousTask.current && !task) setExpanded(null);
    previousTask.current = task;
  }, [task, setExpanded]);
  const pending = Boolean(interactionRun) && questions.some(question => !question.outcome && question.runId === interactionRun);
  const open = pending || (expanded ?? autoOpen);
  const status = running ? statusLabel : stopped ? '已停止' : durationLabel ? '' : '执行过程';
  const summary = <>
    {running ? status === '等待你的回答' ? <CircleHelp size={14} aria-hidden="true"/>
      : <LoaderCircle className="spin" size={14} aria-hidden="true"/> : !stopped && <Sparkles size={14} aria-hidden="true"/>}
    {status && <span role={pending && running ? 'status' : undefined} className={running && !showProcessingLabel && status === '正在处理' ? 'sr-only' : undefined}>{status}</span>}
    {durationLabel && <small className="process-duration">{durationLabel}</small>}
  </>;
  const expert = messages.find(message => message.meta?.conversation_agent?.name || message.meta?.ui_conversation_agent?.name);
  const callIds = new Set(messages.flatMap(message => message.tool_calls || []).map(tool => tool.id));
  // Interactive calls keep their original row so an outstanding request is never folded away.
  const interactions=questions.length?questions:undefined;
  const browsers = useMemo(()=>browserGroups(messages,results,running,timing?.id||activeRun||'',
    interactions&&new Set(interactions.map(q=>q.callId))),[messages,results,running,timing?.id,activeRun,interactions]);
  const collaboration = allowAgents ? agentRecords(messages, results) : [];
  const liveBrowser=collaboration.find(item=>browserTasks?.has(item.target));
  const agentNames = [...new Set(collaboration.map(item=>item.name).filter(Boolean))];
  const agentTitle = agentNames.length ? agentNames.slice(0,3).join('、') + (agentNames.length > 3 ? ' 等子任务' : '') : '子任务协作';
  function questionRow(question: QuestionRecord) {
    return <Interaction key={cid + ':' + question.request.request_id} request={question.request} outcome={question.outcome}
      conversationId={cid} active={active && question.runId === interactionRun} done={onInteractionDone}/>;
  }
  function toolRow(message: Message, tool: any, result?: Message) {
    const resultObject = result?.result_obj;
    const toolName = tool.function?.name || tool.name || result?.meta?.tool_name;
    const desktop = ['computer_windows','computer_observe','computer_action'].includes(toolName);
    const interrupted = desktop && ['cancelled','unknown'].includes(resultObject?.status);
    const failed = !interrupted && Boolean(result?.meta?.failed || resultObject?.error || ['failed', 'error', 'partial_error', 'denied'].includes(resultObject?.status));
    // Waiting updates the original invocation; its protocol records remain in history/details.
    if (toolName === 'wait_tool') return null;
    if (browsers.has(tool.id)) {
      const group=browsers.get(tool.id);
      return group ? <BrowserProcess key={tool.id} cid={cid} group={group} running={running}
        details={step=>onAction('tool',{...step.message,tool_call_id:step.id})}/> : null;
    }
    if (allowAgents && agentTools.has(toolName)) {
      if (tool.id !== collaboration[0]?.callId) return null;
      return <div className="process-step agent-step" data-reading-key={'tool:'+tool.id} key={tool.id}><Users className="timeline-node" size={14} aria-hidden="true"/><Disclosure stateKey={cid+':agents:'+message.id+':'+tool.id} kind="thinking agent-process" title={<>{liveBrowser?<><LoaderCircle size={13} className="spin"/>{liveBrowser.name} · {browserTasks?.get(liveBrowser.target)}</>:agentTitle}{collaboration.some(item=>item.failed) && <small className="error-text">有调用失败</small>}</>}>
        <div className="agent-process-records">{collaboration.map(item=><div className="agent-process-record" key={item.key}>
          <button className="process-tool" onClick={()=>onAction(item.failed ? 'tool' : 'agent', {...item.message,tool_call_id:item.callId,meta:{...item.message.meta,ui_agent_target:item.target}})}>
            <span>{item.verb}{item.name ? ' '+item.name : '子任务'}</span>{item.failed && <small className="process-tool-state" data-failed>失败</small>}<ChevronRight size={13} aria-hidden="true"/>
          </button>{item.text && <p className="agent-process-text" title={item.text}>{item.verb==='启动'&&browserTasks?.get(item.target)||item.text}</p>}{item.failed && <p className="error-text">{processError(item.error)}</p>}
        </div>)}</div>
      </Disclosure></div>;
    }
    const historyTool = historyTools.get(toolName);
    const title = historyTool?.title || toolTitles.get(toolName) || toolName || '工具调用';
    const toolQuestions = questions.filter(question => question.callId === tool.id);
    const mediaSnapshot = (toolName === 'media_create' || toolName === 'media_task') && resultObject?.task_id;
    const state = result ? failed ? '失败' : resultObject?.cancel_requested ? '正在停止' : resultObject?.status === 'cancelled' ? '已停止' : resultObject?.status === 'unknown' ? '结果未确认' : mediaSnapshot ? '已返回' : ['running','queued'].includes(resultObject?.status) ? '运行中' : '已完成'
      : running ? toolQuestions.length ? '已发起' : '运行中' : '结果未确认';
    let args = tool.function?.arguments ?? tool.arguments ?? tool.args ?? {};
    if (typeof args === 'string') {try {args = JSON.parse(args);} catch {args = {};}}
    const runId=toolRunId(message,timing?.id,activeRun);
    if(toolName==='conversation_communicate' && resultObject?.peer && args.action==='send' && (!failed || resultObject.delivery==='stored')){
      const peer=resultObject.peer;
      const verb=args.type==='ask'?'提问已送达':args.type==='reply'?'已回复':'提醒已送达';
      return <div key={tool.id} data-reading-key={'tool:'+tool.id} className="process-step peer-step">
        <PeerMessage scope={cid+':'+runId+':'+tool.id} title={peer.main?'主聊天':peer.title}
          verb={resultObject.delivery==='delivered'?verb:resultObject.content} text={args.message} time={message.created_at}
          openPeer={()=>onAction('peer',{...message,meta:{...message.meta,peer_id:peer.id}})}
          details={()=>onAction('tool',{...message,tool_call_id:tool.id})}/>
      </div>;
    }
    const communicationTitle=toolName==='conversation_communicate'
      ? ({list:'查看可协作的聊天',inspect:'查看聊天进展',send:'发送协作消息',subscribe:'开始监督主聊天',unsubscribe:'结束监督'} as Record<string,string>)[args.action]
      : undefined;
    if(toolName==='parallel_tools')return <ParallelToolProcess sourceLink={sourceLink} key={cid+':'+runId+':'+tool.id} cid={cid} runId={runId} callId={tool.id}
      args={args} result={resultObject ?? result?.content} progress={parallelProgress?.get(parallelProgressKey(runId,tool.id))} running={running}
      details={()=>onAction('tool',{...message,tool_call_id:tool.id})} onFile={onFile}/>;
    const paths = ['path','file_path','filename','file'].flatMap(key => typeof args?.[key] === 'string' ? [args[key]] : []);
    const images = (toolName === 'view_image' || desktop) && result && !failed ? (resultObject?.content_parts || []).filter((part: any) => part.type === 'input_image' && typeof part.path === 'string') : [];
    if (images.length && !desktop) return <ViewedImages key={tool.id} cid={cid} callId={tool.id} images={images} onFile={onFile} onDetails={() => onAction('tool', {...message, tool_call_id: tool.id})}/>;
    const documentRender = toolName === 'document_render';
    const documentPath = String(args.path || resultObject?.path || '');
    return <ToolProcess key={cid+':'+(message.meta?.turn_id || message.meta?.ui_turn_id || timing?.id || activeRun || '')+':'+tool.id} cid={cid} runId={message.meta?.turn_id || message.meta?.ui_turn_id || timing?.id || activeRun} callId={tool.id}
      title={communicationTitle || (documentRender ? documentRenderTitle(resultObject, args) : title)} name={toolName || ''} state={state} running={running} failed={failed} readOnly={readOnly}
      showName={!documentRender && !desktop && !communicationTitle && !historyTool}
      source={!failed && sourceLink(toolName,resultObject)}
      result={result ? messageText(resultObject?.output_preview || resultObject?.content || resultObject?.stdout || result.content).slice(-8192) : ''}
      expandedContent={desktop && images.length ? <ImageAttachments cid={cid} files={images} onOpen={onFile}/> : documentRender && resultObject && !failed && resultObject.ok !== false
        ? <DocumentRenderPreview cid={cid} callId={tool.id} sourcePath={documentPath} result={resultObject} onFile={onFile}/> : undefined}
      details={() => onAction('tool', {...message, tool_call_id: tool.id})}>
      {documentRender && documentPath ? <div className="document-render-source"><button className="text-link process-path" title={documentPath} onClick={() => onFile(documentPath)}>{documentPath.split(/[\\/]/).pop() || documentPath}</button>
        {documentRenderScope(args) && <span>{documentRenderScope(args)}</span>}</div> : [...new Set(paths)].map(path => isImageAttachment({path})
        ? <ImagePreviewLink key={path} cid={cid} file={{path, name:path.split(/[\\/]/).pop() || path}} onOpen={onFile}>{path}</ImagePreviewLink>
        : <button className="text-link process-path" key={path} onClick={() => onFile(path)}>{path}</button>)}
      {failed && <p className="process-tool-error error-text">{processError(resultObject?.error)}</p>}
      {interrupted && resultObject?.content && <p className="muted">{resultObject.content}</p>}
      {toolQuestions.map(questionRow)}
    </ToolProcess>;
  }
  return <ProcessScrollAnchor open={hasProcess && open} runId={toolRunId(messages[0],timing?.id,activeRun) || questions[0]?.runId}>
    {expert && !readOnly && <div className="assistant-name">{expert.meta?.conversation_agent?.name || expert.meta?.ui_conversation_agent?.name}</div>}
    {(hasProcess || task) && <div className="reply-process">
      {task ? <GenerationTaskStatus task={task} statusLabel={statusLabel} duration={duration} expanded={open} toggle={hasProcess && !pending ? () => setExpanded(!open) : undefined}/>
        : pending ? <div className="process-summary">{summary}</div>
        : <button className="process-summary" aria-expanded={open} onClick={() => setExpanded(!open)}>
          {summary}<ChevronRight size={13} className={open ? 'rotated' : ''} aria-hidden="true"/>
        </button>}
      {!open && Array.from(browsers.values()).map(group=>group?.latest && group.steps.at(-1)?.issue ?
        <BrowserProcess key={group.steps[0].id} cid={cid} group={group} running={running} summaryOnly
          details={step=>onAction('tool',{...step.message,tool_call_id:step.id})}/> : null)}
      {hasProcess && open && <div className={'process-timeline'+(browsers.size?' with-browser':'')}>{messages.map(message => <div key={message.id} id={message !== answer ? 'message-' + message.id : undefined}>
      {!!message.reasoning_content && <div className="process-step" data-reading-key={'thinking:'+message.id}><Sparkles className="timeline-node" size={14}/><Disclosure stateKey={cid + ':' + message.id} kind="thinking" title={<>深度思考{thoughtDuration(message)}</>}><div className="markdown"><Markdown text={message.reasoning_content} streaming={message.live} onFile={onFile} cid={cid}/><button className="text-link" onClick={() => void window.cowork.call('clipboard.write', {text: message.reasoning_content})}>复制思考原文</button></div></Disclosure></div>}
      {message !== answer && message.role === 'assistant' && messageText(message.content) && <div className="process-step stage-text" data-reading-key={'stage:'+message.id}><FileText className="timeline-node" size={14}/><Markdown text={messageText(message.content)} openChat={openChat} streaming={message.live} onFile={onFile} files={message.file_references} previewScope={cid+':'+message.id} cid={cid}/></div>}
      {message.tool_calls?.map(tool => toolRow(message, tool, results.get(tool.id)))}
      {message.role === 'tool' && !callIds.has(message.tool_call_id) && toolRow(message, {id: message.tool_call_id}, message)}
      {questions.filter(question => !question.callId && question.sourceId === (message.meta?.ui_source_message_id || message.id)).map(questionRow)}
    </div>)}{questions.filter(question => question.callId ? !callIds.has(question.callId) && !messages.some(message => message.tool_call_id === question.callId) : !messages.some(message => (message.meta?.ui_source_message_id || message.id) === question.sourceId)).map(questionRow)}</div>}</div>}
    {!hasProcess && !task && (running || stopped
      ? <RunStatus label={running ? statusLabel : '已停止'} duration={durationLabel}/>
      : durationLabel && <div className="process-duration">{durationLabel}</div>)}
    {answer ? <MessageBubble message={answer} cid={cid} openChat={openChat} active={active} onAction={onAction} onFile={onFile} answerOnly readOnly={readOnly} changeSummary={summaryLinks} videoFiles={videoFiles}/> : summaryLinks}
    {videoTasks}
  </ProcessScrollAnchor>;
}, (prior, next) => {
  if (prior.messages.length !== next.messages.length || !prior.messages.every((m,i) => m === next.messages[i])) return false;
  if(prior.questions!==next.questions && (prior.questions?.length!==next.questions?.length ||
      prior.questions?.some((question,i)=>question!==next.questions?.[i])))return false;
  return (Object.keys({...prior,...next}) as (keyof typeof prior)[]).every(key =>
    key === 'messages' || key === 'questions' || prior[key] === next[key]);
});
