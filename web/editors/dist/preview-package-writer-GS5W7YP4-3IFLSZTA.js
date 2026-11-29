import{a,b as g,c as L,d as p,e as S}from"./preview-chunk-I4HDUJNW.js";import{a as B}from"./preview-chunk-Z256SH7O.js";import{a as b}from"./preview-chunk-MNBCOU72.js";import{a as c}from"./preview-chunk-KR5AQFFM.js";import{c as I}from"./preview-chunk-OVPG3SGY.js";import{c as A}from"./preview-chunk-EF6V57KT.js";var N=A(B(),1),U="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide";function w(e,t,n){if(!e)return"";let s=[];switch(e.kind){case"url":s.push(`r:id="${t.addRel(e.url,!0)}"`);break;case"slide":{if(e.slideIndex<0||e.slideIndex>=n)return"";let i=t.addRel(`slide${e.slideIndex+1}.xml`,!1,U);s.push(`r:id="${i}"`,'action="ppaction://hlinksldjump"');break}case"firstSlide":s.push('action="ppaction://hlinkshowjump?jump=firstslide"');break;case"lastSlide":s.push('action="ppaction://hlinkshowjump?jump=lastslide"');break;case"prevSlide":s.push('action="ppaction://hlinkshowjump?jump=previousslide"');break;case"nextSlide":s.push('action="ppaction://hlinkshowjump?jump=nextslide"');break;case"endShow":s.push('action="ppaction://hlinkshowjump?jump=endshow"');break;case"lastViewed":s.push('action="ppaction://hlinkshowjump?jump=lastslideviewed"');break;case"customShow":s.push(`action="ppaction://customshow?id=${a(encodeURIComponent(e.name))}"`);break;case"openFile":s.push(`r:id="${t.addRel(e.path,!0)}"`,'action="ppaction://hlinkfile"');break;case"openPresentation":s.push(`r:id="${t.addRel(e.path,!0)}"`,'action="ppaction://hlinkpres"');break;default:return""}return`<a:hlinkClick ${s.join(" ")}/>`}function $(e,t,n,s){let i=w(n,s.hyperlinkRels,s.slideCount);return i.length>0?`<p:cNvPr id="${e}" name="${t}">${i}</p:cNvPr>`:`<p:cNvPr id="${e}" name="${t}"/>`}function y(e,t=""){let n=e.anchor??{x:0,y:0,w:0,h:0},s=[];return e.rotationDeg!==void 0&&e.rotationDeg!==0&&s.push(`rot="${Math.round(e.rotationDeg*6e4)}"`),e.flipH&&s.push('flipH="1"'),e.flipV&&s.push('flipV="1"'),`<a:xfrm${s.length>0?` ${s.join(" ")}`:""}><a:off x="${p(n.x)}" y="${p(n.y)}"/><a:ext cx="${Math.max(0,p(n.w))}" cy="${Math.max(0,p(n.h))}"/>${t}</a:xfrm>`}var H="http://schemas.openxmlformats.org/presentationml/2006/ole";function z(e,t){let n=t.mediaRel(e.pictureIndex);if(!n)return"";let s=t.nextId(),i=a(e.name??`Picture ${s}`);return`<p:pic><p:nvPicPr>${$(s,i,e.actionClick,t)}<p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${n.relId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${y(e)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`}function Y(e,t){let n=t.oleRel(e.exObjId);if(!n)return z(e,t);let s=t.nextId(),i=a(e.name??`Object ${s}`),o=e.anchor??{x:0,y:0,w:0,h:0},r=Math.max(0,p(o.w)),l=Math.max(0,p(o.h)),d=t.mediaRel(e.pictureIndex),m=d?`<a:blip r:embed="${d.relId}"/>`:"<a:blip/>",u=n.progId?` progId="${a(n.progId)}"`:"",f=n.clsId?` classid="${a(n.clsId)}"`:"",h=`<p:pic><p:nvPicPr><p:cNvPr id="0" name="${i}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill>${m}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${y(e)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`,x=`<p:oleObj showAsIcon="0"${u}${f} r:id="${n.relId}" imgW="${r}" imgH="${l}"><p:embed/>${h}</p:oleObj>`;return`<p:graphicFrame><p:nvGraphicFramePr>${$(s,i,e.actionClick,t)}<p:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${p(o.x)}" y="${p(o.y)}"/><a:ext cx="${r}" cy="${l}"/></p:xfrm><a:graphic><a:graphicData uri="${H}">${x}</a:graphicData></a:graphic></p:graphicFrame>`}function V(e,t){let n=['lang="en-US"'];e.sizePt!==void 0&&n.push(`sz="${Math.round(e.sizePt*100)}"`),e.bold&&n.push('b="1"'),e.italic&&n.push('i="1"'),e.underline&&n.push('u="sng"'),n.push('dirty="0"');let s="";return e.colorRgb!==void 0&&(s+=g(e.colorRgb)),e.fontName!==void 0&&(s+=`<a:latin typeface="${a(e.fontName)}"/>`),s+=w(e.hyperlink,t.hyperlinkRels,t.slideCount),s.length>0?`<a:rPr ${n.join(" ")}>${s}</a:rPr>`:`<a:rPr ${n.join(" ")}/>`}function J(e,t){let n=e.text.split("\v"),s=V(e,t);return n.map(i=>`<a:r>${s}<a:t>${a(i)}</a:t></a:r>`).join("<a:br/>")}function q(e){let t=[];e.indentLevel>0&&t.push(`lvl="${Math.min(e.indentLevel,8)}"`),e.marginLeftEmu!==void 0&&t.push(`marL="${p(e.marginLeftEmu)}"`),e.indentEmu!==void 0&&t.push(`indent="${-Math.abs(p(e.indentEmu))}"`),e.align!==void 0&&t.push(`algn="${e.align}"`);let n="";if(e.hasBullet===!1?n="<a:buNone/>":(e.hasBullet===!0||e.bulletChar!==void 0)&&(e.bulletColorRgb!==void 0&&(n+=`<a:buClr><a:srgbClr val="${e.bulletColorRgb}"/></a:buClr>`),e.bulletFontName!==void 0&&(n+=`<a:buFont typeface="${a(e.bulletFontName)}"/>`),n+=`<a:buChar char="${a(e.bulletChar??"\u2022")}"/>`),t.length===0&&n.length===0)return"";let s=t.length>0?` ${t.join(" ")}`:"";return n.length>0?`<a:pPr${s}>${n}</a:pPr>`:`<a:pPr${s}/>`}function K(e,t){let n=[q(e)];for(let s of e.runs)n.push(J(s,t));return e.runs.length===0&&n.push('<a:endParaRPr lang="en-US"/>'),`<a:p>${n.join("")}</a:p>`}function W(e,t){let s=e.textType===I.title||e.textType===I.centerTitle?'<a:bodyPr wrap="square" anchor="ctr"><a:normAutofit/></a:bodyPr>':'<a:bodyPr wrap="square"><a:normAutofit/></a:bodyPr>',i=e.paragraphs.map(o=>K(o,t)).join("");return`<p:txBody>${s}<a:lstStyle/>${i}</p:txBody>`}function E(e){return e.fill?e.fill.kind==="solid"?g(e.fill.rgb):e.fill.kind==="gradient"?L(e.fill.stops,e.fill.angleDeg):"<a:noFill/>":""}function M(e){if(!e.line)return"";if(e.line.kind==="noLine")return"<a:ln><a:noFill/></a:ln>";let t=e.line,n=g(t.rgb);return t.dash&&(n+=`<a:prstDash val="${t.dash}"/>`),t.headArrow&&(n+=`<a:headEnd type="${t.headArrow}"/>`),t.tailArrow&&(n+=`<a:tailEnd type="${t.tailArrow}"/>`),`<a:ln w="${Math.max(0,p(t.widthEmu))}">${n}</a:ln>`}function Z(e,t){let n=t.nextId(),s=a(e.name??`Shape ${n}`),i=e.placeholderType?`<p:ph type="${e.placeholderType}"/>`:"",o=`<p:nvSpPr>${$(n,s,e.actionClick,t)}<p:cNvSpPr${e.text&&!e.placeholderType?' txBox="1"':""}/><p:nvPr>${i}</p:nvPr></p:nvSpPr>`,r=`<p:spPr>${y(e)}<a:prstGeom prst="${e.preset}"><a:avLst/></a:prstGeom>${E(e)}${M(e)}</p:spPr>`,l=e.text?W(e.text,t):'<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody>';return`<p:sp>${o}${r}${l}</p:sp>`}function Q(e,t){let n=t.nextId(),s=a(e.name??`Connector ${n}`),i=`<p:nvCxnSpPr>${$(n,s,e.actionClick,t)}<p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>`,o=`<p:spPr>${y(e)}<a:prstGeom prst="${e.preset}"><a:avLst/></a:prstGeom>${E(e)}${M(e)}</p:spPr>`;return`<p:cxnSp>${i}${o}</p:cxnSp>`}function ee(e,t){let n=t.mediaRel(e.pictureIndex);if(!n)return"";let s=t.nextId(),i=a(e.name??`Picture ${s}`);return`<p:pic><p:nvPicPr>${$(s,i,e.actionClick,t)}<p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${n.relId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${y(e)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`}function te(e,t){let n=t.nextId(),s=e.anchor??e.childRect,i=e.childRect,o=`<a:chOff x="${p(i.x)}" y="${p(i.y)}"/><a:chExt cx="${Math.max(0,p(i.w))}" cy="${Math.max(0,p(i.h))}"/>`;return`<p:grpSp><p:nvGrpSpPr>${$(n,`Group ${n}`,e.actionClick,t)}<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr>${y({...e,anchor:s},o)}</p:grpSpPr>${e.children.map(r=>T(r,t)).join("")}</p:grpSp>`}function T(e,t){return e.kind==="picture"?ee(e,t):e.kind==="ole"?Y(e,t):e.kind==="group"?te(e,t):e.isConnector&&!e.text?Q(e,t):Z(e,t)}var j='xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';function ne(e,t,n){let s=[];t.marginLeftEmu!==void 0&&s.push(`marL="${p(t.marginLeftEmu)}"`),t.indentEmu!==void 0&&s.push(`indent="${-Math.abs(p(t.indentEmu))}"`),s.push(`algn="${t.align??"l"}"`);let i="";t.hasBullet===!1?i="<a:buNone/>":(t.hasBullet===!0||t.bulletChar!==void 0)&&(t.bulletFontName!==void 0&&(i+=`<a:buFont typeface="${a(t.bulletFontName)}"/>`),i+=`<a:buChar char="${a(t.bulletChar??"\u2022")}"/>`);let o=Math.round((t.sizePt??n)*100),r=t.bold?' b="1"':"",l=t.colorRgb!==void 0?g(t.colorRgb):'<a:solidFill><a:schemeClr val="tx1"/></a:solidFill>',d=t.fontName!==void 0?`<a:latin typeface="${a(t.fontName)}"/>`:'<a:latin typeface="+mn-lt"/>',m=`<a:defRPr sz="${o}" kern="1200"${r}>${l}${d}</a:defRPr>`;return`<a:${e} ${s.join(" ")}>${i}${m}</a:${e}>`}function F(e,t){let n=[],s=Math.max(1,Math.min(e.length,9));for(let i=0;i<s;i++)n.push(ne(`lvl${i+1}pPr`,e[i]??{},t));return n.join("")}function se(e,t){let n=e.masterBackgroundRgb??b(e.scheme,c.background),s=e.masterShapes.map(i=>T(i,t)).join("");return`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster ${j}>
  <p:cSld>
    <p:bg><p:bgPr>${g(n)}<a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${s}
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst>
    <p:sldLayoutId id="2147483649" r:id="rId1"/>
  </p:sldLayoutIdLst>
  <p:txStyles>
    <p:titleStyle>${F(e.titleStyles,44)}</p:titleStyle>
    <p:bodyStyle>${F(e.bodyStyles,32)}</p:bodyStyle>
    <p:otherStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr></p:otherStyle>
  </p:txStyles>
</p:sldMaster>`}function ie(){return`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout ${j} type="blank" preserve="1">
  <p:cSld name="Blank">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`}function oe(e){let t=o=>b(e.scheme,o),n=e.fonts[0]??"Arial",s=e.fonts[0]??"Arial",i=(o,r)=>`<a:${o}><a:srgbClr val="${r}"/></a:${o}>`;return`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Imported PPT Theme">
  <a:themeElements>
    <a:clrScheme name="Imported PPT">
      ${i("dk1",t(c.textAndLines))}
      ${i("lt1",t(c.background))}
      ${i("dk2",t(c.titleText))}
      ${i("lt2",t(c.shadows))}
      ${i("accent1",t(c.fills))}
      ${i("accent2",t(c.accent1))}
      ${i("accent3",t(c.accent2))}
      ${i("accent4",t(c.accent3))}
      ${i("accent5",t(c.accent1))}
      ${i("accent6",t(c.accent2))}
      ${i("hlink",t(c.accent2))}
      ${i("folHlink",t(c.accent3))}
    </a:clrScheme>
    <a:fontScheme name="Imported PPT">
      <a:majorFont><a:latin typeface="${a(n)}"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="${a(s)}"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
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
</a:theme>`}var re="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject",le="application/vnd.openxmlformats-officedocument.oleObject";function O(e){let t=[],n=s=>{for(let i of s)i.kind==="ole"?t.push(i.exObjId):i.kind==="group"&&n(i.children)};return n(e.shapes),t}function ae(e){let t=new Set;for(let i of e.slides)for(let o of O(i))t.add(o);let n=new Map,s=0;for(let i of t){let o=e.oleEmbeds.get(i);o&&o.data.length>0&&n.set(i,++s)}return n}function pe(e,t,n){for(let[s,i]of n){let o=t.oleEmbeds.get(s);o&&e.file(`ppt/embeddings/oleObject${i}.bin`,o.data)}}function ce(e,t,n,s){let i=new Map;for(let o of O(e)){let r=t.get(o);if(r===void 0||i.has(o))continue;let l=`rId${++n.n}`;i.set(o,l),s.push(`  <Relationship Id="${l}" Type="${re}" Target="../embeddings/oleObject${r}.bin"/>`)}return i}var me={png:"image/png",jpg:"image/jpeg",bmp:"image/bmp",gif:"image/gif",tiff:"image/tiff",emf:"image/x-emf",wmf:"image/x-wmf",pict:"image/x-pict"};function de(e,t,n){let s=new Set;for(let[l]of t.fileNumbers){let d=e.pictures[l];d&&s.add(d.extension)}let i=[...s].map(l=>`  <Default Extension="${l}" ContentType="${me[l]??"application/octet-stream"}"/>`).join(`
`),o=n?`
  <Default Extension="bin" ContentType="${le}"/>`:"",r=e.slides.map((l,d)=>`  <Override PartName="/ppt/slides/slide${d+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join(`
`);return`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
${i}${o}
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
${r}
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`}function fe(e){let t=e.slides.map((s,i)=>`    <p:sldId id="${256+i}" r:id="rId${3+i}"/>`).join(`
`),n=e.slides.length>0?`  <p:sldIdLst>
${t}
  </p:sldIdLst>
`:"";return`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation ${S}>
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
${n}  <p:sldSz cx="${e.widthEmu}" cy="${e.heightEmu}"/>
  <p:notesSz cx="${e.heightEmu}" cy="${e.widthEmu}"/>
</p:presentation>`}function he(e){return`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
${e.slides.map((n,s)=>`  <Relationship Id="rId${3+s}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${s+1}.xml"/>`).join(`
`)}
</Relationships>`}var ue="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";function D(e,t){return{addRel(n,s,i=ue){let o=`rId${++t.n}`,r=s?' TargetMode="External"':"";return e.push(`  <Relationship Id="${o}" Type="${i}" Target="${n}"${r}/>`),o}}}function xe(e,t,n,s,i,o){let r=2,l={nextId:()=>r++,mediaRel:h=>{let x=n.get(h);return x?{relId:x}:void 0},oleRel:h=>{let x=s.get(h);if(!x)return;let P=e.oleEmbeds.get(h);return{relId:x,progId:P?.progId,clsId:P?.clsId}},hyperlinkRels:D(i,o),slideCount:e.slides.length},d=t.shapes.map(h=>T(h,l)).join(""),m=t.followMasterBackground?void 0:t.backgroundRgb??e.scheme[c.background],u=m?`<p:bg><p:bgPr>${g(m)}<a:effectLst/></p:bgPr></p:bg>`:"",f=t.followMasterObjects?"":' showMasterSp="0"';return`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld ${S}${f}>
  <p:cSld>
    ${u}
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${d}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`}function k(e){let t=[],n=s=>{for(let i of s)i.kind==="picture"||i.kind==="ole"?t.push(i.pictureIndex):i.kind==="group"&&n(i.children)};return n(e.shapes),t}async function be(e){let t=new N.default,n={fileNumbers:new Map},s=0;for(let m of e.slides)for(let u of k(m)){let f=e.pictures[u];f&&f.bytes.length>0&&!n.fileNumbers.has(u)&&n.fileNumbers.set(u,++s)}for(let[m,u]of n.fileNumbers){let f=b(e.pictures,m);t.file(`ppt/media/image${u}.${f.extension}`,f.bytes)}let i=ae(e);pe(t,e,i),t.file("[Content_Types].xml",de(e,n,i.size>0)),t.file("_rels/.rels",`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`),t.file("ppt/presentation.xml",fe(e)),t.file("ppt/_rels/presentation.xml.rels",he(e));let o=2,r=[],l={nextId:()=>o++,mediaRel:()=>{},oleRel:()=>{},hyperlinkRels:D(r,{n:2}),slideCount:e.slides.length},d=se(e,l);return t.file("ppt/slideMasters/slideMaster1.xml",d),t.file("ppt/slideMasters/_rels/slideMaster1.xml.rels",`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
${r.join(`
`)}
</Relationships>`),t.file("ppt/slideLayouts/slideLayout1.xml",ie()),t.file("ppt/slideLayouts/_rels/slideLayout1.xml.rels",`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`),t.file("ppt/theme/theme1.xml",oe(e)),e.slides.forEach((m,u)=>{let f=new Map,h=[],x=1;for(let v of k(m)){let C=n.fileNumbers.get(v);if(C===void 0||f.has(v))continue;let R=`rId${++x}`;f.set(v,R);let _=b(e.pictures,v);h.push(`  <Relationship Id="${R}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${C}.${_.extension}"/>`)}let P={n:x},X=ce(m,i,P,h),G=xe(e,m,f,X,h,P);t.file(`ppt/slides/slide${u+1}.xml`,G),t.file(`ppt/slides/_rels/slide${u+1}.xml.rels`,`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
${h.join(`
`)}
</Relationships>`)}),t.file("docProps/core.xml",`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title></dc:title>
  <dc:creator>pptx-viewer ppt import</dc:creator>
</cp:coreProperties>`),t.file("docProps/app.xml",`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <Application>pptx-viewer ppt import</Application>
  <Slides>${e.slides.length}</Slides>
</Properties>`),t.generateAsync({type:"arraybuffer"})}export{be as buildPptxPackage};
