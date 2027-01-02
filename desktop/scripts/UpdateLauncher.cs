using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32.SafeHandles;

// This executable stays short-lived. The installer retains the real app handle.
internal static class UpdateLauncher {
    private static string Install = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd('\\');
    private static string Index { get { return Path.Combine(Install, ".cowork-update", "active.json"); } }
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

    [DllImport("user32.dll")] private static extern bool AllowSetForegroundWindow(int pid);

    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr window,int command);
    private static void FocusPreparingApp() {
        foreach(var p in Process.GetProcessesByName("cowork-app")) {
            using(p) {
                try {
                    var window=p.MainWindowHandle;
                    if(window!=IntPtr.Zero && SamePath(p.MainModule.FileName,Path.Combine(Install,"cowork-app.exe"))) {
                        ShowWindowAsync(window,9);SetForegroundWindow(window);return;
                    }
                } catch(System.ComponentModel.Win32Exception) { /* Another user's process is unrelated. */ }
                catch(InvalidOperationException) { /* The old window has just exited. */ }
            }
        }
    }
    private static Dictionary<string, object> Read(string file) {
        var record=Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(file));
        if(record==null) throw new InvalidDataException("更新记录为空。");
        return record;
    }
    private static string Field(Dictionary<string, object> record, string name) {
        object result;
        return record.TryGetValue(name, out result) ? Convert.ToString(result) : "";
    }
    private static bool SamePath(string a, string b) {
        return !String.IsNullOrEmpty(a) && !String.IsNullOrEmpty(b)
            && String.Equals(Path.GetFullPath(a).TrimEnd('\\'), Path.GetFullPath(b).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint mode,uint flags,IntPtr template);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern uint GetFinalPathNameByHandle(SafeFileHandle handle,StringBuilder path,uint size,uint flags);
    private static string DirectoryIdentity(string path) {
        using(var handle=CreateFile(path,0,7,IntPtr.Zero,3,0x02000000,IntPtr.Zero)) {
            if(handle.IsInvalid) {
                int error=Marshal.GetLastWin32Error();
                if(error==2 || error==3) return null;
                throw new System.ComponentModel.Win32Exception(error);
            }
            var result=new StringBuilder(32768);
            uint length=GetFinalPathNameByHandle(handle,result,(uint)result.Capacity,0);
            if(length==0 || length>=result.Capacity) throw new IOException("暂时无法核对安装路径，请检查权限后重试。");
            return result.ToString();
        }
    }
    private static bool SameDirectory(string a,string b) {
        if(SamePath(a,b)) return true;
        if(String.IsNullOrEmpty(a) || String.IsNullOrEmpty(b) || !Path.IsPathRooted(a) || !Path.IsPathRooted(b)) return false;
        string identity=DirectoryIdentity(a);
        return identity!=null && String.Equals(identity,DirectoryIdentity(b),StringComparison.OrdinalIgnoreCase);
    }
    private static string Phase(string root) {
        var id = Path.GetFileName(root);
        if (!Regex.IsMatch(id, "^[0-9a-f]{32}$") || !String.Equals(Path.GetFileName(Path.GetDirectoryName(root)), "transactions", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("更新记录位置无效。");
        string boundary=Directory.GetParent(root).Parent.FullName;
        CheckLocal(Path.Combine(root,"config.json"),boundary);
        CheckLocal(Path.Combine(root,"transaction.json"),boundary);
        var config = Read(Path.Combine(root, "config.json"));
        if (!SameDirectory(Field(config,"install_dir"),Install)) return "";
        if (Field(config,"id") != id) throw new InvalidDataException("安装配置的事务编号不匹配。");
        var journal = Read(Path.Combine(root,"transaction.json"));
        if (Field(journal,"id") != id) throw new InvalidDataException("安装记录的事务编号不匹配。");
        return Field(journal,"phase");
    }
    private static bool Pending(string phase) {
        return phase == "writing" || phase == "rollback_failed" || phase == "installed" || phase == "installed_not_opened";
    }
    // Keep empty arguments, embedded quotes and trailing separators intact.
    private static string Quote(string value) {
        return "\"" + Regex.Replace(Regex.Replace(value, "(\\\\*)\"", "$1$1\\\""), "(\\\\+)$", "$1$1") + "\"";
    }
    private const string Reinstall = "请将完整安装包解压到空目录后使用；便携版请保留原 user_data。";
    private static void StartApp(string[] args, string interruptedRoot = null, bool staleIndex = false) {
        var info = new ProcessStartInfo(Path.Combine(Install,"cowork-app.exe"), String.Join(" ",Array.ConvertAll(args,Quote)));
        info.UseShellExecute=false; info.WorkingDirectory=Install;
        if(interruptedRoot!=null) {
            info.EnvironmentVariables["COWORK_INTERRUPTED_UPDATE"]=Path.GetFileName(interruptedRoot);
            var desktop=Directory.GetParent(interruptedRoot).Parent;
            if(desktop!=null && desktop.Name=="desktop" && desktop.Parent!=null && desktop.Parent.Name=="updates")
                info.EnvironmentVariables["COWORK_APP_DATA_DIR"]=desktop.Parent.Parent.FullName;
        }
        try { using (Process p=Process.Start(info)) {} }
        catch(System.ComponentModel.Win32Exception e) {
            if(!staleIndex && interruptedRoot==null && e.NativeErrorCode!=2 && e.NativeErrorCode!=3) throw;
            throw new IOException("无法启动 Cowork。"+Reinstall,e);
        }
    }
    private static string DataDir() {
        string explicitDir=Environment.GetEnvironmentVariable("COWORK_APP_DATA_DIR");
        if (!String.IsNullOrEmpty(explicitDir)) return Path.GetFullPath(explicitDir);
        string portable=Path.Combine(Install,"user_data");
        return Directory.Exists(portable) ? portable : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),"DeepSeekCowork");
    }
    private static string FindOlderTransaction() {
        string staging=Path.GetDirectoryName(Index);
        if(!Directory.Exists(staging) || !Array.Exists(Directory.GetDirectories(staging),
                dir=>File.Exists(Path.Combine(dir,"plan.json")))) return null;
        string transactions=Path.Combine(DataDir(),"updates","desktop","transactions");
        if (Directory.Exists(transactions)) {
            foreach (string dir in Directory.GetDirectories(transactions)) {
                if (!Regex.IsMatch(Path.GetFileName(dir),"^[0-9a-f]{32}$") || !File.Exists(Path.Combine(dir,"config.json")) || !File.Exists(Path.Combine(dir,"transaction.json"))) continue;
                try {
                    if(Pending(Phase(dir))) { VerifyPlan(dir,null); return dir; }
                }
                catch(Exception error) { if(!InvalidRecord(error)) throw; }
            }
        }
        return null;
    }
    private static bool InvalidRecord(Exception error) {
        return error is InvalidDataException || error is ArgumentException || error is InvalidOperationException
            || error is FileNotFoundException || error is DirectoryNotFoundException;
    }
    private static void CheckLocal(string path,string boundary) {
        for(string part=Path.GetFullPath(path); part!=null && !SamePath(part,boundary); part=Path.GetDirectoryName(part)) {
            if((File.Exists(part) || Directory.Exists(part)) && (File.GetAttributes(part)&FileAttributes.ReparsePoint)!=0)
                throw new InvalidDataException("更新路径包含链接，无法核验原安装。");
        }
    }
    private static string VerifyPlan(string root, Dictionary<string,object> active) {
        string configPath=Path.Combine(root,"config.json");
        var config=Read(configPath);
        if(!config.ContainsKey("same_volume") || !Object.Equals(config["same_volume"],true)) throw new InvalidDataException("需要同卷更新记录才能独立恢复。");
        string plan=Field(config,"plan_path");
        if(String.IsNullOrEmpty(plan)) throw new InvalidDataException("恢复计划缺失。");
        string stage=Path.GetFileName(Path.GetDirectoryName(plan));
        string recordedInstall=Field(config,"install_dir");
        if(!SameDirectory(recordedInstall,Install) || !Regex.IsMatch(stage,"^[0-9a-f]{32}$") || !SamePath(plan,Path.Combine(recordedInstall,".cowork-update",stage,"plan.json")))
            throw new InvalidDataException("恢复计划不属于当前安装目录。");
        CheckLocal(plan,recordedInstall);
        using(var stream=File.OpenRead(plan))
        using(var hash=SHA256.Create()) {
            string digest=BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
            if(digest!=Field(config,"plan_digest") || (active!=null && (stage!=Field(active,"stage_id") || digest!=Field(active,"plan_sha256"))))
                throw new InvalidDataException("无法核对更新计划，请确认原数据目录并保留备份。");
        }
        return recordedInstall;
    }
    private static FileStream OpenLease() {
        string lease=Path.Combine(Path.GetDirectoryName(Index),"active.lock");
        try {return File.Open(lease,FileMode.Open,FileAccess.Read,FileShare.ReadWrite);}
        catch(FileNotFoundException) {return null;}
        catch(DirectoryNotFoundException) {return null;}
    }
    private static void Resume(string root,string recordedInstall) {
        // Execute only the recovery code embedded in this build, including for old journals.
        string helper=Path.Combine(Path.GetTempPath(),"cowork-recovery-"+Guid.NewGuid().ToString("N")+".ps1");
        using (Stream source=Assembly.GetExecutingAssembly().GetManifestResourceStream("installer.ps1"))
        using (Stream dest=new FileStream(helper,FileMode.CreateNew,FileAccess.Write,FileShare.None)) source.CopyTo(dest);
        string powershell=Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\powershell.exe");
        var info=new ProcessStartInfo(powershell,"-NoProfile -ExecutionPolicy Bypass -STA -File "+Quote(helper)
            +" -Resume -TransactionRoot "+Quote(root)+" -ExpectedInstall "+Quote(recordedInstall));
        info.WorkingDirectory=Path.GetDirectoryName(helper); info.UseShellExecute=false; info.CreateNoWindow=true;
        try { using(Process p=Process.Start(info)) { AllowSetForegroundWindow(p.Id); } }
        catch { File.Delete(helper); throw; }
    }
    private static bool InstallerLaunch(string root, string phase) {
        string receipt=Environment.GetEnvironmentVariable("COWORK_UPDATE_RECEIPT");
        return (phase=="installed" || phase=="installed_not_opened" || phase=="rolled_back" || phase=="failed")
            && Environment.GetEnvironmentVariable("COWORK_UPDATE_ID")==Path.GetFileName(root)
            && String.Equals(Path.GetFileName(receipt),"opened.json",StringComparison.OrdinalIgnoreCase)
            && SameDirectory(Path.GetDirectoryName(receipt),root);
    }
    private static void FirstRun() {
        string folder=Path.Combine(Install,".cowork-setup");
        if(!Directory.Exists(folder)) return;
        string helper=Path.Combine(folder,"prepare.exe");
        CheckLocal(helper,Install);
        CheckLocal(Path.Combine(folder,"index.xz"),Install);
        if(!File.Exists(helper) || !File.Exists(Path.Combine(folder,"index.xz")))
            throw new InvalidDataException("首次安装文件不完整。"+Reinstall);
        var start=new ProcessStartInfo(helper);
        start.WorkingDirectory=folder; start.CreateNoWindow=true; start.UseShellExecute=false;
        start.RedirectStandardOutput=true; start.StandardOutputEncoding=Encoding.UTF8;
        using(var window=new Form {Text="正在准备 Cowork",Width=420,Height=132,ControlBox=false,
                FormBorderStyle=FormBorderStyle.FixedDialog,StartPosition=FormStartPosition.CenterScreen})
        using(var label=new Label {Text="正在校验本地安装包…",Left=20,Top=16,Width=360,Height=30})
        using(var bar=new ProgressBar {Left=20,Top=50,Width=360,Height=15,Style=ProgressBarStyle.Marquee})
        using(var process=new Process {StartInfo=start}) {
            window.Controls.Add(label);window.Controls.Add(bar);
            string status="", failure="";
            int percent=0;
            process.OutputDataReceived+=(sender,e)=>{
                if(String.IsNullOrEmpty(e.Data)) return;
                var fields=e.Data.Split(new char[]{'|'},2);
                int value;
                if(fields.Length!=2 || !Int32.TryParse(fields[0],out value)) return;
                lock(process.StartInfo) {
                    if(value<0) failure=fields[1];
                    else { status=fields[1];percent=Math.Min(100,value); }
                }
            };
            window.Show();
            process.Start();process.BeginOutputReadLine();
            while(!process.WaitForExit(100)) {
                lock(start) {
                    if(status!="") { label.Text=status;bar.Style=ProgressBarStyle.Continuous;bar.Value=percent; }
                }
                Application.DoEvents();
            }
            process.WaitForExit();
            window.Close();
            if(process.ExitCode!=0 || !File.Exists(Path.Combine(Install,"desktop-files.json")))
                throw new IOException(failure!=""?failure:"首次准备未完成，请重新打开应用。"+Reinstall);
        }
        // Only consume this package's files. A partial cleanup must not run an old
        // bootstrap over a subsequently upgraded application.
        string done=Path.Combine(Install,".cowork-setup-done-"+Guid.NewGuid().ToString("N"));
        Directory.Move(folder,done);
        try {
            foreach(var path in Directory.GetFiles(done)) {
                if(Regex.IsMatch(Path.GetFileName(path),@"^(prepare\.exe|index\.xz|(base|new|dsh)-\d{4}\.xz)$"))
                    File.Delete(path);
            }
            Directory.Delete(done);
        } catch(IOException e) { Trace.TraceWarning("清理安装文件失败："+e.Message); }
          catch(UnauthorizedAccessException e) { Trace.TraceWarning("清理安装文件失败："+e.Message); }
    }
    private static void Dispatch(string[] args) {
        string key;
        using (SHA256 hash=SHA256.Create()) key=BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(Install.ToLowerInvariant()))).Replace("-","");
        // Sharing the installer's mutex also serializes simultaneous user launches and recovery selection.
        using(var gate=new Mutex(false,@"Local\CoworkUpdate"+key)) {
            bool owned;
            FileStream lease=null;
            try { owned=gate.WaitOne(150); } catch(AbandonedMutexException) { owned=true; }
            try {
                if(owned) {
                    try { lease=OpenLease(); }
                    catch(IOException e) {
                        if((e.HResult&0xffff)!=32 && (e.HResult&0xffff)!=33) throw;
                        MessageBox.Show("当前安装目录正在另一个会话中更新，请稍候。","DeepSeek Cowork");return;
                    }
                }
                CheckLocal(Index,Install);
                Dictionary<string,object> active=null;
                string root=null,phase=null;
                bool staleIndex=false;
                try {
                    try { active=Read(Index); }
                    catch(FileNotFoundException) {} catch(DirectoryNotFoundException) {}
                    if(active!=null) {
                        root=Field(active,"root");
                        if(String.IsNullOrEmpty(root) || !Path.IsPathRooted(root) || Field(active,"id")!=Path.GetFileName(root))
                            throw new InvalidDataException("活动事务不匹配。");
                        if(owned) {
                            phase=Phase(root);
                            if(String.IsNullOrEmpty(phase)) throw new InvalidDataException("活动事务不属于当前安装。");
                        }
                    }
                } catch(Exception error) {
                    if(!owned || !InvalidRecord(error)) throw;
                    File.Move(Index,Path.Combine(Path.GetDirectoryName(Index),"active.invalid-"+Guid.NewGuid().ToString("N")+".json"));
                    staleIndex=true;
                    root=null;active=null;phase=null;
                }
                if(!owned) {
                    if(active!=null) {
                        int pid=Convert.ToInt32(active["pid"]);
                        using(var process=Process.GetProcessById(pid)) {
                            if (process.StartTime.ToUniversalTime().Ticks.ToString()!=Field(active,"started")) throw new InvalidDataException("更新进程身份已变化，请重新打开。");
                            AllowSetForegroundWindow(pid);
                            using(var wake=EventWaitHandle.OpenExisting(@"Local\CoworkUpdateWake"+key)) wake.Set();
                        }
                        return;
                    }
                    // The pre-launcher installer opens the public exe and supplies the verified receipt location.
                    string receipt=Environment.GetEnvironmentVariable("COWORK_UPDATE_RECEIPT");
                    if(!String.IsNullOrEmpty(receipt)) {
                        root=Path.GetDirectoryName(receipt);
                        if(InstallerLaunch(root,Phase(root))){StartApp(args);return;}
                    }
                    FocusPreparingApp();
                    return;
                }
                if(root==null) root=FindOlderTransaction();
                if(root!=null) {
                    if(phase==null) phase=Phase(root);
                    if(Pending(phase) && !InstallerLaunch(root,phase)) {
                        string recordedInstall;
                        try { recordedInstall=VerifyPlan(root,active); }
                        catch(Exception e) {
                            if(!(e is InvalidDataException || e is FileNotFoundException || e is DirectoryNotFoundException
                                || e is ArgumentException || e is InvalidOperationException)) throw;
                            StartApp(args,root);return;
                        }
                        Resume(root,recordedInstall);return;
                    }
                    if(active!=null && !Pending(phase)) File.Delete(Index);
                }
                if(root==null) FirstRun();
                StartApp(args,null,staleIndex);
            } finally { if(lease!=null) lease.Dispose(); if(owned) gate.ReleaseMutex(); }
        }
    }
    [STAThread] private static int Main(string[] args) {
        try {
            AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling",false);
            AppContext.SetSwitch("Switch.System.IO.BlockLongPaths",false);
            if(args.Length==2 && args[0]=="--recover-install") {
                Install=Path.GetFullPath(args[1]).TrimEnd('\\');
                if(!Directory.Exists(Path.Combine(Install,".cowork-update"))) throw new InvalidDataException("指定位置没有同卷更新暂存目录。"+Reinstall);
                if(!File.Exists(Index) && FindOlderTransaction()==null) throw new InvalidDataException("未找到中断事务，请确认原数据目录。");
                args=new string[0];
            }
            Dispatch(args);return 0;
        }
        catch(Exception error) {
            string message=error.Message;
            int code=error.HResult & 0xffff;
            if(code==5 || code==32 || code==33) message+=" 请关闭占用程序或检查读取权限后重试。";
            MessageBox.Show(message,"DeepSeek Cowork · 启动",MessageBoxButtons.OK,MessageBoxIcon.Error);return 1;
        }
    }
}
