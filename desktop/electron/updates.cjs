const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function prepareInstall(backend, hostPid, {sleep=delay, id=randomUUID().replaceAll('-','')}={}) {
  const transaction = {id};
  try {
    let status = await backend.call('updates.prepare_install', {...transaction, host_pid:hostPid});
    while (['preparing','cancelling'].includes(status.phase)) {
      await sleep(250);
      status = await backend.call('updates.install_status', transaction);
    }
    if (status.phase === 'cancelled') return {cancelled:true};
    if (status.phase !== 'ready') throw new Error(status.error || '安装准备已取消，当前版本继续可用。');
    return transaction;
  } catch (error) {
    try { await backend.call('updates.abort_install', transaction); }
    catch (abortError) { throw new Error(`${error.message}；暂时无法确认取消，后台会在连接等待超时后撤销准备。${abortError.message}`); }
    throw error;
  }
}

async function commitInstall(backend, transaction, dataDir, quit, {sleep=delay}={}) {
  if (!/^[0-9a-f]{32}$/.test(transaction?.id)) throw new Error('更新事务编号无效。');
  const directory = path.join(dataDir,'updates/desktop/transactions',transaction.id);
  async function readRecord(name) {
    try { return JSON.parse((await fs.readFile(path.join(directory,name),'utf8')).replace(/^\uFEFF/,'')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  async function committed() { return (await readRecord('commit.json'))?.id === transaction.id; }
  backend.upgrading = true;
  try {
    let status = await backend.call('updates.commit_install', transaction);
    while (status.phase === 'committing') {
      await sleep(250);
      status = await backend.call('updates.install_status', transaction);
    }
    if (status.phase !== 'committed') throw new Error(status.error || '安装未提交。');
  } catch (error) {
    if (!await committed()) {
      let status;
      if (error.code !== 'UpdateServiceStopped') {
        try { status = await backend.call('updates.install_status', transaction); }
        catch { /* A stopped writer can no longer publish a late commit. */ }
      }
      const deadline = Date.now()+90000;
      while (status?.phase === 'committing' && Date.now() < deadline) {
        await sleep(250);
        try { status = await backend.call('updates.install_status', transaction); }
        catch { status = null; }
      }
      if (status) {
        if (status.phase === 'committed' && await committed()) return quit({serviceStopped:true});
        if (['committing','committed'].includes(status.phase)) throw new Error('安装已进入提交阶段，请等待更新窗口处理。');
        await backend.call('updates.abort_install', transaction);
        throw error;
      }
      await backend.waitStopped();
      if (!await committed()) {
        // The service monitor normally closes its helper before returning the error.
        // A lost connection or process exit can leave it waiting for its timeout.
        const ready = await readRecord('ready.json');
        if (ready?.id === transaction.id && Number.isSafeInteger(ready.pid) && ready.pid > 0) {
          try { await fs.writeFile(path.join(directory,'abort.json'),JSON.stringify(transaction),{flag:'wx'}); }
          catch (writeError) { if (writeError.code !== 'EEXIST') console.error('install_abort_write_failed',writeError.message); }
          const deadline = Date.now()+65000;
          while (true) {
            try { process.kill(ready.pid,0); } catch (probe) { if (probe.code === 'ESRCH') break; throw probe; }
            if (Date.now() >= deadline) throw new Error('更新窗口尚未退出，请查看更新详情。');
            await sleep(150);
          }
        }
        backend.ready = backend.start();
        await backend.ready;
        backend.publish({event:'service_reconnected'});
        throw new Error('安装未提交，当前版本已重新连接。请重试更新。'+error.message);
      }
    }
  } finally { backend.upgrading = false; }
  await quit({serviceStopped:true});
  return {accepted:true};
}

function startupRequest(env, installDir) {
  if (!env.COWORK_UPDATE_ID && !env.COWORK_UPDATE_RECEIPT) return null;
  return {id:env.COWORK_UPDATE_ID, receipt:env.COWORK_UPDATE_RECEIPT, install_dir:installDir};
}

function sameDirectory(left, right) {
  if (path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()) return true;
  const realpath = require('node:fs').realpathSync.native;
  try { return realpath(left).toLowerCase() === realpath(right).toLowerCase(); }
  catch { return false; }
}

class UpdateStartup {
  constructor({installDir, version, call, diagnostic=()=>{}}) {
    this.installDir=path.resolve(installDir);this.version=version;this.call=call;this.diagnostic=diagnostic;
    this.pending=new Map();this.ready=false;this.flushing=null;
  }
  accept(request) {
    if (!request) return;
    if (!/^[0-9a-f]{32}$/.test(request.id) || typeof request.receipt !== 'string' ||
        typeof request.install_dir !== 'string' || !sameDirectory(request.install_dir,this.installDir)) {
      this.diagnostic('update_startup_rejected',{reason:'installation_or_transaction_mismatch'});return;
    }
    this.pending.set(request.id, request);
  }
  async flush() {
    if (!this.ready) return {acknowledged:false};
    if (this.flushing) return this.flushing;
    this.flushing=(async()=>{
      let acknowledged=false;
      while (this.ready && this.pending.size) {
        const [id,request]=this.pending.entries().next().value;
        const result=await this.call('updates.acknowledge',{request,host_version:this.version});
        if (!result.acknowledged) throw new Error('更新启动确认未通过，请查看更新窗口或诊断日志。');
        this.pending.delete(id);acknowledged=true;
        this.diagnostic('update_startup_forwarded',{transaction:id});
      }
      return {acknowledged};
    })();
    try {return await this.flushing;}
    catch(error) {this.diagnostic('update_startup_forward_failed',{error:error.message});throw error;}
    finally {this.flushing=null;}
  }
}
module.exports={prepareInstall,commitInstall,startupRequest,UpdateStartup,sameDirectory};
