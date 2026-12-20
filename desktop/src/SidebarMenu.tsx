import {useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode} from 'react';
import {Check, ChevronRight, FolderPlus, List} from 'lucide-react';
import type {SidebarGroup} from './types';

export type MenuAnchor = {x: number; below: number; above: number; trigger: HTMLButtonElement | null; width?:number; triggerGroup?:HTMLElement};

type Branch = {label:string; trigger:ReactNode; content:ReactNode; className:string; width:number; minWidth:number};

export default function SidebarMenu({anchor, first, last, branch, groups, currentGroup, onMove, onNew, onClose, label = '条目操作', className = '', matchTriggerWidth = false, preferAbove = false}: {
  anchor: MenuAnchor;
  first: ReactNode;
  last?: ReactNode;
  branch?: Branch;
  groups?: SidebarGroup[];
  currentGroup?: string;
  onMove?: (id: string | null) => void;
  onNew?: () => void;
  onClose: () => void;
  label?: string;
  className?: string;
  matchTriggerWidth?: boolean;
  preferAbove?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const submenu = useRef<HTMLDivElement>(null);
  const branchButton = useRef<HTMLButtonElement>(null);
  const submenuId = useId();
  const openByKeyboard = useRef(false);
  const [open, setOpen] = useState(false);
  const space = innerWidth - anchor.x - (anchor.width ?? 0) - 12;
  const inline = !!branch && space < branch.minWidth;
  const maxHeight = preferAbove && branch ? Math.max(100, anchor.above - 46) : undefined;

  useLayoutEffect(() => {
    const primary = main.current;
    if (!primary) return;
    if (matchTriggerWidth && anchor.trigger) primary.style.width = (anchor.width ?? anchor.trigger.getBoundingClientRect().width) + 'px';
    if (inline && branch) primary.style.minWidth = Math.min(branch.width, innerWidth - anchor.x - 6) + 'px';
    const position=() => {
      const left = Math.max(6, Math.min(anchor.x, innerWidth - primary.offsetWidth - 6));
      const belowFits = anchor.below + primary.offsetHeight < innerHeight - 8;
      const above = anchor.above - primary.offsetHeight;
      primary.style.left = left + 'px';
      const placeAbove = above >= 6 && (preferAbove || !belowFits);
      const top = placeAbove ? above : belowFits ? anchor.below : innerHeight - primary.offsetHeight - 6;
      primary.style.top = Math.max(6, top) + 'px';
    };
    position();
    const observer=new ResizeObserver(position);
    observer.observe(primary);
    (primary.querySelector<HTMLButtonElement>('[aria-checked="true"]') || primary.querySelector<HTMLButtonElement>('button'))?.focus({preventScroll: true});
    return ()=>observer.disconnect();
  }, [anchor, matchTriggerWidth, preferAbove, inline, branch?.width]);

  useLayoutEffect(() => {
    const nested = submenu.current, trigger = branchButton.current, primary = main.current;
    if (!open || !nested || !trigger || !primary) return;
    const position = () => {
      if (inline) return;
      const rect = primary.getBoundingClientRect();
      const left = rect.right + nested.offsetWidth + 10 <= innerWidth
        ? rect.right + 4 : Math.max(6, rect.left - nested.offsetWidth - 4);
      const top = preferAbove ? rect.bottom - nested.offsetHeight : trigger.getBoundingClientRect().top - 4;
      nested.style.left = left + 'px';
      nested.style.top = Math.max(6, Math.min(top, innerHeight - nested.offsetHeight - 6)) + 'px';
    };
    if (inline) nested.scrollIntoView({block:'nearest'});
    position();
    const observer = new ResizeObserver(position);
    observer.observe(nested);
    observer.observe(primary);
    if (openByKeyboard.current) focusSubmenu(nested);
    openByKeyboard.current = false;
    return () => observer.disconnect();
  }, [open, inline, preferAbove]);

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!root.current?.contains(target) && !(anchor.triggerGroup ?? anchor.trigger)?.contains(target)) onClose();
    };
    document.addEventListener('pointerdown', dismiss);
    window.addEventListener('blur', onClose);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
    };
  }, [anchor, onClose]);

  function focusSubmenu(nested: HTMLElement) {
    const selected = branch && nested.querySelector<HTMLButtonElement>('button[aria-checked="true"]');
    (selected || nested.querySelector<HTMLButtonElement>('button:not(:disabled)'))?.focus();
  }

  function enterSubmenu() {
    if (open && inline) setOpen(false);
    else if (open && submenu.current) focusSubmenu(submenu.current);
    else {
      openByKeyboard.current = true;
      setOpen(true);
    }
  }

  function key(event: KeyboardEvent) {
    const inSubmenu = submenu.current?.contains(event.target as Node);
    if (event.key === 'Escape' || event.key === 'ArrowLeft' && inSubmenu) {
      event.preventDefault();
      event.stopPropagation();
      if (open) {
        setOpen(false);
        branchButton.current?.focus();
      } else {
        onClose();
        anchor.trigger?.focus({preventScroll: true});
      }
    } else if (event.key === 'ArrowRight' && event.target === branchButton.current) {
      event.preventDefault();
      if (submenu.current) focusSubmenu(submenu.current);
      else enterSubmenu();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const buttons = [...(inSubmenu ? submenu.current : main.current)?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []]
        .filter(button => inSubmenu || !submenu.current?.contains(button));
      if (!buttons.length) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = buttons[(index + step + buttons.length) % buttons.length];
      if (branch && !inSubmenu && next !== branchButton.current) setOpen(false);
      next?.focus();
    } else if (event.key === 'Tab') {
      onClose();
      anchor.trigger?.focus({preventScroll: true});
    }
  }

  const panel = open && <div ref={submenu} id={submenuId} role="menu" aria-label={branch?.label ?? '移到分组'}
    className={'context-menu sidebar-context-menu ' + (branch?.className ?? 'sidebar-group-menu') + (inline ? ' inline' : '')}
    style={branch && !inline ? {width:Math.min(space, branch.width), maxHeight} : undefined}>
    {branch ? branch.content : groups && <>
      {groups.map(group => <button key={group.id} role="menuitemradio" aria-checked={currentGroup === group.id} title={group.name} onClick={() => onMove?.(group.id)}>
        <span>{group.name}</span>{currentGroup === group.id && <Check size={14}/>}
      </button>)}
      {currentGroup && <button role="menuitem" onClick={() => onMove?.(null)}>移出分组</button>}
      <button role="menuitem" className={groups.length ? 'sidebar-new-group-option' : undefined} onClick={onNew}><FolderPlus size={15}/>新建分组…</button>
    </>}
  </div>;
  return <div ref={root} onKeyDown={key}>
    <div ref={main} className={'context-menu sidebar-context-menu ' + className} role="menu" aria-label={label} style={{maxHeight}}>
      {first}
      {(branch || groups) && <button ref={branchButton} role="menuitem" aria-haspopup="menu" aria-expanded={open} className={inline ? 'inline-trigger' : undefined}
        aria-controls={open ? submenuId : undefined}
        onPointerEnter={event => {if (!inline && event.pointerType === 'mouse') setOpen(true);}} onClick={enterSubmenu}>
        {branch?.trigger ?? <><List size={15}/><span>移到分组</span></>}<ChevronRight size={14}/>
      </button>}
      {inline && panel}
      {last}
    </div>
    {!inline && panel}
  </div>;
}
