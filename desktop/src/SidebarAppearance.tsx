import {useRef, useState} from 'react';
import {Check, ChevronRight, Minus, Monitor, Moon, Plus, SlidersHorizontal, Sun} from 'lucide-react';
import {readingScales, type AppearanceTheme, type useAppearanceInventory} from './management/appearance';
import {ThemeSwatch} from './ThemePreview';

const modes = [['light','浅色',Sun], ['dark','深色',Moon], ['system','跟随系统',Monitor]] as const;
type Action = {label:string; save:()=>Promise<void>};

export default function SidebarAppearance({inventory, onMore, onError}: {
  inventory: ReturnType<typeof useAppearanceInventory>;
  onMore: () => void;
  onError: (message:string) => void;
}) {
  const {value, failure, load, activate, write} = inventory;
  const panel = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{message:string; action:Action} | null>(null);
  async function change(action: Action) {
    if (pending) return;
    setPending(true);
    setError(null);
    try { await action.save(); }
    catch (reason) {
      const message = action.label + '失败：' + (reason as Error).message;
      if (panel.current) setError({message, action});
      else onError(message);
    } finally { setPending(false); }
  }
  function controls() {
    if (!value) return failure ? null : <p role="status">正在读取外观设置…</p>;
    const {scale, scales} = readingScales(value);
    const index = scales.indexOf(scale);
    const custom = value.themes.filter(theme => !theme.builtin);
    function step(offset: number) {
      const next = scales[index + offset];
      const Icon = offset > 0 ? Plus : Minus;
      return <button role="menuitem" aria-label={offset > 0 ? '增大字号' : '减小字号'} aria-disabled={pending || next === undefined}
        onClick={() => next !== undefined && void change({label:'调整字号',save:()=>write({reading:{font_scale:next}})})}>
        <Icon size={15}/>
      </button>;
    }
    const themeButton = (theme: AppearanceTheme) => {
      const checked = value.active === theme.id;
      return <button key={theme.id} role="menuitemradio" aria-checked={checked} aria-disabled={pending} title={theme.name}
        onClick={() => !checked && void change({label:'切换主题',save:()=>activate(theme.id)})}>
        <ThemeSwatch theme={theme}/>
        <span>{theme.name}</span>
        {checked && <Check size={14}/>}
      </button>;
    };
    return <>
      <div role="group" aria-label="主题">
        <strong>主题</strong>{pending && <small role="status">正在保存…</small>}
        <div className="quick-themes">{value.themes.filter(theme => theme.builtin).map(themeButton)}</div>
        {!!custom.length && <div className="quick-custom-themes">{custom.map(themeButton)}</div>}
      </div>
      <div className="quick-modes" role="group" aria-label="明暗模式">
        {modes.map(([id, name, Icon]) => <button key={id} role="menuitemradio" aria-checked={value.appearance.mode === id} aria-disabled={pending}
          onClick={() => id !== value.appearance.mode && void change({label:'切换明暗模式',save:()=>write({mode:id})})}>
          <Icon size={15}/>{name}
        </button>)}
      </div>
      <div className="quick-scale" role="group" aria-label="字号缩放">
        字号缩放<div>{step(-1)}<output>{Math.round(scale * 100)}%</output>{step(1)}</div>
      </div>
    </>;
  }
  return <>
    <div ref={panel} className="quick-appearance" aria-busy={pending}>
      {controls()}
      {(failure || error) && <div role="alert">{failure || error?.message}
        <button role="menuitem" onClick={() => failure ? void load() : error && void change(error.action)}>重试</button>
      </div>}
    </div>
    <button role="menuitem" className="quick-appearance-more" onClick={onMore}>
      <SlidersHorizontal size={15}/><span>更多外观与阅读设置</span><ChevronRight size={14}/>
    </button>
  </>;
}
