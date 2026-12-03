import {Building2, Check, ChevronsUpDown, LogOut, Settings, UserRound} from 'lucide-react';
import SidebarMenu, {type MenuAnchor} from './SidebarMenu';
import type {useEnterpriseAccount} from './host/EnterpriseAccount';

export type SidebarIdentity = Pick<ReturnType<typeof useEnterpriseAccount>, 'state'|'statusFailure'|'signedIn'|'busy'|'logout'>;
type Props = {account:SidebarIdentity; route:string; onRoute:(route:string)=>void; anchor:MenuAnchor|null; setAnchor:(anchor:MenuAnchor|null)=>void};

export default function SidebarAccount({account,route,onRoute,anchor,setAnchor}:Props) {
  const {state,statusFailure,signedIn,busy,logout}=account;
  const company=state?.connection?.platform_name || '';
  const member=state?.member;
  const name=member?.name?.trim() || member?.display_name?.trim() || member?.username?.trim() || '企业成员';
  const switching=Boolean(state?.previous_connection);
  let title='账号与设置', detail='', heading='本地使用', subtitle='个人数据保存在本机', action='企业账号';
  if(!state || state.connection_error){
    heading=statusFailure || state?.connection_error ? '账号状态暂不可用' : '正在读取企业账号';
    subtitle='';
  } else if(switching){
    heading=detail='企业连接待切换'; subtitle='安装包企业与本机记录不同'; action='处理企业连接';
  } else if(member){
    heading=title=name; detail=signedIn?company:'登录已过期';
    subtitle=company+' · '+(signedIn?'已登录':'授权已过期'); action=signedIn?'企业账号':'重新登录企业账号';
  } else if(state.connection){
    heading=company; subtitle='尚未登录企业账号'; detail='未登录 · '+company; action='登录企业账号';
  }
  const warning=switching || Boolean(member && !signedIn);
  const avatar=<span aria-hidden="true" className={'account-avatar'+(warning?' warning':signedIn?' authorized':'')}>
    {switching?<Building2 size={15}/>:member?Array.from(name)[0].toLocaleUpperCase():<UserRound size={15}/>}
  </span>;
  const open=(next:string)=>{setAnchor(null);onRoute(next);};
  return <div className="sidebar-utilities">
    <button aria-label={['账号与设置',member?name:'',detail].filter(Boolean).join('，')} title={[title,detail].filter(Boolean).join(' · ')}
      aria-haspopup="menu" aria-expanded={Boolean(anchor)} className={anchor || route==='enterprise' || route==='settings'?'selected':''}
      onClick={event=>{
        const trigger=event.currentTarget, rect=trigger.getBoundingClientRect();
        setAnchor(anchor?null:{x:rect.left,above:rect.top-6,below:rect.bottom+6,trigger});
      }}>{avatar}<span className="account-label"><span>{title}</span>{detail&&<small className={warning?'account-warning':''}>{detail}</small>}</span><ChevronsUpDown size={14}/></button>
    {anchor && <SidebarMenu anchor={anchor} preferAbove matchTriggerWidth label="账号与设置" className="account-menu" onClose={()=>setAnchor(null)}
      first={<>
        <div className="account-summary">{avatar}<div className="account-label"><strong>{heading}</strong>{subtitle&&<small>{subtitle}</small>}</div></div>
        <button role="menuitem" data-route="enterprise" aria-current={route==='enterprise'?'page':undefined} onClick={()=>open('enterprise')}><Building2 size={15}/><span>{action}</span>{route==='enterprise'?<Check size={14}/>:state&&!state.connection&&!state.connection_error&&<small>未连接</small>}</button>
        <button role="menuitem" data-route="settings" aria-current={route==='settings'?'page':undefined} onClick={()=>open('settings')}><Settings size={15}/><span>设置</span>{route==='settings'?<Check size={14}/>:<small>Ctrl+,</small>}</button>
        {member && !switching && <><div className="sidebar-menu-separator" role="separator"/><button className="account-logout" role="menuitem" disabled={busy} onClick={()=>{setAnchor(null);void logout(anchor.trigger);}}><LogOut size={15}/><span>退出登录</span></button></>}
      </>}/>}
  </div>;
}
