const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');

// Only backend-authorized files receive a URL. No renderer-supplied filesystem
// path is accepted by the protocol handler; relative HTML assets stay scoped.
class FileHost {
  constructor({releaseNative = async () => {}} = {}) { this.files = new Map(); this.releaseNative = releaseNative; }
  register(file, transient = false) {
    const token = randomUUID();
    const preview = file.payload.preview_path || file.path;
    this.files.set(token, { path: preview, generated: file.payload.preview_html, pdf: file.payload.preview_kind === 'pdf',
      native: Boolean(file.payload.native_snapshot), lease: file.payload.native_lease,
      controller: transient || file.payload.native_snapshot ? new AbortController() : undefined });
    return { ...file, payload: { ...file.payload, preview_html: undefined, preview_path: undefined, native_lease: undefined,
      url: `cowork-local://file/${token}/${encodeURIComponent(path.basename(preview))}` } };
  }
  release(url) {
    const parsed = new URL(url);
    const token = parsed.pathname.split('/')[1];
    const entry = parsed.protocol === 'cowork-local:' && parsed.host === 'file' && this.files.get(token);
    if (!entry?.controller) return;
    this.files.delete(token);
    entry.controller.abort();
    return this.cleanupNative(entry);
  }
  releaseTransient() {
    for (const [token, entry] of this.files) {
      if (!entry.controller) continue;
      this.files.delete(token);
      entry.controller.abort();
      void this.cleanupNative(entry);
    }
  }
  async cleanupNative(entry) {
    if (!entry.native || !entry.lease || [...this.files.values()].some(value => value.lease === entry.lease)) return;
    try { await this.releaseNative(entry.lease); }
    catch (error) { console.warn('native_preview_cleanup_failed', error.message); }
  }
  draft(url, text) {
    const parsed = new URL(url);
    const entry = parsed.protocol === 'cowork-local:' && parsed.host === 'file' && this.files.get(parsed.pathname.split('/')[1]);
    if (!entry || !/\.html?$/i.test(entry.path) || typeof text !== 'string' || Buffer.byteLength(text) > 10 * 1024 * 1024) throw new Error('HTML 预览请求无效。');
    return this.register({path: entry.path, payload: {preview_html: text}}).payload.url;
  }
  async response(request, fetch) {
    const url = new URL(request.url);
    const parts = url.pathname.slice(1).split('/');
    const entry = url.host === 'file' && this.files.get(parts.shift());
    if (!entry) return new Response('文件预览已失效，请重新打开。', { status: 404 });
    const relative = decodeURIComponent(parts.join('/'));
    const directory = await fs.realpath(path.dirname(entry.path));
    let target;
    try { target = await fs.realpath(path.resolve(directory, relative)); }
    catch { return new Response('文件不存在。', { status: 404 }); }
    const relation = path.relative(directory, target);
    if (relation.startsWith('..') || path.isAbsolute(relation)) return new Response('不允许访问该文件。', { status: 403 });
    const isDocument = target === await fs.realpath(entry.path);
    if (entry.native) {
      if (!isDocument) return new Response('不允许访问该文件。', {status:403});
      const response = await fetch(pathToFileURL(target).href, {headers:request.headers,signal:entry.controller.signal});
      const headers = new Headers(response.headers);
      headers.set('Content-Type','application/octet-stream');
      headers.set('Access-Control-Allow-Origin','*');
      headers.set('X-Content-Type-Options','nosniff');
      return new Response(response.body,{status:response.status,headers});
    }
    if (entry.pdf) {
      if (!isDocument) return new Response('不允许访问该文件。', { status: 403 });
      const file = await fs.open(target, 'r');
      try {
        const signature = Buffer.alloc(5);
        await file.read(signature, 0, signature.length, 0);
        if (signature.toString('ascii') !== '%PDF-') return new Response('PDF 文件无效，请重新生成预览。', { status: 415 });
      } finally { await file.close(); }
      const response = await fetch(pathToFileURL(target).href, { headers: request.headers });
      const headers = new Headers(response.headers);
      headers.set('Content-Type', 'application/pdf');
      // Read-only, unguessable file grants are also consumed by the local PDF.js reader.
      headers.set('Access-Control-Allow-Origin', '*');
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(response.body, { status: response.status, headers });
    }
    if (!isDocument && !/\.(?:css|js|mjs|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|mp4|webm|mp3|wav|json)$/i.test(target))
      return new Response('不支持的页面资源。', { status: 403 });
    if (isDocument && entry.generated) return new Response(entry.generated, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    return fetch(pathToFileURL(target).href, { headers: request.headers, signal: entry.controller?.signal });
  }
}
module.exports = { FileHost };
