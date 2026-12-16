"use strict";

// The viewer only works with the sanitized copy returned by the detail endpoint.
const auditProtocols = {chat_completions: "Chat Completions", responses: "Responses", anthropic: "Anthropic"};
const auditIcons = {
  system: '<path d="M4 6h6m4 0h6M4 18h3m4 0h9M4 12h10m4 0h2"/><circle cx="12" cy="6" r="2"/><circle cx="9" cy="18" r="2"/><circle cx="16" cy="12" r="2"/>',
  history: '<path d="M3 6v5h5m-5-1a9 9 0 1 1 2 8M12 7v6l4 2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20a7.5 5.5 0 0 1 15 0"/>',
  assistant: '<path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 3V6a2 2 0 0 1 2-2Zm2 5h10m-10 4h7"/>',
  call: '<path d="M20.9 6.3 17 10l-3-3 3.8-3.8a6 6 0 0 0-7.7 7.3L3 17.6a2.4 2.4 0 0 0 3.4 3.4l7.1-7.1a6 6 0 0 0 7.4-7.6Z"/>',
  result: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M3 14h18M10 9v11"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.25"/>',
  full: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
  back: '<path d="m10 5-7 7 7 7m-7-7h18"/>',
  review: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M10 4v16M6 8h1m-1 4h1"/>',
  distribution: '<path d="M4 20V4m0 16h17M9 16v-4m5 4V5m5 11V9"/>',
};
const auditIcon = name => `<svg aria-hidden="true" class="audit-icon" viewBox="0 0 24 24">${auditIcons[name] || auditIcons.info}</svg>`;
const auditObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

function auditMessages(params, protocol) {
  const parts = [], calls = new Map();
  const add = (kind, value, caption = "") => parts.push({kind, value, caption});
  const call = (id, name, args) => {
    const label = [name, id].filter(Boolean).join(" · ");
    if (id) calls.set(id, label);
    add("call", args, label);
  };
  const result = (id, value) => add("result", value, calls.get(id) || id);
  const input = protocol === "responses" ? params.input : params.messages;
  if (params.instructions != null) add("system", params.instructions);
  let latest = -1;
  for (const m of Array.isArray(input) ? input : input == null ? [] : [input]) {
    if (typeof m === "string" && protocol === "responses") {
      latest = parts.length;
      add("user", m);
    } else if (!auditObject(m)) add("other", m);
    else if (m.type === "function_call") call(m.call_id, m.name, m.arguments);
    else if (m.type === "function_call_output") result(m.call_id, m.output);
    else if (m.type === "reasoning") add("reasoning", m.content || m.summary || m);
    else if (m.role === "tool" || m.role === "function") result(m.tool_call_id || m.name, m.content);
    else if (m.role === "system" || m.role === "developer") add(m.role, m.content);
    else if (m.role === "assistant" || m.role === "user") {
      const start = parts.length;
      if (m.reasoning_content) add("reasoning", m.reasoning_content);
      if (m.content != null && m.content !== "" && (!Array.isArray(m.content) || m.content.length)) {
        if (m.role === "user") latest = start;
        add(m.role, m.content);
      }
      if (Array.isArray(m.tool_calls)) {
        for (const tool of m.tool_calls) {
          if (tool?.function) call(tool.id, tool.function.name, tool.function.arguments);
          else add("other", tool);
        }
      }
      if (m.function_call) call(m.function_call.name, m.function_call.name, m.function_call.arguments);
      if (parts.length === start) add("other", m);
    } else add("other", m);
  }
  const first = parts.findIndex(p => p.kind !== "system" && p.kind !== "developer");
  if (first >= 0 && latest > first) {
    const history = parts.slice(first, latest);
    return [...parts.slice(0, first), {kind:"history", value:history, caption:`${history.length} 项`}, ...parts.slice(latest)];
  }
  return parts;
}

function auditElement(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Keep large outputs and raw JSON readable without laying out a multi-MiB text node.
function auditText(parent, text, raw = false) {
  const node = auditElement(raw ? "pre" : "div", raw ? "audit-raw" : "audit-text");
  parent.append(node);
  if (text.length <= 32768) {
    node.textContent = text;
    return;
  }
  const offsets = [0];
  while (offsets.at(-1) < text.length) {
    let end = Math.min(offsets.at(-1) + 32768, text.length);
    if (/[\uD800-\uDBFF]/.test(text[end-1]) && end < text.length) end--;
    offsets.push(end);
  }
  let index = 0;
  const prev = button("上一段", () => show(index-1));
  const next = button("下一段", () => show(index+1));
  const counter = auditElement("label", "muted");
  const page = document.createElement("input");
  page.type = "number";
  page.min = "1";
  page.max = String(offsets.length-1);
  page.setAttribute("aria-label", "跳转到第几段");
  page.onchange = () => show(page.checkValidity() && page.value ? page.valueAsNumber-1 : index);
  page.onkeydown = event => { if (event.key === "Enter") page.blur(); };
  counter.append("第 ", page, " / "+page.max+" 段");
  const controls = auditElement("div", "actions-row audit-chunks");
  controls.append(prev, counter, next);
  if (parent.id !== "audit-json") controls.append(button("复制全文", () => copyAuditText(controls, text)));
  node.before(controls);
  node.tabIndex = 0;
  node.classList.add("audit-long");
  function show(n) {
    index = n;
    node.textContent = text.slice(offsets[n], offsets[n+1]);
    node.scrollTop = 0;
    page.value = String(n+1);
    prev.disabled = n === 0;
    next.disabled = n === offsets.length-2;
  }
  show(0);
}

async function copyAuditText(parent, text) {
  let status = parent.querySelector(".audit-copy-status");
  if (!status) {
    status = auditElement("small", "audit-copy-status");
    status.setAttribute("role", "status");
    parent.append(status);
  }
  parent.querySelector(".audit-copy-manual")?.remove();
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    if (!parent.isConnected) return;
    // On HTTP intranets keep a complete selectable copy even when the viewer is paginated.
    const field = auditElement("textarea", "audit-copy-manual");
    field.readOnly = true;
    field.wrap = "off";
    field.setAttribute("aria-label", "待复制全文");
    field.value = text;
    const previous = document.activeElement;
    parent.append(field);
    field.select();
    let copied = false;
    try { copied = document.execCommand("copy"); } catch { /* Manual copy remains available. */ }
    if (!copied) {
      status.textContent = "已选中全文，请按 Ctrl+C（Mac 用 ⌘C）复制。";
      return;
    }
    field.remove();
    previous?.focus({preventScroll:true});
  }
  status.textContent = "已复制全文。";
}

function auditDisclosure(title, caption, build, kind = "") {
  const panel = auditElement("details", "audit-block" + (kind ? " audit-" + kind : ""));
  const head = document.createElement("summary");
  if (kind) {
    const icon = auditElement("span", "audit-symbol");
    icon.innerHTML = auditIcon(kind === "developer" ? "system" : kind);
    head.append(icon);
  }
  head.append(auditElement("strong", "", title), auditElement("small", "", caption));
  panel.append(head);
  panel.ontoggle = () => {
    if (!panel.open || panel.childElementCount > 1) return;
    const body = auditElement("div", "audit-section-body");
    panel.append(body);
    build(body);
  };
  return panel;
}

function auditBatch(parent, items, draw, size = 40) {
  let index = 0;
  const more = button("", append);
  function append() {
    more.remove();
    const end = Math.min(items.length, index + size);
    while (index < end) draw(items[index++]);
    if (index < items.length) {
      more.textContent = `继续显示（剩余 ${items.length-index} 项）`;
      parent.append(more);
    }
  }
  append();
}

function auditTable(parent, rows) {
  if (!rows.length || !auditObject(rows[0])) return false;
  const keys = Object.keys(rows[0]);
  if (!keys.length || keys.length > 20 || !rows.every(row => auditObject(row) &&
    Object.keys(row).length === keys.length && keys.every(k => Object.hasOwn(row,k) &&
      (row[k] == null || typeof row[k] !== "object") && String(row[k]).length <= 512))) return false;
  const wrap = auditElement("div", "table-wrap");
  const table = document.createElement("table");
  const numeric = new Set(keys.filter(key => rows.every(row => typeof row[key] === "number" ||
    (typeof row[key] === "string" && /^[-+]?\d+(\.\d+)?%$/.test(row[key])))));
  const head = table.createTHead().insertRow();
  for (const key of keys) head.append(auditElement("th", numeric.has(key) ? "audit-number" : "", key));
  const tbody = table.createTBody();
  wrap.append(table);
  parent.append(wrap);
  auditBatch(parent, rows, row => {
    const tr = tbody.insertRow();
    for (const key of keys) tr.append(auditElement("td", numeric.has(key) ? "audit-number" : "", String(row[key])));
  });
  return true;
}

const auditLabels = new Map(Object.entries({
  model:"模型", stream:"流式输出", temperature:"采样温度", max_tokens:"最大输出 Token", max_output_tokens:"最大输出 Token",
  max_completion_tokens:"最大完成 Token", top_p:"核采样概率", tool_choice:"工具选择", reasoning_effort:"推理强度",
  parallel_tool_calls:"并行调用工具", file:"文件", file_path:"文件路径", path:"路径", sheet:"工作表", range:"范围",
  query:"查询内容", command:"命令", workdir:"工作目录", rows:"数据行", columns:"列", result:"结果", output:"输出",
}));

function auditValue(parent, value, depth = 0) {
  if (typeof value === "string") return auditText(parent, value || "（空字符串）");
  if (value === undefined) return auditText(parent, "未记录内容");
  if (value === null || typeof value !== "object") return auditText(parent, String(value));
  if (depth === 4) return auditText(parent, JSON.stringify(value, null, 2), true);
  if (Array.isArray(value)) {
    if (!value.length) return auditText(parent, "空列表");
    if (!auditTable(parent, value)) auditBatch(parent, value, entry => auditValue(parent, entry, depth+1));
    return;
  }
  const fields = Object.entries(value);
  if (!fields.length) return auditText(parent, "无参数");
  const compact = parent.closest(".audit-call") && !depth && fields.length <= 8 &&
    fields.every(([key,v]) => key.length <= 24 && typeof v !== "object" && String(v).length<=120);
  const dl = auditElement("dl", compact ? "audit-values audit-args" : "admin-fields audit-values");
  parent.append(dl);
  auditBatch(parent, fields, ([key, item]) => {
    const dt = auditElement("dt", "", auditLabels.get(key) || key);
    dt.title = key;
    const dd = document.createElement("dd");
    if (compact) {
      const group = auditElement("div", "audit-arg");
      group.append(dt, dd);
      dl.append(group);
    } else dl.append(dt, dd);
    if (item && typeof item === "object" && !Array.isArray(item)) {
      dd.append(auditDisclosure("查看字段", `${Object.keys(item).length} 项`, body => auditValue(body, item, depth+1)));
    } else auditValue(dd, item, depth+1);
  });
}

function auditToolValue(value) {
  if (typeof value !== "string" || !/^\s*[\[{]/.test(value)) return value;
  try { return JSON.parse(value); } catch { return value; } // A tool may return plain text starting with a bracket.
}

function auditToolContent(parent, value) {
  // Large nested payloads are decoded only on demand. Plain text stays paginated.
  if (typeof value === "string" && value.length > 512 * 1024 && /^\s*[\[{]/.test(value)) {
    parent.append(auditDisclosure("展开长内容", value.length.toLocaleString()+" 字符",
      body => auditValue(body, auditToolValue(value))));
  } else auditValue(parent, auditToolValue(value));
}

function auditPart(parent, part) {
  const pieces = Array.isArray(part.value) ? part.value : [part.value];
  if (part.kind === "call" || (part.kind === "result" && !pieces.some(piece => piece?.type))) {
    return auditToolContent(parent, part.value);
  }
  auditBatch(parent, pieces, piece => {
    let data = piece;
    if (typeof piece?.text === "string") data = piece.text;
    else if (piece?.type && typeof piece.content === "string") data = piece.content;
    if (part.kind === "result") auditToolContent(parent, data);
    else auditValue(parent, data);
  });
}

function auditFlow(parent, parts, history = false) {
  const labels = {system:"系统指令", developer:"开发者指令", history:"历史对话", user:"用户提问", assistant:"助手消息",
    reasoning:"推理内容", call:"工具调用", result:"工具返回", other:"其他内容"};
  const flow = auditElement("div", "audit-flow");
  parent.append(flow);
  if (!parts.length) {
    flow.append(auditElement("p", "muted", "没有可分组展示的消息，可在工具与参数或原始 JSON 中核对。"));
    return;
  }
  auditBatch(flow, parts, part => {
    const caption = part.caption || (typeof part.value === "string" && ["system","developer"].includes(part.kind)
      ? `${part.value.length.toLocaleString()} 字符` : "");
    const panel = auditDisclosure(labels[part.kind], caption, body => {
      if (part.kind === "history") auditFlow(body, part.value, true);
      else auditPart(body, part);
    }, part.kind);
    panel.open = ["user","assistant","call","result"].includes(part.kind) && (!history || part.kind !== "result");
    flow.append(panel);
  });
}

function auditSettingsView(parent, params) {
  const options = Object.fromEntries(Object.entries(params).filter(([key]) =>
    !["instructions","messages","input","tools"].includes(key)));
  for (const key of ["stream","parallel_tool_calls"]) {
    if (typeof options[key] === "boolean") options[key] = options[key] ? "开启" : "关闭";
  }
  parent.append(auditElement("h3", "", "模型参数"));
  auditValue(parent, options);
  const tools = Array.isArray(params.tools) ? params.tools : [];
  parent.append(auditElement("h3", "", `可用工具 · ${tools.length}`));
  auditBatch(parent, tools, tool => {
    const fn = tool?.function || tool;
    const schema = fn?.parameters;
    const keys = Object.entries(schema?.properties || {});
    parent.append(auditDisclosure(fn?.name || tool?.type || "工具", `${keys.length} 个参数`, body => {
      if (fn?.description) auditText(body, String(fn.description));
      if (!keys.length) return auditValue(body, tool);
      auditTable(body, keys.map(([name, field]) => ({
        名称:name, 类型:String(field?.type || "—"), 必填:schema.required?.includes?.(name) ? "是" : "否",
        说明:String(field?.description || "—")
      }))) || auditValue(body, schema);
    }));
  });
}

function renderAuditBody(container, item) {
  if (item.omitted) {
    container.insertAdjacentHTML("beforeend", '<div class="audit-omitted">请求正文超过采集时的大小上限，仅保留请求信息。</div>');
    return;
  }
  const params = item.parameters;
  const body = auditElement("div", "audit-body");
  container.append(body);
  let formatted;
  const json = () => formatted ??= JSON.stringify(params, null, 2);
  if (!["chat_completions","responses"].includes(item.protocol)) {
    body.innerHTML = '<div class="audit-body-actions"><strong>原始请求正文</strong><button class="audit-body-copy" type="button">复制 JSON</button></div><div id="audit-json" aria-label="请求正文 JSON"></div>';
    body.querySelector(".audit-body-copy").onclick = () => copyAuditText(body.firstElementChild, json());
    auditText(body.querySelector("#audit-json"),json(),true);
    return;
  }
  const parts = auditMessages(params, item.protocol);
  body.innerHTML = `<div class="audit-body-actions">
    <div class="audit-tabs" role="group" aria-label="请求详情视图">
      <button type="button" data-view="flow" aria-pressed="true">请求内容</button>
      <button type="button" data-view="options" aria-pressed="false">工具与参数</button>
      <button type="button" data-view="raw" aria-pressed="false">原始 JSON</button>
    </div>
    <button type="button" class="audit-body-toggle">展开全部</button>
    <button type="button" class="audit-body-copy">复制 JSON</button>
  </div>
  <div data-panel="flow"></div><div data-panel="options" hidden></div>
  <div data-panel="raw" id="audit-json" aria-label="请求正文 JSON" hidden></div>`;
  const toggle = body.querySelector(".audit-body-toggle");
  const flow = body.querySelector('[data-panel="flow"]');
  const sections = () => [...flow.querySelectorAll(":scope > .audit-flow > details")];
  const refresh = () => {
    toggle.textContent = sections().every(node => node.open) ? "收起全部" : "展开全部";
  };
  body.querySelector(".audit-body-copy").onclick = () => copyAuditText(body.querySelector(".audit-body-actions"), json());
  body.querySelectorAll("[data-view]").forEach(control => control.onclick = () => {
    const view = control.dataset.view;
    body.querySelectorAll("[data-view]").forEach(b => b.setAttribute("aria-pressed", String(b === control)));
    toggle.hidden = !parts.length || view !== "flow";
    for (const panel of body.querySelectorAll("[data-panel]")) {
      panel.hidden = panel.dataset.panel !== view;
      if (panel.hidden || panel.hasChildNodes()) continue;
      if (view === "raw") auditText(panel, json(), true);
      if (view === "options") auditSettingsView(panel, params);
    }
  });
  toggle.onclick = () => {
    const open = !sections().every(node => node.open);
    for (const section of sections()) section.open = open;
    refresh();
  };
  auditFlow(flow, parts);
  toggle.hidden = !parts.length;
  flow.addEventListener("toggle", refresh, true);
  refresh();
}

function auditSource(row) {
  return row.model_source === "personal" ? '<span class="audit-personal">自配模型</span>' :
    '<span class="audit-company">企业模型</span>';
}

function auditRecord(row, index) {
  const name = row.member_name || row.member_id;
  const captured = new Date(row.captured_at*1000);
  const time = captured.toLocaleString("zh-CN", {month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hour12:false});
  return `<button class="admin-row audit-record" type="button" data-audit-row="${index}" aria-pressed="false">
    <span>${memberAvatar({name})}<strong>${esc(name)}</strong></span>
    <time title="${esc(date(row.captured_at))}">${esc(time)}</time>
    <span class="audit-model" title="${esc(row.model_name)}">${esc(row.model_name)}</span>
    ${auditSource(row)}
    <span class="audit-chat" title="${esc(row.conversation_id)}">${esc(row.conversation_id)}</span>
    <span class="${row.omitted?"audit-warning":"audit-saved"}">${row.omitted?"正文超限":"已保存"}</span>
  </button>`;
}

function auditRecordDetail(pane, item, listed) {
  const info = [["聊天标识",item.conversation_id],["请求标识",item.request_id],["成员标识",item.member_id],["到期时间",date(item.expires_at)]];
  pane.innerHTML = `<div class="admin-detail-head">
    ${memberAvatar({name:item.member_name})}
    <div><h2>${esc(item.member_name)} <span>${esc(item.model_name)}</span> ${auditSource(item)}</h2>
      <small>${esc(date(item.captured_at))} · ${esc(auditProtocols[item.protocol] || item.protocol)}</small></div>
    <button class="audit-info-toggle" type="button" aria-expanded="${item.omitted}" aria-controls="audit-metadata">${auditIcon("info")}记录信息</button>
  </div><div id="audit-metadata" ${item.omitted?"":"hidden"}>${adminFields(info)}</div>`;
  const meta = pane.querySelector("#audit-metadata");
  const control = pane.querySelector(".audit-info-toggle");
  control.onclick = () => {
    meta.hidden = !meta.hidden;
    control.setAttribute("aria-expanded", String(!meta.hidden));
  };
  if (listed.captured_at !== item.captured_at || listed.model_name !== item.model_name || listed.omitted !== item.omitted) {
    pane.append(auditElement("p", "audit-warning", "该聊天已有新请求，当前显示最新记录。重新查询可更新列表。"));
  }
  renderAuditBody(pane, item);
}

// Send local calendar boundaries as epoch seconds. The server aggregates the whole
// selection, and the list and Excel export reuse exactly the same half-open intervals.
function auditPeriods(filters) {
  const now = Date.now();
  const since = Number(filters.get("since")) || 0;
  const until = filters.has("until") ? Number(filters.get("until")) : Infinity;
  const boundary = new Date(Math.max(since*1000, now-30*86400000));
  boundary.setHours(0,0,0,0);
  const days = [];
  while (boundary.getTime()<Math.min(until*1000,now+300000)) {
    days.push(boundary.getTime()/1000);
    boundary.setDate(boundary.getDate()+1);
  }
  if (!days.length) return [{from:since, until, range:"所选时段"}];
  const stride = Math.ceil(days.length/7);
  const print = seconds => new Date(seconds*1000).toLocaleDateString("zh-CN", {month:"2-digit", day:"2-digit"});
  const periods = [];
  for (let i=0; i<days.length; i+=stride) {
    const start = print(days[i]), end = print(days[Math.min(i+stride,days.length)-1]);
    periods.push({from:Math.max(since,days[i]), until:days[i+stride] ?? Math.min(until,boundary.getTime()/1000),
      range:start===end?start:start+"–"+end});
  }
  return periods;
}

function auditDistribution(container, periods, grouped, selection, choose) {
  const models = new Map();
  const slots = periods.map(p => ({...p, enterprise:0, personal:0}));
  for (const row of grouped) {
    if (!selection.model || selection.model === row.model_name) slots[row.bucket][row.model_source] += row.count;
    if (selection.bucket == null || selection.bucket === row.bucket) {
      models.set(row.model_name,(models.get(row.model_name)||0) + row.count);
    }
  }
  container.innerHTML = `<section><div class="audit-chart-head"><h2>留存记录</h2><small>${auditSource({model_source:"enterprise"})} ${auditSource({model_source:"personal"})}</small></div>
    <div class="audit-periods"></div></section><section><div class="audit-chart-head"><h2>模型分布</h2><small>留存条数</small></div>
    <div class="audit-models"></div></section>`;
  const peak = Math.max(1,...slots.map(p => p.enterprise+p.personal));
  const bars = container.querySelector(".audit-periods");
  slots.forEach((slot,i) => {
    const n = slot.enterprise + slot.personal;
    const height = n ? Math.max(2,Math.round(n*90/peak)) : 0;
    const enterprise = n ? Math.round(height*slot.enterprise/n) : 0;
    const entry = button("", () => choose("bucket",i));
    entry.title = `${slot.range}，企业模型 ${slot.enterprise} 条，自配模型 ${slot.personal} 条`;
    entry.setAttribute("aria-label", entry.title);
    entry.setAttribute("aria-pressed", String(selection.bucket === i));
    entry.disabled = !n && selection.bucket !== i;
    entry.innerHTML = `<b>${n}</b><svg width="30" height="${height}" aria-hidden="true">
      <rect y="${height-enterprise}" width="30" height="${enterprise}" class="audit-company"/>
      <rect width="30" height="${height-enterprise}" class="audit-personal"/>
    </svg><small>${esc(slot.range).replace("–","–<br>")}</small>`;
    bars.append(entry);
  });
  const names = [...models].sort((a,b) => b[1]-a[1]);
  const list = container.querySelector(".audit-models");
  auditBatch(list,names,([model,n]) => {
    const entry = button("", () => choose("model",model));
    entry.setAttribute("aria-pressed",String(selection.model === model));
    entry.innerHTML = `<span title="${esc(model)}">${esc(model)}</span><progress aria-hidden="true" value="${n}" max="${names[0][1]}"></progress><b>${n}</b>`;
    list.append(entry);
  }, 10);
}

function auditQuery(form) {
  const filters = formData(form);
  const params = new URLSearchParams({member_id:filters.member_id,keyword:filters.keyword});
  if (filters.range === "7" || filters.range === "1") {
    const start = new Date();
    start.setHours(0,0,0,0);
    start.setDate(start.getDate()+1-Number(filters.range));
    params.set("since",String(start.getTime()/1000));
  } else if (!filters.range || filters.range === "custom") {
    if (filters.since && filters.until && filters.since > filters.until) throw new Error("结束时间应晚于或等于开始时间。");
    if (filters.since) params.set("since",String(new Date(filters.since).getTime()/1000));
    if (filters.until) params.set("until",String(new Date(filters.until).getTime()/1000+60));
  }
  return params;
}

async function exportAudit(filters, events) {
  const params = new URLSearchParams(filters);
  params.set("kind",events?"events":"chats");
  const response = await fetch(base+"/api/v1/admin/chat-audit/export.xlsx?"+params);
  if (!response.ok) throw new Error("导出失败，请重新查询并重试。");
  const url = URL.createObjectURL(await response.blob()), link = document.createElement("a");
  link.href = url;
  link.download = (events?"平台操作":"聊天请求")+".xlsx";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url),30000);
}

async function chatAuditPage() {
  const route = location.pathname.slice((base+"/app/audit").length);
  if (route === "/settings") return auditSettingsPage();
  const events = route === "/events";
  const {items:members} = await api("/admin/members");
  auditHeader(events ? "/events" : "");
  const modeSwitch = `<div class="audit-switch" role="group" aria-label="聊天请求视图">
    <button type="button" data-mode="review" aria-pressed="true">${auditIcon("review")}逐条审阅</button>
    <button type="button" data-mode="distribution" aria-pressed="false">${auditIcon("distribution")}留存分布</button>
  </div>`;
  const listPane = '<div id="audit-items" aria-live="polite"></div><div id="audit-pager" class="pager"></div>';
  const detailPane = '<div id="audit-detail"></div>';
  const root = auditElement("section",events ? "audit-events" : "audit-requests");
  content.append(root);
  root.innerHTML = `<form id="audit-filters" class="toolbar">
    <label>${events?"操作名称":"聊天标识或模型"}<input type="search" name="keyword" maxlength="${events?80:240}" placeholder="${events?"搜索操作":"搜索聊天标识或模型"}"></label>
    <label>成员<select name="member_id"><option value="">所有成员</option>${members.map(m=>`<option value="${esc(m.id)}">${esc(m.name)}</option>`).join("")}</select></label>
    ${events?"":'<label>时间范围<select name="range"><option value="30">近 30 天</option><option value="7">近 7 天</option><option value="1">今天</option><option value="custom">自定义时间</option></select></label>'}
    <label ${events?"":"hidden"}>开始时间<input name="since" type="datetime-local"></label>
    <label ${events?"":"hidden"}>结束时间<input name="until" type="datetime-local"></label>
    <button class="primary">查询</button><button type="button" id="export-audit" disabled>导出 Excel</button>
  </form><div class="audit-status" role="status"></div>
  ${events?adminSplit(listPane,detailPane):`<div class="audit-board">
    <div class="audit-board-head">${modeSwitch}<small>每位成员的每个聊天仅存最新请求，30 天后清理</small></div>
    <div class="audit-distribution" hidden></div><div class="actions-row audit-choices"></div>
    <div class="audit-split"><div class="audit-list">${listPane}</div>
      <section class="audit-reader" aria-label="请求详情">
        <div class="audit-reader-nav" hidden>
          <button type="button" class="audit-return">${auditIcon("back")}记录列表</button>
          <button type="button" class="audit-focus">${auditIcon("full")}专注阅读</button>
          <div class="audit-arrows"><button type="button">上一条</button><button type="button">下一条</button></div>
        </div>${detailPane}
        <small class="audit-boundary">请求中只包含发送给模型的内容，不含本次模型回复。</small>
      </section>
    </div></div>`}`;
  const find = selector => root.querySelector(selector);
  const form = find("form"), download = find("#export-audit"), status = find(".audit-status");
  const list = find("#audit-items"), pager = find("#audit-pager"), pane = find("#audit-detail");
  const chart = find(".audit-distribution"), controls = find(".audit-reader-nav");
  const limit = events ? 50 : 10;
  const path = "/admin/chat-audit";
  const actionName = value => ({"model.grants_changed":"调整模型授权", "member.updated":"调整成员权限",
    "session_duration.saved":"修改登录有效期", "capability.published":"发布企业能力", "release.publish":"发布客户端",
    "release.test_link":"生成测试下载链接", "chat_audit.read":"查阅聊天请求", "audit.exported":"导出审计记录"})[value] || value;
  let revision = 0, selectedRevision = 0, offset = 0, selected = -1, overview = false;
  let filters, periods, groups, selection = {}, rows = [], total = 0;
  let applied, reading, loading = false, changed = false;

  function displayMode() {
    if (events) return;
    root.classList.toggle("audit-overview",overview);
    root.querySelectorAll("[data-mode]").forEach(b => b.setAttribute("aria-pressed",String((b.dataset.mode === "distribution") === overview)));
    chart.hidden = !overview || !groups?.length;
  }
  function showChoices() {
    if (events) return;
    const chips = find(".audit-choices");
    chips.replaceChildren();
    for (const [key,text] of [["bucket",periods[selection.bucket]?.range],["model",selection.model]]) {
      if (!text) continue;
      const chip = button(text+" ×", () => choose(key,selection[key]));
      chip.setAttribute("aria-label","取消筛选 "+text);
      chips.append(chip);
    }
  }
  function choose(key,value) {
    if (changed || loading) return;
    const next = {...selection};
    if (selection[key] === value) delete next[key];
    else next[key] = value;
    return load(0,null,{filters,periods,groups,selection:next,overview});
  }
  function setFocus(on) {
    root.classList.toggle("audit-focused",on);
    if (on) focusAdminDetail(pane);
  }
  function back() {
    setFocus(false);
    root.classList.remove("audit-reading");
    find('[data-audit-row][aria-pressed="true"]')?.focus();
  }
  function clearDetail() {
    ++selectedRevision;
    reading?.abort();
    selected = -1;
    root.classList.remove("audit-focused","audit-reading");
    if (controls) controls.hidden = true;
    pane.innerHTML = events?'<p class="muted">选择一条记录查看详情。</p>':
      '<div class="audit-placeholder">'+auditIcon("review")+'<h2>选择一条请求查看内容</h2><p>查阅请求会记入平台操作。</p></div>';
  }
  async function select(index, focus = false) {
    if (loading || !rows[index]) return;
    const row = rows[index], pending = ++selectedRevision;
    selected = index;
    list.querySelectorAll("[data-audit-row]").forEach(b => b.setAttribute("aria-pressed",String(+b.dataset.auditRow===index)));
    if (events) {
      pane.innerHTML = '<h2>'+esc(actionName(row.action))+'</h2>'+
        adminFields([["成员",row.member_name||"系统"],["时间",date(row.created_at)],["对象",row.target||"—"],["结果",row.outcome]]);
      focusAdminDetail(pane);
      return;
    }
    overview = false;
    displayMode();
    root.classList.add("audit-reading");
    if (focus) setFocus(true);
    controls.hidden = false;
    const [prev,next] = controls.querySelectorAll(".audit-arrows button");
    prev.disabled = index+offset===0 || (changed && !index);
    next.disabled = index+offset+1>=total || (changed && index===rows.length-1);
    pane.innerHTML = '<p class="muted" role="status">正在读取请求…</p>';
    reading?.abort();
    reading = new AbortController();
    try {
      const item = await api(path+"/"+encodeURIComponent(row.id), {signal:reading.signal});
      if (pending !== selectedRevision || !pane.isConnected) return;
      auditRecordDetail(pane,item,row);
      if (!overview && root.classList.contains("audit-reading")) focusAdminDetail(pane);
    } catch (error) {
      if (pending !== selectedRevision || !pane.isConnected || error.name === "AbortError") return;
      pane.innerHTML = '<p class="danger" role="alert">'+esc(error.message)+'</p>';
      pane.append(button("重新读取", () => select(index)));
      if (error.code === "authentication_required") throw error;
    }
  }
  function paint(keepDetail) {
    displayMode();
    showChoices();
    if (!keepDetail) clearDetail();
    if (overview && groups?.length) auditDistribution(chart,periods,groups,selection,choose);
    const header = events ? adminColumns("操作","成员","时间") :
      `<div class="audit-list-head"><strong>共 ${total} 条</strong><small>最新在前</small></div>
       <div class="audit-columns" aria-hidden="true"><span>成员</span><span>请求时间</span><span>模型</span><span>来源</span><span class="audit-chat">聊天标识</span><span>正文</span></div>`;
    const entries = rows.map((row,i) => events ?
      `<button class="admin-row" type="button" data-audit-row="${i}" aria-pressed="false"><span>${esc(actionName(row.action))}</span>
        <span>${esc(row.member_name||"系统")}</span><span>${esc(date(row.created_at))}</span></button>` : auditRecord(row,i));
    list.innerHTML = rows.length?'<div class="admin-list">'+header+entries.join("")+'</div>':empty("没有符合条件的记录，请调整筛选条件。");
    list.querySelectorAll("[data-audit-row]").forEach(b => b.onclick = () => action(() => select(Number(b.dataset.auditRow))));
    if (keepDetail) find('[data-audit-row="'+selected+'"]').setAttribute("aria-pressed","true");
    list.scrollTop = 0;
    const previous = button("上一页", () => load(Math.max(0,offset-limit)));
    const next = button("下一页", () => load(offset+limit));
    previous.disabled = !offset;
    next.disabled = offset+limit >= total;
    const label = events?`共 ${total} 条`:`${Math.floor(offset/limit)+1} / ${Math.max(1,Math.ceil(total/limit))}`;
    pager.replaceChildren(previous,auditElement("span","",label),next);
    pager.hidden = !events && !offset && total<=limit;
  }
  async function load(start, autoSelect = null, requested = {filters,periods,groups,selection,overview}) {
    const pending = ++revision;
    loading = true;
    download.disabled = true;
    status.textContent = "正在查询…";
    const params = new URLSearchParams(requested.filters);
    const chosen = requested.selection;
    if (chosen.model) params.set("model_name",chosen.model);
    if (chosen.bucket != null) {
      const period = requested.periods[chosen.bucket];
      params.set("since",String(period.from));
      if (Number.isFinite(period.until)) params.set("until",String(period.until));
    }
    const chartParams = new URLSearchParams(requested.filters);
    for (const p of requested.periods.slice(1)) chartParams.append("split_at",String(p.from));
    const pageParams = new URLSearchParams(params);
    pageParams.set("limit",String(limit));
    pageParams.set("offset",String(start));
    try {
      const [page,distribution] = await Promise.all([
        api(path+(events?"/events":"")+"?"+pageParams),
        requested.overview && !requested.groups ? api(path+"/distribution?"+chartParams) : null,
      ]);
      if (pending!==revision || !root.isConnected) return;
      if (start && !page.items.length && page.total<=start) {
        return load(Math.max(0,Math.ceil(page.total/limit)-1)*limit,null,requested);
      }
      const keepDetail = requested.overview && requested.filters === filters && chosen === selection &&
        page.total === total && selected >= 0 &&
        rows[selected].id === page.items[selected]?.id && rows[selected].captured_at === page.items[selected].captured_at;
      ({filters,periods,selection,overview} = requested);
      groups = distribution ? distribution.items : requested.groups;
      rows = page.items;
      total = page.total;
      offset = start;
      applied = params;
      const focus = root.classList.contains("audit-focused");
      loading = false;
      changed = false;
      download.disabled = false;
      status.textContent = "";
      paint(keepDetail);
      if (autoSelect != null && rows.length) await select(autoSelect<0?rows.length-1:autoSelect,focus);
    } catch (error) {
      if (pending!==revision || !root.isConnected || error.name === "AbortError") return;
      loading = false;
      status.replaceChildren(auditElement("span","danger",error.message), button("重新查询", () => load(start,autoSelect,requested)));
      if (error.code === "authentication_required") throw error;
    }
  }
  function query(mode = overview) {
    const next = auditQuery(form);
    return load(0,null,{filters:next, periods:events?[]:auditPeriods(next), groups:null, selection:{}, overview:mode});
  }
  if (!events) {
    find(".audit-focus").onclick = () => setFocus(true);
    find(".audit-return").onclick = back;
    root.onkeydown = event => {
      if (event.key === "Escape" && !controls.hidden && !overview) back();
    };
    controls.querySelectorAll(".audit-arrows button").forEach((b,i) => b.onclick = () => action(() => {
      const index = selected+(i?1:-1);
      if (rows[index]) return select(index);
      if (!changed) return load(offset+(i?limit:-limit), i?0:-1);
    }));
    root.querySelectorAll("[data-mode]").forEach(b => b.onclick = () => action(() => {
      const mode = b.dataset.mode === "distribution";
      if (changed || !filters) return query(mode);
      if (loading || (mode && !groups)) return load(offset,null,{filters,periods,groups,selection,overview:mode});
      overview = mode;
      displayMode();
      if (overview && groups.length) auditDistribution(chart,periods,groups,selection,choose);
    }));
  }
  download.onclick = () => action(async () => {
    const pending = revision;
    download.disabled = true;
    try { await exportAudit(applied,events); }
    finally { if (revision===pending) download.disabled = false; }
  });
  form.oninput = () => {
    ++revision;
    changed = true;
    loading = false;
    download.disabled = true;
    pager.hidden = true;
    if (!events) {
      const custom = form.elements.range.value === "custom";
      for (const field of ["since","until"]) form.elements[field].parentElement.hidden = !custom;
    }
    status.textContent = "筛选条件已更改，请点击查询。";
  };
  form.onsubmit = event => { event.preventDefault(); action(query); };
  await query();
}
