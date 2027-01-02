import { packager, serialHooks } from '@electron/packager';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.dirname(desktop);
if (process.platform !== 'win32') throw new Error('Windows 包需要在 Windows 上构建。');
const python = process.env.COWORK_PYTHON || path.join(root, '.venv/Scripts/python.exe');
const qa = process.env.COWORK_QA_ROOT ? path.resolve(process.env.COWORK_QA_ROOT) : path.join(root, '.tmp/desktop-build');
const outputDirectory = process.env.COWORK_PACKAGE_OUT_DIR ? path.resolve(process.env.COWORK_PACKAGE_OUT_DIR) : path.join(desktop, 'out');
if (outputDirectory === desktop || desktop.startsWith(outputDirectory + path.sep)) throw new Error('发行目录不能覆盖源码目录。');
await fs.mkdir(qa, {recursive: true});
const env = {...process.env, COWORK_BUILD_DESKTOP_SERVICE:'1', TEMP:qa, TMP:qa,
  PYINSTALLER_CONFIG_DIR:path.join(qa,'pyinstaller-cache')};
function run(command, args) {
  const result = spawnSync(command, args, {cwd:root, env, stdio:'inherit', windowsHide:true});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`构建失败：${path.basename(command)}（${result.status}）`);
}
run(process.execPath, [path.join(desktop,'node_modules/typescript/bin/tsc'), '--noEmit', '--project', path.join(desktop,'tsconfig.json')]);
run(process.execPath, [path.join(root, 'web/editors/build.mjs')]);
const build = spawnSync(process.execPath, [path.join(desktop,'node_modules/vite/bin/vite.js'), 'build'], {cwd:desktop, env, stdio:'inherit', windowsHide:true});
if (build.status !== 0) throw new Error('界面构建失败。');
run(python, ['-m','PyInstaller','deepseek-cowork.spec','--noconfirm','--clean','--distpath',path.join(qa,'service-dist'),'--workpath',path.join(qa,'pyinstaller')]);
run(python, ['-m','PyInstaller','--onefile','--console','--noupx','--noconfirm','--clean','--name','cowork-prepare',
  '--paths',root,'--distpath',path.join(qa,'bootstrap'),'--workpath',path.join(qa,'bootstrap-build'),
  '--specpath',qa,path.join(root,'scripts/desktop_first_run.py')]);
const dsh = path.join(qa, 'dsh-bundle');
run(python, ['-X', 'utf8', '-B', '-m', 'scripts.package_dsh', dsh]);
const pkg = JSON.parse(await fs.readFile(path.join(desktop,'package.json'),'utf8'));
const versionSource = await fs.readFile(path.join(root,'core/app_version.py'),'utf8');
const version = versionSource.match(/APP_VERSION\s*=\s*["']([^"']+)/)?.[1];
if (!version) throw new Error('无法读取 APP_VERSION。');
const zipDir = path.join(root, '.tmp/desktop/download');
let localZip = false;
try { localZip = (await fs.stat(path.join(zipDir, `electron-v${pkg.devDependencies.electron}-win32-x64.zip`))).isFile(); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
const outputs = await packager({dir:desktop, out:outputDirectory, name:pkg.productName, executableName:'cowork-app', platform:'win32', arch:'x64',
  electronVersion:pkg.devDependencies.electron, ...(localZip ? {electronZipDir: zipDir} : {}),
  appVersion:version, overwrite:true, asar:true, prune:true, icon:path.join(root,'images/logo.ico'),
  ignore:[/^\/(src|tests|scripts|out)(\/|$)/, /^\/node_modules(\/|$)/, /^\/(tsconfig|vite\.config)/],
  afterCopy:[serialHooks([async (buildPath) => { const target=path.join(buildPath,'package.json'); const value=JSON.parse(await fs.readFile(target,'utf8')); value.version=version; value.dependencies={}; await fs.writeFile(target, JSON.stringify(value,null,2)); }])]
});
const recoveryScript = path.join(qa,'installer.ps1');
run(python,['-B','-c','from core.update_installer import INSTALLER_SCRIPT; from pathlib import Path; import sys; Path(sys.argv[1]).write_text(INSTALLER_SCRIPT,encoding="utf-8-sig")',recoveryScript]);
const compiler = path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
for (const output of outputs) {
  run(compiler,['/nologo','/target:winexe','/platform:x64','/optimize+','/reference:System.Web.Extensions.dll',
    '/win32icon:'+path.join(root,'images/logo.ico'),'/resource:'+recoveryScript+',installer.ps1',
    '/out:'+path.join(output,'deepseek-cowork.exe'),path.join(desktop,'scripts/UpdateLauncher.cs')]);
  await fs.copyFile(path.join(qa,'bootstrap/cowork-prepare.exe'),path.join(output,'cowork-prepare.exe'));
  await fs.cp(path.join(qa,'service-dist/cowork-service'),path.join(output,'resources/service'),{recursive:true});
  for (const name of ['dsh-runtime.json', 'dsh-runtime.zip']) {
    await fs.copyFile(path.join(dsh, name), path.join(output, 'resources/service/_internal/core/engines/dsh', name));
  }
  await fs.cp(path.join(root,'web/editors/dist'),path.join(output,'resources/web/editors/dist'),{recursive:true});
  await fs.copyFile(path.join(root,'LICENSE'),path.join(output,'LICENSE-Cowork.txt'));
  await fs.copyFile(path.join(root,'images/logo.ico'),path.join(output,'resources/logo.ico'));
  await fs.writeFile(path.join(output,'desktop-release.json'), JSON.stringify({schema_version:1, app_layout:'electron', target:'windows-x64', runtime_exe:'cowork-app.exe', version},null,2));
  run(python, ['-X', 'utf8', '-B', 'scripts/package_release.py', '--dist-dir', output,
    '--output', path.join(path.dirname(output), `cowork-desktop-v${version}-windows-x64.zip`)]);
  console.log(`Windows 工作台：${path.join(output,'deepseek-cowork.exe')}`);
}
