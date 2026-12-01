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
        return Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(file));
    }
    private static string Field(Dictionary<string, object> record, string name) {
        object result;
        return record.TryGetValue(name, out result) ? Convert.ToString(result) : "";
    }
    private static bool SamePath(string a, string b) {
        return !String.IsNullOrEmpty(a) && !String.IsNullOrEmpty(b)
            && String.Equals(Path.GetFullPath(a).TrimEnd('\\'), Path.GetFullPath(b).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
    }
    private static string Phase(string root) {
        var id = Path.GetFileName(root);
        if (!Regex.IsMatch(id, "^[0-9a-f]{32}$") || !String.Equals(Path.GetFileName(Path.GetDirectoryName(root)), "transactions", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("更新记录位置无效。");
        var config = Read(Path.Combine(root, "config.json"));
        if (!SamePath(Field(config,"install_dir"), Install)) return "";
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
    private static void StartApp(string[] args, string interruptedRoot = null) {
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
            if(interruptedRoot==null && e.NativeErrorCode!=2 && e.NativeErrorCode!=3) throw;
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
                if (Pending(Phase(dir))) return dir;
            }
        }
        return null;
    }
    private static void CheckLocal(string path) {
        for(string part=Path.GetFullPath(path); part!=null; part=Path.GetDirectoryName(part)) {
            if((File.Exists(part) || Directory.Exists(part)) && (File.GetAttributes(part)&FileAttributes.ReparsePoint)!=0)
                throw new InvalidDataException("更新路径包含链接，无法核验原安装。");
        }
    }
    private static void VerifyPlan(string root, Dictionary<string,object> active) {
        CheckLocal(root);
        string configPath=Path.Combine(root,"config.json");
        CheckLocal(configPath);
        var config=Read(configPath);
        if(!config.ContainsKey("same_volume") || !Object.Equals(config["same_volume"],true)) throw new InvalidDataException("需要同卷更新记录才能独立恢复。");
        string plan=Field(config,"plan_path");
        if(String.IsNullOrEmpty(plan)) throw new InvalidDataException("恢复计划缺失。");
        string stage=Path.GetFileName(Path.GetDirectoryName(plan));
        if(!Regex.IsMatch(stage,"^[0-9a-f]{32}$") || !SamePath(plan,Path.Combine(Install,".cowork-update",stage,"plan.json")))
            throw new InvalidDataException("恢复计划不属于当前安装目录。");
        CheckLocal(plan);
        using(var stream=File.OpenRead(plan))
        using(var hash=SHA256.Create()) {
            string digest=BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
            if(digest!=Field(config,"plan_digest") || (active!=null && (stage!=Field(active,"stage_id") || digest!=Field(active,"plan_sha256"))))
                throw new InvalidDataException("无法核对更新计划，请确认原数据目录并保留备份。");
        }
    }
    private static bool OtherSessionBusy() {
        string lease=Path.Combine(Path.GetDirectoryName(Index),"active.lock");
        if(!File.Exists(lease)) return false;
        try {using(File.Open(lease,FileMode.Open,FileAccess.Read,FileShare.ReadWrite)) return false;}
        catch(IOException e) {
            if((e.HResult&0xffff)==32 || (e.HResult&0xffff)==33) return true;
            throw;
        }
    }
    private static void Resume(string root) {
        // Execute only the recovery code embedded in this build, including for old journals.
        string helper=Path.Combine(Path.GetTempPath(),"cowork-recovery-"+Guid.NewGuid().ToString("N")+".ps1");
        using (Stream source=Assembly.GetExecutingAssembly().GetManifestResourceStream("installer.ps1"))
        using (Stream dest=new FileStream(helper,FileMode.CreateNew,FileAccess.Write,FileShare.None)) source.CopyTo(dest);
        string powershell=Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\powershell.exe");
        var info=new ProcessStartInfo(powershell,"-NoProfile -ExecutionPolicy Bypass -STA -File "+Quote(helper)
            +" -Resume -TransactionRoot "+Quote(root)+" -ExpectedInstall "+Quote(Install));
        info.WorkingDirectory=Path.GetDirectoryName(helper); info.UseShellExecute=false; info.CreateNoWindow=true;
        try { using(Process p=Process.Start(info)) { AllowSetForegroundWindow(p.Id); } }
        catch { File.Delete(helper); throw; }
    }
    private static bool InstallerLaunch(string root, string phase) {
        return (phase=="installed" || phase=="installed_not_opened" || phase=="rolled_back" || phase=="failed")
            && Environment.GetEnvironmentVariable("COWORK_UPDATE_ID")==Path.GetFileName(root)
            && SamePath(Environment.GetEnvironmentVariable("COWORK_UPDATE_RECEIPT"),Path.Combine(root,"opened.json"));
    }
    private static void Dispatch(string[] args) {
        string key;
        using (SHA256 hash=SHA256.Create()) key=BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(Install.ToLowerInvariant()))).Replace("-","");
        // Sharing the installer's mutex also serializes simultaneous user launches and recovery selection.
        using(var gate=new Mutex(false,@"Local\CoworkUpdate"+key)) {
            bool owned;
            try { owned=gate.WaitOne(150); } catch(AbandonedMutexException) { owned=true; }
            try {
                if(owned && OtherSessionBusy()) {
                    MessageBox.Show("当前安装目录正在另一个会话中更新，请稍候。","DeepSeek Cowork");
                    return;
                }
                CheckLocal(Index);
                var active=File.Exists(Index) ? Read(Index) : null;
                string root=active==null ? null : Field(active,"root");
                if(active!=null && Field(active,"id")!=Path.GetFileName(root)) throw new InvalidDataException("活动事务不匹配。");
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
                    string phase=Phase(root);
                    if(String.IsNullOrEmpty(phase)) throw new InvalidDataException("活动更新属于另一份安装。");
                    if(Pending(phase) && !InstallerLaunch(root,phase)) {
                        try { VerifyPlan(root,active); }
                        catch(Exception e) {
                            if(!(e is InvalidDataException || e is FileNotFoundException || e is DirectoryNotFoundException
                                || e is ArgumentException || e is InvalidOperationException)) throw;
                            StartApp(args,root);return;
                        }
                        Resume(root);return;
                    }
                    if(active!=null && !Pending(phase)) File.Delete(Index);
                }
                StartApp(args);
            } finally { if(owned) gate.ReleaseMutex(); }
        }
    }
    [STAThread] private static int Main(string[] args) {
        try {
            if(args.Length==2 && args[0]=="--recover-install") {
                Install=Path.GetFullPath(args[1]).TrimEnd('\\');
                if(!Directory.Exists(Path.Combine(Install,".cowork-update"))) throw new InvalidDataException("指定位置没有同卷更新暂存目录。"+Reinstall);
                if(!File.Exists(Index) && FindOlderTransaction()==null) throw new InvalidDataException("未找到中断事务，请确认原数据目录。");
                args=new string[0];
            }
            Dispatch(args);return 0;
        }
        catch(Exception error) { MessageBox.Show(error.Message,"DeepSeek Cowork · 启动",MessageBoxButtons.OK,MessageBoxIcon.Error);return 1; }
    }
}
