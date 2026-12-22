"""Opt-in Windows end-to-end smoke test. --live uses the configured DeepSeek API.

Only the generated WinForms process is a valid target. Test inputs, screenshots,
logs, and settings are isolated from the user's workspace and conversations.
"""
from qa_support import prepare_qa_directory

import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import threading
import time
from urllib.parse import urlsplit

ROOT = prepare_qa_directory(__file__)
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

FORM = r"""
using System;
using System.Windows.Forms;
using System.Drawing;
using System.IO;
class Fixture {
    [STAThread] public static void Main(string[] args) {
        Application.EnableVisualStyles();
        Form f=new Form { Text="CoworkUIA Demo "+args[0], Width=420,Height=280,StartPosition=FormStartPosition.CenterScreen,TopMost=true };
        Label label=new Label {Text="部门名称", Left=15,Top=24};
        TextBox editor=new TextBox {Name="Department",AccessibleName="部门名称",Left=125,Top=22,Width=240};
        bool batch=args.Length>3;
        TextBox area=new TextBox {Name="Region",AccessibleName="所属区域",Left=125,Top=232,Width=240};
        if(batch){
            f.Height=330;
            f.Controls.Add(new Label {Text="所属区域", Left=15,Top=234});
            f.Controls.Add(area);
        }
        Button query=new Button {Name="RunQuery",Text="查询",Left=125,Top=60,Width=110,Height=40};
        Label answer=new Label {Name="Result",Text="尚未查询",Left=35,Top=116,Width=335,Height=32};
        Panel chart=new Panel {Name="Chart",Left=45,Top=152,Width=310,Height=64,BackColor=Color.White};
        chart.Paint+=(s,e)=>{e.Graphics.FillRectangle(Brushes.DarkGreen,15,8,80,48);e.Graphics.FillRectangle(Brushes.Crimson,180,8,80,48);};
        chart.MouseClick+=(s,e)=>{string code=e.X>=180&&e.X<260&&e.Y>=8&&e.Y<56?"red":"miss";answer.Text=code;File.AppendAllText(args[1],code+"\n");};
        query.Click+=async(s,e)=>{
            File.AppendAllText(args[1],editor.Text+(batch?"|"+area.Text:"")+"\n");
            if(batch){answer.Text="正在查询";await System.Threading.Tasks.Task.Delay(1700);}
            answer.Text="查询结果 "+editor.Text+" 记录号 "+args[2];
        };
        f.Controls.AddRange(new Control[]{label,editor,query,answer,chart});
        f.Shown+=(s,e)=>{File.WriteAllText(args[1]+".hwnd",f.Handle.ToInt64().ToString());};
        Application.Run(f);
    }
}
"""


def run(live, visual, batch=False):
    from core.env_utils import get_app_data_dir
    config_path = Path(get_app_data_dir()) / "config.json"
    data = ROOT / "data"
    data.mkdir(exist_ok=True)
    os.environ.update(COWORK_APP_DATA_DIR=str(data), COWORK_EXTERNAL_BACKGROUND_SERVICES="0",
                      APPDATA=str(data), LOCALAPPDATA=str(data), USERPROFILE=str(data))
    from core.agent import LLMWorker
    from core.computer_use_backend import finish_run, get_session
    from core.computer_use_component import prepare
    from core.config_manager import ConfigManager
    from core.skill_catalog import SkillCatalogService

    config = ConfigManager(migrate_legacy=False)
    assert not config.is_skill_enabled("computer-use")
    profile = None
    if live:
        channels = json.loads(config_path.read_text(encoding="utf-8")).get("model_channels", [])
        channel = next((c for c in channels if urlsplit(c.get("base_url", "")).hostname == "api.deepseek.com"
                        and c.get("api_key") and any(m["model_name"] == "deepseek-flash" for m in c.get("models", []))), None)
        if channel is None:
            raise RuntimeError("没有可用的官方 deepseek-flash 配置，未发送模型请求。")
        profile = next(m.copy() for m in channel["models"] if m["model_name"] == "deepseek-flash")
        profile.update(api_key=channel["api_key"], base_url=channel["base_url"], provider_type="openai",
                       supports_vision=visual)
    prepare(threading.Event(), lambda text, **kw: print(text, flush=True) if not kw.get("progress") else None)
    config.config.update(enabled_skills=["computer-use"], god_mode=True)
    catalog = SkillCatalogService(config, deferred=True)
    nonce = secrets.token_hex(5)
    receipt = ROOT / (nonce + ".txt")
    code = str(secrets.randbelow(900000) + 100000)
    source = ROOT / "Form.cs"
    source.write_text(FORM, encoding="utf-8-sig")
    client = ROOT / "CoworkTestForm.exe"
    compiler = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    subprocess.run([compiler, "/nologo", "/target:winexe", "/out:" + str(client), source], cwd=ROOT, check=True)
    with subprocess.Popen([client, nonce, receipt, code, *(["batch"] if batch else [])]) as app:
        try:
            for _ in range(100):
                if Path(str(receipt)+".hwnd").is_file():
                    break
                time.sleep(.05)
            else:
                raise RuntimeError("测试客户端启动超时。")
            prompt = (f"只操作标题含 {nonce} 的 Windows 测试窗口，先用 computer_windows 的 query 精确传入 {nonce}。"
                      "只用电脑操作技能，不调用其他工具。")
            if batch:
                prompt += ("将部门名称填成“技术支持一组”，所属区域填成“华北”，用一次 fill 完成。"
                           "用 invoke 点击一次查询，并附带 wait_for 等待“查询结果”出现。返回你实际读到的六位记录号。")
            elif visual:
                prompt += "请用窗口截图找到红色矩形，在矩形内部用 click_at 点击一次，原样返回界面上变化后的英文文字。"
            else:
                prompt += "把部门名称填写为“技术支持一组”，点击一次查询按钮，返回你实际读到的六位记录号。"
            worker = LLMWorker([{"id":nonce,"role":"user","content":prompt}], config, workspace_dir=str(data),
                               session_id=nonce, request_id=nonce, turn_id=nonce, skill_catalog_service=catalog,
                               run_context={"allowed_skill_names":["computer-use"], "selected_skill_names":["computer-use"],
                                            "selected_model_profile":profile or {}})
            results, calls = [], []
            if live:
                worker.api_key = profile["api_key"]
            worker.finished_signal.subscribe(results.append)
            usage = []
            worker.observability_signal.subscribe(lambda e: usage.append(e["usage"]) if e.get("type") == "llm_usage" else None)
            # A QA boundary, never substitute data or return simulated tool results.
            dispatch = worker.skill_manager.call_tool
            hwnd = int(Path(str(receipt)+".hwnd").read_text())

            def isolated(name, args, context):
                if (name not in {"computer_windows","computer_observe","computer_action"}
                        or (name == "computer_windows" and args.get("query") != nonce)
                        or len(calls) >= 12 or app.poll() is not None):
                    raise RuntimeError("测试调用超出窗口或步数范围。")
                if name != "computer_windows":
                    current = get_session(worker.execution_authorization).windows.get(args.get("window_id"), {})
                    if current.get("hwnd") != hwnd or current.get("processId") != app.pid:
                        raise RuntimeError("拒绝操作测试客户端以外的窗口。")
                calls.append((name, args.get("action")))
                result = dispatch(name, args, context=context)
                print(name, args.get("action", ""), result.get("status"), (result.get("error") or ""), flush=True)
                return result
            worker.skill_manager.call_tool = isolated
            if live:
                print("DeepSeek", profile["model_name"], profile.get("api_protocol"), "vision", visual, flush=True)
                start = time.monotonic()
                worker.run()
                print("seconds",round(time.monotonic()-start,1),"usage",len(usage),
                      {key:sum(u.get(key) or 0 for u in usage) for key in ("input_tokens","output_tokens","total_tokens")})
                final = results[-1]
                if final.get("error"):
                    raise RuntimeError(str(final["error"]).replace(profile["api_key"], "[redacted]")[:420])
                print("Model output:",final["content"][:250])
                assert (("red" if visual else code) in final["content"]), "未能回读实际窗口结果"
                if batch:
                    assert sum(a == "fill" for _, a in calls) == 1
                    assert sum(a == "invoke" for _, a in calls) == 1
            else:
                context = {"config_manager":config, "session_id":nonce, "run_id":nonce,
                           "execution_authorization":worker.execution_authorization, "model_supports_vision":True,
                           "model_api_protocol":"responses"}
                try:
                    window = isolated("computer_windows", {"query":nonce}, context)["windows"][0]["window_id"]
                    state = isolated("computer_observe", {"window_id":window, "include_screenshot":True}, context)
                    assert state["content_parts"][0]["type"] == "input_image"
                    for kind, action, fields in [("Edit","set_value",{"text":"技术支持一组"}),("Button","invoke",{})]:
                        node = next(n for n in state["elements"] if n["type"] == kind and n["name"] in {"部门名称","查询"})
                        state = isolated("computer_action", {"window_id":window, "observation_id":state["observation_id"],
                                         "element_id":node["element_id"], "action":action, **fields}, context)
                    assert code in str(state["elements"])
                finally:
                    finish_run(worker.execution_authorization)
            expected = "red" if visual else "技术支持一组|华北" if batch else "技术支持一组"
            assert receipt.read_text(encoding="utf-8-sig").splitlines() == [expected]
            print("COMPUTER_USE_SMOKE_OK", len(calls), "tool calls")
        finally:
            if app.poll() is None:
                app.terminate()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="发送真实模型请求，使用本机已配置的 deepseek-flash")
    parser.add_argument("--visual", action="store_true", help="用真实模型检查合成窗口截图和坐标点击")
    parser.add_argument("--batch", action="store_true", help="用真实模型批量填表并等待延迟查询结果")
    options = parser.parse_args()
    if options.visual and not options.live:
        parser.error("--visual requires --live")
    if options.batch and (not options.live or options.visual):
        parser.error("--batch requires --live without --visual")
    run(options.live, options.visual, options.batch)
