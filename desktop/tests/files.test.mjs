import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { FileHost } from '../electron/files.cjs';
import { skillInMode, skillMatches } from '../src/skills.ts';
import { markdownUrl, markdownFilePath, remarkFileReferences } from '../src/attachments.ts';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import Markdown from 'react-markdown';

test('Markdown file links retain Windows paths while script URLs stay blocked', () => {
  const url='D:/项目/工作目录/说明.md';
  const rendered=renderToStaticMarkup(createElement(Markdown,{urlTransform:markdownUrl},`[文件](${url})`));
  assert.ok(rendered.includes('href="D:/'),rendered);
  assert.equal(markdownFilePath('file:///D:/%E9%A1%B9%E7%9B%AE/%E8%AF%B4%E6%98%8E.md#L12'),url.replace('/工作目录',''));
  assert.equal(markdownFilePath('/D:/资料/说明.md'), 'D:/资料/说明.md');
  assert.equal(markdownFilePath('file://server/share/report.md'), '//server/share/report.md');
  assert.equal(markdownFilePath('进度100%.md'), '进度100%.md');
  assert.equal(markdownUrl('javascript:alert(1)'), '');
  assert.equal(markdownUrl('https://example.org'), 'https://example.org');
});

test('validated file paths link in prose and inline code without changing fenced commands', () => {
  const path='C:\\工作目录\\文章.docx', url='file:///C:/%E5%B7%A5%E4%BD%9C%E7%9B%AE%E5%BD%95/%E6%96%87%E7%AB%A0.docx';
  const files=[{path,url,references:[path]}];
  const text=`文件：${path}\n\n\`${path}\`\n\n[下载](<${url}>)\n\n\`\`\`powershell\nGet-Content ${path}\n\`\`\``;
  const rendered=renderToStaticMarkup(createElement(Markdown,{urlTransform:markdownUrl,remarkPlugins:[[remarkFileReferences,files]]},text));
  assert.equal((rendered.match(/<a /g)||[]).length,3,rendered);
  assert.ok(rendered.includes('<code>C:\\工作目录\\文章.docx</code></a>'),rendered);
  assert.ok(rendered.includes('Get-Content C:\\工作目录\\文章.docx\n</code></pre>'),rendered);
  assert.equal(markdownFilePath(url),'C:/工作目录/文章.docx');
});

test('preview URLs only expose the authorized document and bounded page assets', async () => {
  const root = new URL('../../.tmp/desktop/files/', import.meta.url);
  await fs.mkdir(root, {recursive:true});
  const folder = await fs.mkdtemp(new URL('case-', root));
  const html = path.join(folder, '中文.html'), asset = path.join(folder, 'style.css');
  try {
    await fs.writeFile(html, '<p>saved</p>'); await fs.writeFile(asset, 'body{}');
    await fs.writeFile(path.join(folder, 'private.txt'), 'private');
    const host = new FileHost();
    const file = host.register({path:html,payload:{kind:'html'}});
    const fetch = async url => new Response(await fs.readFile(new URL(url)));
    assert.equal(await (await host.response(new Request(file.payload.url),fetch)).text(), '<p>saved</p>');
    const css = new URL('style.css',file.payload.url);
    assert.equal(await (await host.response(new Request(css),fetch)).text(), 'body{}');
    assert.equal((await host.response(new Request(new URL('private.txt', file.payload.url)),fetch)).status,403);
    assert.equal((await host.response(new Request('cowork-local://file/unknown/file'),fetch)).status,404);
    const draft = host.draft(file.payload.url, '<p>draft</p>');
    assert.equal(await (await host.response(new Request(draft),fetch)).text(),'<p>draft</p>');
    assert.equal(await fs.readFile(html,'utf8'),'<p>saved</p>');
    const pdf = path.join(folder,'rendered.pdf');
    await fs.writeFile(pdf, '%PDF-readonly');
    const office = host.register({path:html,payload:{kind:'preview',preview_kind:'pdf',preview_path:pdf}});
    assert.equal(office.path, html, 'file operations retain the original source path');
    assert.equal(office.payload.preview_path, undefined, 'cache path stays in the host');
    const rendered = await host.response(new Request(office.payload.url),fetch);
    assert.equal(rendered.headers.get('Content-Type'), 'application/pdf');
    assert.equal(rendered.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(await rendered.text(), '%PDF-readonly');
    assert.equal((await host.response(new Request(new URL('style.css',office.payload.url)),fetch)).status,403);
    await fs.writeFile(pdf, '<html><script>window.parent.document</script></html>');
    assert.equal((await host.response(new Request(office.payload.url),fetch)).status,415);
    assert.equal(await fs.readFile(html,'utf8'),'<p>saved</p>');
  } finally {await fs.rm(folder,{recursive:true,force:true});}
});

test('skill ownership and task search preserve the existing categories', () => {
  const builtin={source_kind:'core_builtin',name:'file',editable:false};
  const official={source_type:'bundled_plugin',name:'docs',presentation:{category:'docs_knowledge',examples:['读 PDF','整理文档']}};
  const user={name:'my-skill',source_kind:'user',editable:true};
  assert.equal(skillInMode(builtin,'library'),false);
  assert.equal(skillInMode(builtin,'builtin'),true);
  assert.equal(skillInMode(official,'library'),true);
  assert.equal(skillInMode(official,'mine'),false);
  assert.equal(skillInMode(user,'mine'),true);
  assert.equal(skillMatches(official,'PDF'),true);
});

test('transient image grants release without invalidating persistent previews', async () => {
  const root = new URL('../../.tmp/desktop/files/', import.meta.url);
  await fs.mkdir(root, {recursive:true});
  const folder = await fs.mkdtemp(new URL('images-', root));
  try {
    const image = path.join(folder, 'page.png');await fs.writeFile(image, 'image');
    const host = new FileHost(), file = {path:image,payload:{kind:'preview',preview_kind:'image'}};
    const persistent = host.register(file), transient = host.register(file, true);
    let signal;
    const fetch = async (url, options) => {signal=options.signal;return new Response(await fs.readFile(new URL(url)));};
    assert.equal(await (await host.response(new Request(transient.payload.url),fetch)).text(), 'image');
    assert.equal(signal.aborted, false);
    host.release(transient.payload.url);host.release(transient.payload.url);
    assert.equal(signal.aborted, true);
    assert.equal(host.files.size, 1);
    assert.equal((await host.response(new Request(transient.payload.url),fetch)).status,404);
    host.release(persistent.payload.url);
    assert.equal(await (await host.response(new Request(persistent.payload.url),fetch)).text(), 'image');
    const reopened = host.register(file, true);
    await host.response(new Request(reopened.payload.url), fetch);
    host.releaseTransient();
    assert.equal(signal.aborted, true);
    assert.equal(host.files.size, 1);
    assert.equal((await host.response(new Request(reopened.payload.url),fetch)).status,404);
  } finally {await fs.rm(folder,{recursive:true,force:true});}
});

test('native Office grants only expose snapshot bytes and release the backend lease once', async () => {
  const root=new URL('../../.tmp/desktop/files/',import.meta.url);await fs.mkdir(root,{recursive:true});
  const folder=await fs.mkdtemp(new URL('native-',root));
  try {
    const snapshot=path.join(folder,'snapshot.docx'),source=path.join(folder,'source.docx');
    await fs.writeFile(snapshot,'immutable');await fs.writeFile(source,'changed');
    const released=[],host=new FileHost({releaseNative:async lease=>released.push(lease)});
    const grant={path:source,payload:{preview_path:snapshot,preview_kind:'office_native',native_snapshot:true,native_lease:'lease-a'}};
    const a=host.register(grant),b=host.register(grant);
    assert.equal(a.path,source);assert.equal(a.payload.preview_path,undefined);assert.equal(a.payload.native_lease,undefined);
    const fetch=async url=>new Response(await fs.readFile(new URL(url)));
    const response=await host.response(new Request(a.payload.url),fetch);
    assert.equal(await response.text(),'immutable');assert.equal(response.headers.get('Access-Control-Allow-Origin'),'*');
    assert.equal((await host.response(new Request(new URL('source.docx',a.payload.url)),fetch)).status,403);
    await host.release(a.payload.url);assert.deepEqual(released,[]);
    await host.release(b.payload.url);await host.release(b.payload.url);assert.deepEqual(released,['lease-a']);
    assert.equal((await host.response(new Request(b.payload.url),fetch)).status,404);
  } finally {await fs.rm(folder,{recursive:true,force:true});}
});
