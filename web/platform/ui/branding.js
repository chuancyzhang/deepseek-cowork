"use strict";
function brandAsset(hash) {
  return hash ? base + "/api/v1/branding/assets/" + hash + ".png" : base + "/assets/brand-default.svg";
}
function applyBrand(brand) {
  platform.branding = brand;
  document.title = brand.name;
  document.querySelector(".brand-name").textContent = brand.name;
  const picture = document.querySelector(".brand-picture");
  const source = document.createElement("source");
  source.media = "(prefers-color-scheme: dark)";
  source.srcset = brandAsset(brand.images.dark || brand.images.backed || brand.images.light);
  const image = new Image(28, 28);
  image.alt = "";
  image.src = brandAsset(brand.images.light);
  picture.replaceChildren(source, image);
  document.querySelector('link[rel="icon"]').href = brandAsset(brand.images.favicon);
}
async function brandSettings() {
  let saved = await api("/admin/branding");
  heading("品牌标识", "", "/app/settings");
  content.querySelector('.page-title a').textContent='返回系统设置';
  const form = document.createElement("form");
  form.className = "form branding-form";
  form.innerHTML = '<label>显示名称<input name="display_name" maxlength="40" placeholder="DeepSeek Cowork"></label>' +
    '<div class="branding-pair uploads"></div><div class="branding-pair previews"></div><div class="toolbar actions"></div>';
  content.append(form);
  watchForm(form);
  const name = form.elements.display_name;
  name.value = saved.display_name;
  const pending = {}, fields = {}, versions = {}, busy = new Set();
  const preview = form.querySelector(".previews");
  const status = document.createElement("p");
  status.setAttribute("role","status");
  form.append(status);
  function draw() {
    preview.replaceChildren();
    const img = key => key in pending ? pending[key] : saved.images[key] ? brandAsset(saved.images[key]) : null;
    for (const dark of [false,true]) {
      const sample = document.createElement("section");
      sample.className = "brand-preview " + (dark ? "dark" : "light");
      const title = name.value.trim() || "DeepSeek Cowork";
      sample.innerHTML = '<h3>'+(dark?"深色":"浅色")+'</h3><div class="preview-web"><img alt=""><strong></strong><small>管理后台</small></div>' +
        '<div class="preview-desktop"><img alt=""><div><strong></strong><small title="版本号示例">vX.Y.Z</small></div><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-label="运行任务"><path d="M4 17h16c-2-2-2-4-2-7a6 6 0 0 0-12 0c0 3 0 5-2 7Zm6 3a2 2 0 0 0 4 0"/></svg><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-label="搜索"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg></div>';
      for (const el of sample.querySelectorAll("strong")) {el.textContent=title; el.title=title;}
      for (const el of sample.querySelectorAll("img")) {
        el.src = (dark && img("dark")) || img("light") || brandAsset(null);
        if (dark && !img("dark") && img("light")) el.classList.add("backed");
      }
      preview.append(sample);
    }
    publishButton.disabled = busy.size > 0;
    resetButton.hidden = saved.is_default;
  }
  for (const [key,label] of [["light","默认 Logo"],["dark","深色模式 Logo（可选）"]]) {
    const group = document.createElement("div");
    const fieldLabel = document.createElement("label");
    fieldLabel.textContent=label;
    const field=document.createElement("input");field.type="file";field.accept="image/png,image/jpeg,image/webp";
    fields[key]=field;versions[key]=0;fieldLabel.append(field);
    field.onchange=()=>action(async()=>{
      const file=field.files[0];if(!file)return;
      const version=++versions[key];busy.add(key);draw();
      try {
        if(file.size>2097152 || !["image/png","image/jpeg","image/webp"].includes(file.type))throw new Error("请选择 2 MiB 以内的 PNG、WebP 或 JPEG。");
        const url=await new Promise((ok,fail)=>{const reader=new FileReader();reader.onload=()=>ok(reader.result);reader.onerror=()=>fail(new Error("图片读取失败。"));reader.readAsDataURL(file);});
        const img=new Image();img.src=url;await img.decode();
        if(versions[key]===version)pending[key]=url;
      } catch(error){if(versions[key]===version)field.value="";throw error;}
      finally{if(versions[key]===version){busy.delete(key);draw();}}
    });
    group.append(fieldLabel,button("移除",()=>{versions[key]++;busy.delete(key);field.value="";pending[key]=null;dirty=true;draw();}));
    form.querySelector(".uploads").append(group);
  }
  async function submit(reset) {
    if(reset && !confirm("恢复默认品牌？本企业的名称和两套 Logo 将一并恢复。"))return;
    const images={};
    for(const [key,value] of Object.entries(pending))images[key]=value ? value.split(",")[1] : null;
    const controls=[...form.querySelectorAll("input,button")];
    controls.forEach(el=>el.disabled=true);
    try {
      saved=await api("/admin/branding",{method:"PUT",body:{expected_revision:saved.revision,display_name:name.value.trim(),images:reset?{}:images,reset}});
      applyBrand(saved);dirty=false;name.value=saved.display_name;
      for(const key of Object.keys(fields)){delete pending[key];fields[key].value="";}
      status.textContent=reset?"已恢复默认品牌。":"品牌已发布。";
    } catch(error) {
      if(error.status===409){
        saved=await api("/admin/branding");applyBrand(saved);
        status.textContent="当前已发布「"+saved.name+"」，修订 "+saved.revision+"。已保留你的编辑，请核对预览后重新发布。";
      }
      throw error;
    } finally{controls.forEach(el=>el.disabled=false);draw();}
  }
  const publishButton=document.createElement("button");publishButton.className="primary";publishButton.textContent="发布品牌";
  const resetButton=button("恢复默认品牌",()=>submit(true));
  form.querySelector(".actions").append(publishButton,resetButton);
  form.onsubmit=e=>{e.preventDefault();action(()=>submit(false));};
  name.oninput=draw;draw();
}
