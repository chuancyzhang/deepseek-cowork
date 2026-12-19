import {useRef, useState, type RefObject} from 'react';
import {flushSync} from 'react-dom';
import {Paperclip, X} from 'lucide-react';
import type {Attachment} from './types';
import type {Draft} from './drafts';

type Props = {
  file: Attachment; cid: string; draft: Draft; disabled?: boolean;
  input: RefObject<HTMLTextAreaElement | null>; change: (value: Draft) => void;
  open: (path: string) => void; remove: () => void; error: (message: string) => void;
};

export default function DraftAttachmentChip(props: Props) {
  const {file, cid, input, open, remove, disabled} = props;
  const latest = useRef(props);
  latest.current = props;
  const trigger = useRef<HTMLButtonElement>(null);
  const [reading, setReading] = useState(false);
  async function insertText() {
    setReading(true);
    let text: string;
    try {
      text = await window.cowork.call<string>('workspace.read_pasted_text', {conversation_id: cid, path: file.path});
    } catch (failure) {
      if (trigger.current) latest.current.error('无法转为正文，附件已保留。' + (failure as Error).message);
      return;
    } finally {
      if (trigger.current) setReading(false);
    }
    const editor = input.current, current = latest.current;
    if (!trigger.current || !editor || current.cid !== cid || current.disabled) return;
    const value = editor.value;
    const pos = editor.dataset.cursorOwner === cid ? editor.selectionEnd : value.length;
    try {
      flushSync(() => current.change({
        text: value.slice(0, pos) + text + value.slice(pos),
        attachments: current.draft.attachments.filter(item => item.path !== file.path),
      }));
    } catch {
      current.error('本机草稿缓存无法写入，请保存或复制当前内容。');
    }
    editor.focus();
    const caret = pos + text.replace(/\r\n?/g, '\n').length;
    editor.setSelectionRange(caret, caret);
  }
  return <div className="context-chip"><Paperclip size={13}/>
    {file.team ? <button type="button" title={file.name+' · 第 '+file.team.version+' 版'} onClick={()=>open(file.path)}>
      <span>{file.name} · 第 {file.team.version} 版</span></button> : file.pastedTextLabel ? <>
      <button type="button" onClick={() => open(file.path)} title={'查看全文 · ' + file.pastedTextLabel}><span>{file.pastedTextLabel}</span></button>
      <button type="button" className="convert-pasted-text" ref={trigger} onClick={() => void insertText()} disabled={disabled || reading}>{reading ? '读取中…' : '转为正文'}</button>
    </> : <span title={file.path}>{file.name}</span>}
    <button type="button" aria-label={'移除附件 ' + file.name} disabled={disabled} onClick={remove}><X size={12}/></button>
  </div>;
}
