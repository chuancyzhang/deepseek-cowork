import{d as s,g,h as L,i as o,j as k}from"./preview-chunk-GCSEKYZF.js";import{a as P}from"./preview-chunk-RIFS2LXQ.js";import{a as c}from"./preview-chunk-FZDRJUEL.js";import{c as S}from"./preview-chunk-H6QWTNWG.js";import{a as R}from"./preview-chunk-XP5DNRFX.js";import{c as F}from"./preview-chunk-VW3XXYYG.js";var z=F(R(),1),H="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide";function j(e,t,a){if(!e)return"";let n=[];switch(e.kind){case"url":n.push(`r:id="${t.addRel(e.url,!0)}"`);break;case"slide":{if(e.slideIndex<0||e.slideIndex>=a)return"";let l=t.addRel(`slide${e.slideIndex+1}.xml`,!1,H);n.push(`r:id="${l}"`,'action="ppaction://hlinksldjump"');break}case"firstSlide":n.push('action="ppaction://hlinkshowjump?jump=firstslide"');break;case"lastSlide":n.push('action="ppaction://hlinkshowjump?jump=lastslide"');break;case"prevSlide":n.push('action="ppaction://hlinkshowjump?jump=previousslide"');break;case"nextSlide":n.push('action="ppaction://hlinkshowjump?jump=nextslide"');break;case"endShow":n.push('action="ppaction://hlinkshowjump?jump=endshow"');break;case"lastViewed":n.push('action="ppaction://hlinkshowjump?jump=lastslideviewed"');break;case"customShow":n.push(`action="ppaction://customshow?id=${s(encodeURIComponent(e.name))}"`);break;case"openFile":n.push(`r:id="${t.addRel(e.path,!0)}"`,'action="ppaction://hlinkfile"');break;case"openPresentation":n.push(`r:id="${t.addRel(e.path,!0)}"`,'action="ppaction://hlinkpres"');break;default:return""}return`<a:hlinkClick ${n.join(" ")}/>`}function $(e,t,a,n){let l=j(a,n.hyperlinkRels,n.slideCount);return l.length>0?`<p:cNvPr id="${e}" name="${t}">${l}</p:cNvPr>`:`<p:cNvPr id="${e}" name="${t}"/>`}function y(e,t=""){let a=e.anchor??{x:0,y:0,w:0,h:0},n=[];return e.rotationDeg!==void 0&&e.rotationDeg!==0&&n.push(`rot="${Math.round(e.rotationDeg*6e4)}"`),e.flipH&&n.push('flipH="1"'),e.flipV&&n.push('flipV="1"'),`<a:xfrm${n.length>0?` ${n.join(" ")}`:""}><a:off x="${o(a.x)}" y="${o(a.y)}"/><a:ext cx="${Math.max(0,o(a.w))}" cy="${Math.max(0,o(a.h))}"/>${t}</a:xfrm>`}var _="http://schemas.openxmlformats.org/presentationml/2006/ole";function V(e,t){let a=t.mediaRel(e.pictureIndex);if(!a)return"";let n=t.nextId(),l=s(e.name??`Picture ${n}`);return`<p:pic><p:nvPicPr>${$(n,l,e.actionClick,t)}<p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${a.relId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${y(e)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`}function q(e,t){let a=t.oleRel(e.exObjId);if(!a)return V(e,t);let n=t.nextId(),l=s(e.name??`Object ${n}`),r=e.anchor??{x:0,y:0,w:0,h:0},p=Math.max(0,o(r.w)),i=Math.max(0,o(r.h)),d=t.mediaRel(e.pictureIndex),m=d?`<a:blip r:embed="${d.relId}"/>`:"<a:blip/>",u=a.progId?` progId="${s(a.progId)}"`:"",h=a.clsId?` classid="${s(a.clsId)}"`:"",f=`<p:pic><p:nvPicPr><p:cNvPr id="0" name="${l}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill>${m}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${y(e)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`,x=`<p:oleObj showAsIcon="0"${u}${h} r:id="${a.relId}" imgW="${p}" imgH="${i}"><p:embed/>${f}</p:oleObj>`;return`<p:graphicFrame><p:nvGraphicFramePr>${$(n,l,e.actionClick,t)}<p:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${o(r.x)}" y="${o(r.y)}"/><a:ext cx="${p}" cy="${i}"/></p:xfrm><a:graphic><a:graphicData uri="${_}">${x}</a:graphicData></a:graphic></p:graphicFrame>`}function W(e,t){let a=['lang="en-US"'];e.sizePt!==void 0&&a.push(`sz="${Math.round(e.sizePt*100)}"`),e.bold&&a.push('b="1"'),e.italic&&a.push('i="1"'),e.underline&&a.push('u="sng"'),a.push('dirty="0"');let n="";return e.colorRgb!==void 0&&(n+=g(e.colorRgb)),e.fontName!==void 0&&(n+=`<a:latin typeface="${s(e.fontName)}"/>`),n+=j(e.hyperlink,t.hyperlinkRels,t.slideCount),n.length>0?`<a:rPr ${a.join(" ")}>${n}</a:rPr>`:`<a:rPr ${a.join(" ")}/>`}function X(e,t){let a=e.text.split("\v"),n=W(e,t);return a.map(l=>`<a:r>${n}<a:t>${s(l)}</a:t></a:r>`).join("<a:br/>")}function J(e){let t=[];e.indentLevel>0&&t.push(`lvl="${Math.min(e.indentLevel,8)}"`),e.marginLeftEmu!==void 0&&t.push(`marL="${o(e.marginLeftEmu)}"`),e.indentEmu!==void 0&&t.push(`indent="${-Math.abs(o(e.indentEmu))}"`),e.align!==void 0&&t.push(`algn="${e.align}"`);let a="";if(e.hasBullet===!1?a="<a:buNone/>":(e.hasBullet===!0||e.bulletChar!==void 0)&&(e.bulletColorRgb!==void 0&&(a+=`<a:buClr><a:srgbClr val="${e.bulletColorRgb}"/></a:buClr>`),e.bulletFontName!==void 0&&(a+=`<a:buFont typeface="${s(e.bulletFontName)}"/>`),a+=`<a:buChar char="${s(e.bulletChar??"\u2022")}"/>`),t.length===0&&a.length===0)return"";let n=t.length>0?` ${t.join(" ")}`:"";return a.length>0?`<a:pPr${n}>${a}</a:pPr>`:`<a:pPr${n}/>`}function K(e,t){let a=[J(e)];for(let n of e.runs)a.push(X(n,t));return e.runs.length===0&&a.push('<a:endParaRPr lang="en-US"/>'),`<a:p>${a.join("")}</a:p>`}function Q(e,t){let a=e.textType===S.title||e.textType===S.centerTitle?'<a:bodyPr wrap="square" anchor="ctr"><a:normAutofit/></a:bodyPr>':'<a:bodyPr wrap="square"><a:normAutofit/></a:bodyPr>',n=e.paragraphs.map(l=>K(l,t)).join("");return`<p:txBody>${a}<a:lstStyle/>${n}</p:txBody>`}function N(e){return e.fill?e.fill.kind==="solid"?g(e.fill.rgb):e.fill.kind==="gradient"?L(e.fill.stops,e.fill.angleDeg):"<a:noFill/>":""}function D(e){if(!e.line)return"";if(e.line.kind==="noLine")return"<a:ln><a:noFill/></a:ln>";let t=e.line,a=g(t.rgb);return t.dash&&(a+=`<a:prstDash val="${t.dash}"/>`),t.headArrow&&(a+=`<a:headEnd type="${t.headArrow}"/>`),t.tailArrow&&(a+=`<a:tailEnd type="${t.tailArrow}"/>`),`<a:ln w="${Math.max(0,o(t.widthEmu))}">${a}</a:ln>`}function Y(e,t){let a=t.nextId(),n=s(e.name??`Shape ${a}`),l=e.placeholderType?`<p:ph type="${e.placeholderType}"/>`:"",r=`<p:nvSpPr>${$(a,n,e.actionClick,t)}<p:cNvSpPr${e.text&&!e.placeholderType?' txBox="1"':""}/><p:nvPr>${l}</p:nvPr></p:nvSpPr>`,p=`<p:spPr>${y(e)}<a:prstGeom prst="${e.preset}"><a:avLst/></a:prstGeom>${N(e)}${D(e)}</p:spPr>`,i=e.text?Q(e.text,t):'<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody>';return`<p:sp>${r}${p}${i}</p:sp>`}function Z(e,t){let a=t.nextId(),n=s(e.name??`Connector ${a}`),l=`<p:nvCxnSpPr>${$(a,n,e.actionClick,t)}<p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>`,r=`<p:spPr>${y(e)}<a:prstGeom prst="${e.preset}"><a:avLst/></a:prstGeom>${N(e)}${D(e)}</p:spPr>`;return`<p:cxnSp>${l}${r}</p:cxnSp>`}function ee(e,t){let a=t.mediaRel(e.pictureIndex);if(!a)return"";let n=t.nextId(),l=s(e.name??`Picture ${n}`);return`<p:pic><p:nvPicPr>${$(n,l,e.actionClick,t)}<p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${a.relId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${y(e)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`}function te(e,t){let a=t.nextId(),n=e.anchor??e.childRect,l=e.childRect,r=`<a:chOff x="${o(l.x)}" y="${o(l.y)}"/><a:chExt cx="${Math.max(0,o(l.w))}" cy="${Math.max(0,o(l.h))}"/>`;return`<p:grpSp><p:nvGrpSpPr>${$(a,`Group ${a}`,e.actionClick,t)}<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr>${y({...e,anchor:n},r)}</p:grpSpPr>${e.children.map(p=>I(p,t)).join("")}</p:grpSp>`}function I(e,t){return e.kind==="picture"?ee(e,t):e.kind==="ole"?q(e,t):e.kind==="group"?te(e,t):e.isConnector&&!e.text?Z(e,t):Y(e,t)}var E='xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';function ae(e,t,a){let n=[];t.marginLeftEmu!==void 0&&n.push(`marL="${o(t.marginLeftEmu)}"`),t.indentEmu!==void 0&&n.push(`indent="${-Math.abs(o(t.indentEmu))}"`),n.push(`algn="${t.align??"l"}"`);let l="";t.hasBullet===!1?l="<a:buNone/>":(t.hasBullet===!0||t.bulletChar!==void 0)&&(t.bulletFontName!==void 0&&(l+=`<a:buFont typeface="${s(t.bulletFontName)}"/>`),l+=`<a:buChar char="${s(t.bulletChar??"\u2022")}"/>`);let r=Math.round((t.sizePt??a)*100),p=t.bold?' b="1"':"",i=t.colorRgb!==void 0?g(t.colorRgb):'<a:solidFill><a:schemeClr val="tx1"/></a:solidFill>',d=t.fontName!==void 0?`<a:latin typeface="${s(t.fontName)}"/>`:'<a:latin typeface="+mn-lt"/>',m=`<a:defRPr sz="${r}" kern="1200"${p}>${i}${d}</a:defRPr>`;return`<a:${e} ${n.join(" ")}>${l}${m}</a:${e}>`}function w(e,t){let a=[],n=Math.max(1,Math.min(e.length,9));for(let l=0;l<n;l++)a.push(ae(`lvl${l+1}pPr`,e[l]??{},t));return a.join("")}function le(e,t){let a=e.masterBackgroundRgb??P(e.scheme,c.background),n=e.masterShapes.map(l=>I(l,t)).join("");return`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster ${E}>
  <p:cSld>
    <p:bg><p:bgPr>${g(a)}<a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${n}
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst>
    <p:sldLayoutId id="2147483649" r:id="rId1"/>
  </p:sldLayoutIdLst>
  <p:txStyles>
    <p:titleStyle>${w(e.titleStyles,44)}</p:titleStyle>
    <p:bodyStyle>${w(e.bodyStyles,32)}</p:bodyStyle>
    <p:otherStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr></p:otherStyle>
  </p:txStyles>
</p:sldMaster>`}function ne(){return`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout ${E} type="blank" preserve="1">
  <p:cSld name="Blank">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`}function re(e){let t=r=>P(e.scheme,r),a=e.fonts[0]??"Arial",n=e.fonts[0]??"Arial",l=(r,p)=>`<a:${r}><a:srgbClr val="${p}"/></a:${r}>`;return`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Imported PPT Theme">
  <a:themeElements>
    <a:clrScheme name="Imported PPT">
      ${l("dk1",t(c.textAndLines))}
      ${l("lt1",t(c.background))}
      ${l("dk2",t(c.titleText))}
      ${l("lt2",t(c.shadows))}
      ${l("accent1",t(c.fills))}
      ${l("accent2",t(c.accent1))}
      ${l("accent3",t(c.accent2))}
      ${l("accent4",t(c.accent3))}
      ${l("accent5",t(c.accent1))}
      ${l("accent6",t(c.accent2))}
      ${l("hlink",t(c.accent2))}
      ${l("folHlink",t(c.accent3))}
    </a:clrScheme>
    <a:fontScheme name="Imported PPT">
      <a:majorFont><a:latin typeface="${s(a)}"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="${s(n)}"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Imported PPT">
      <a:fillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:fillStyleLst>
      <a:lnStyleLst>
        <a:ln w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
        <a:ln w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
        <a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
      </a:lnStyleLst>
      <a:effectStyleLst>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
      </a:effectStyleLst>
      <a:bgFillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
  <a:objectDefaults/>
  <a:extraClrSchemeLst/>
</a:theme>`}var pe="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject",ie="application/vnd.openxmlformats-officedocument.oleObject";function G(e){let t=[],a=n=>{for(let l of n)l.kind==="ole"?t.push(l.exObjId):l.kind==="group"&&a(l.children)};return a(e.shapes),t}function se(e){let t=new Set;for(let l of e.slides)for(let r of G(l))t.add(r);let a=new Map,n=0;for(let l of t){let r=e.oleEmbeds.get(l);r&&r.data.length>0&&a.set(l,++n)}return a}function oe(e,t,a){for(let[n,l]of a){let r=t.oleEmbeds.get(n);r&&e.file(`ppt/embeddings/oleObject${l}.bin`,r.data)}}function ce(e,t,a,n){let l=new Map;for(let r of G(e)){let p=t.get(r);if(p===void 0||l.has(r))continue;let i=`rId${++a.n}`;l.set(r,i),n.push(`  <Relationship Id="${i}" Type="${pe}" Target="../embeddings/oleObject${p}.bin"/>`)}return l}var me={png:"image/png",jpg:"image/jpeg",bmp:"image/bmp",gif:"image/gif",tiff:"image/tiff",emf:"image/x-emf",wmf:"image/x-wmf",pict:"image/x-pict"};function de(e,t,a){let n=new Set;for(let[i]of t.fileNumbers){let d=e.pictures[i];d&&n.add(d.extension)}let l=[...n].map(i=>`  <Default Extension="${i}" ContentType="${me[i]??"application/octet-stream"}"/>`).join(`
`),r=a?`
  <Default Extension="bin" ContentType="${ie}"/>`:"",p=e.slides.map((i,d)=>`  <Override PartName="/ppt/slides/slide${d+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join(`
`);return`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
${l}${r}
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
${p}
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`}function he(e){let t=e.slides.map((n,l)=>`    <p:sldId id="${256+l}" r:id="rId${3+l}"/>`).join(`
`),a=e.slides.length>0?`  <p:sldIdLst>
${t}
  </p:sldIdLst>
`:"";return`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation ${k}>
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
${a}  <p:sldSz cx="${e.widthEmu}" cy="${e.heightEmu}"/>
  <p:notesSz cx="${e.heightEmu}" cy="${e.widthEmu}"/>
</p:presentation>`}function fe(e){return`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
${e.slides.map((t,a)=>`  <Relationship Id="rId${3+a}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${a+1}.xml"/>`).join(`
`)}
</Relationships>`}var ue="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";function O(e,t){return{addRel(a,n,l=ue){let r=`rId${++t.n}`,p=n?' TargetMode="External"':"";return e.push(`  <Relationship Id="${r}" Type="${l}" Target="${a}"${p}/>`),r}}}function xe(e,t,a,n,l,r){let p=2,i={nextId:()=>p++,mediaRel:f=>{let x=a.get(f);return x?{relId:x}:void 0},oleRel:f=>{let x=n.get(f);if(!x)return;let v=e.oleEmbeds.get(f);return{relId:x,progId:v?.progId,clsId:v?.clsId}},hyperlinkRels:O(l,r),slideCount:e.slides.length},d=t.shapes.map(f=>I(f,i)).join(""),m=t.followMasterBackground?void 0:t.backgroundRgb??e.scheme[c.background],u=m?`<p:bg><p:bgPr>${g(m)}<a:effectLst/></p:bgPr></p:bg>`:"",h=t.followMasterObjects?"":' showMasterSp="0"';return`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld ${k}${h}>
  <p:cSld>
    ${u}
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${d}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`}function M(e){let t=[],a=n=>{for(let l of n)l.kind==="picture"||l.kind==="ole"?t.push(l.pictureIndex):l.kind==="group"&&a(l.children)};return a(e.shapes),t}async function Se(e){let t=new z.default,a={fileNumbers:new Map},n=0;for(let m of e.slides)for(let u of M(m)){let h=e.pictures[u];h&&h.bytes.length>0&&!a.fileNumbers.has(u)&&a.fileNumbers.set(u,++n)}for(let[m,u]of a.fileNumbers){let h=P(e.pictures,m);t.file(`ppt/media/image${u}.${h.extension}`,h.bytes)}let l=se(e);oe(t,e,l),t.file("[Content_Types].xml",de(e,a,l.size>0)),t.file("_rels/.rels",`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`),t.file("ppt/presentation.xml",he(e)),t.file("ppt/_rels/presentation.xml.rels",fe(e));let r=2,p=[],i={nextId:()=>r++,mediaRel:()=>{},oleRel:()=>{},hyperlinkRels:O(p,{n:2}),slideCount:e.slides.length},d=le(e,i);return t.file("ppt/slideMasters/slideMaster1.xml",d),t.file("ppt/slideMasters/_rels/slideMaster1.xml.rels",`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
${p.join(`
`)}
</Relationships>`),t.file("ppt/slideLayouts/slideLayout1.xml",ne()),t.file("ppt/slideLayouts/_rels/slideLayout1.xml.rels",`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`),t.file("ppt/theme/theme1.xml",re(e)),e.slides.forEach((m,u)=>{let h=new Map,f=[],x=1;for(let b of M(m)){let T=a.fileNumbers.get(b);if(T===void 0||h.has(b))continue;let C=`rId${++x}`;h.set(b,C);let B=P(e.pictures,b);f.push(`  <Relationship Id="${C}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${T}.${B.extension}"/>`)}let v={n:x},U=ce(m,l,v,f),A=xe(e,m,h,U,f,v);t.file(`ppt/slides/slide${u+1}.xml`,A),t.file(`ppt/slides/_rels/slide${u+1}.xml.rels`,`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
${f.join(`
`)}
</Relationships>`)}),t.file("docProps/core.xml",`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title></dc:title>
  <dc:creator>pptx-viewer ppt import</dc:creator>
</cp:coreProperties>`),t.file("docProps/app.xml",`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <Application>pptx-viewer ppt import</Application>
  <Slides>${e.slides.length}</Slides>
</Properties>`),t.generateAsync({type:"arraybuffer"})}export{Se as buildPptxPackage};
