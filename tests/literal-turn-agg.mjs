// literal-turn-agg.mjs — 本卡逐字写入 lib/pages.js 的片段（propose 落盘，apply 直接取用）
// 用法：apply 把这些片段（JS 三函数/一行 + CSS 六条 + 两处就地属性替换）逐字搬进 lib/pages.js 对应行号；
// 搬完再跑 node --check lib/pages.js 与 node --check 本文件。本文件不参与 npm test，0 壳字节。

export const CSS_TITLE = String.raw`.process-line .activity-title,.thinking summary .activity-title{flex:1 1 auto;min-width:0;white-space:normal;overflow-wrap:anywhere}`
export const CSS_LIVE = String.raw`.thinking[data-live] .activity-title,.process-line[data-live] .activity-title{flex:1 1 auto;min-width:0;white-space:normal;overflow-wrap:anywhere;color:transparent;-webkit-text-fill-color:transparent;background:linear-gradient(90deg,var(--b2) 0%,var(--b2) 40%,color-mix(in srgb,var(--b2) 35%,var(--pa)) 50%,var(--b2) 60%,var(--b2) 100%);background-position:100% 0;background-size:250% 100%;-webkit-background-clip:text;background-clip:text;animation:deepDiveShimmer 1.8s linear infinite}`
export const CSS_CARD = String.raw`.thinking-body .process-line{font-size:13px;line-height:22px}.thinking-body .tool-target{margin-left:6px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.75}`
export const CSS_REDUCED_MOTION_ADD = String.raw`.thinking[data-live] .activity-title,`
// .thinking summary 本身要改 align-items（gate 预审 4b：min-height 34 = 5+24+5，单行视觉不变，只影响多行）
export const CSS_SUMMARY_ALIGN = String.raw`align-items:flex-start`
// .process-line 现规则里把 align-items:center 就地换成这个值（不是整条替换）
export const CSS_PROCESS_LINE_ALIGN = String.raw`align-items:flex-start`

// ---- 数据层（lib/pages.js:1215 尾部）----
export const S1_A = String.raw`let group=[],segment=0,lastText=-1,lastTime=undefined,uw=0,row=null;
const push=block=>{if(!row){row={role:"assistant",turnProcess:true,turnKey:turn.key,segment,blocks:group,streaming:live,_seq:turn._seq};rendered.push(row)}group.push(block)};
const jw=done=>{if(!row)return;row.streaming=done?false:live;row=null;group=[];segment+=1};`

// ---- 数据层（lib/pages.js:1228 循环体）----
export const S1_B = String.raw`for(const node of turn.nodes){const jx=live&&!!node.streaming;const list=node.blocks||[];kz(node._seq,list[0]&&list[0]._time);for(const block of list){if(!block)continue;kz(block._seq,block._time);if(block.kind==="tool"||block.kind==="reasoning"){push(block);continue}if((block.kind==="text"&&block.text)||block.kind==="image"||block.kind==="file"){const message={role:"assistant",streaming:jx,blocks:[block],_seq:node._seq,messageTime:node.messageTime,openKey:turn.key+"#think"+uw++};lastText=rendered.push(message)-1;lastTime=node.messageTime}}}`

// ---- 渲染层（新函数 + turnProcess 分支）----
export function toolTarget(a){let o=a;if(typeof o==='string')try{o=JSON.parse(o)}catch(e){o=null}let v='';if(o&&typeof o==='object')for(const k of ['file_path','path','command','pattern','query','url','description','prompt','name'])if(typeof o[k]==='string'&&o[k]){v=o[k];break}return v.length>64?v.slice(0,64)+'…':v}

// processCardHtml 依赖 L/esc/markdown/processRows/processLineText/toolActivityCategory/activityIcon/activityChevron/turnOpenState，
// 本文件只做语法落盘，不执行；apply 搬进 pages.js 后由既有沙箱测试实跑。
export const S2_CARD_SRC = String.raw`function toolTarget(a){let o=a;if(typeof o==='string')try{o=JSON.parse(o)}catch(e){o=null}let v='';if(o&&typeof o==='object')for(const k of ['file_path','path','command','pattern','query','url','description','prompt','name'])if(typeof o[k]==='string'&&o[k]){v=o[k];break}return v.length>64?v.slice(0,64)+'…':v}`
export const S2_MSG_SRC = String.raw`function processCardHtml(blocks,streaming,openKey){const b=(blocks||[]).filter(Boolean);if(!b.length)return'';const o={verbs:L.stepVerbs||{},done:L.stepDone||{},sep:L.processSep,count:L.toolCount,failedTemplate:L.toolFailedCount},tools=b.filter(x=>x.kind==='tool'),thinks=b.filter(x=>x.kind==='reasoning'),rows=processRows(tools),title=processLineText(rows,o)||L.think,running=tools.some(x=>x.status==='running'),failed=tools.some(x=>x.status==='error'),state=running?'running':failed?'error':'ok',live=streaming&&running;const strip=s=>{const i=s.indexOf('>');return i<0?'':s.slice(i+1,-6)},cells=tools.map(x=>{const h=processLineHtml([{category:toolActivityCategory(x.name),count:1,running:x.status==='running',failed:x.status==='error'}],false),t=toolTarget(x.args);return t?h.replace('</div>','<span class="tool-target">'+esc(t)+'</span></div>'):h}).join('');let sum=strip(processLineHtml(rows,false));if(!sum)sum=activityIcon('tool')+'<span class="activity-title">'+esc(title)+'</span>';sum+=activityChevron();return'<details class="thinking"'+(turnOpenState.get(openKey)===true?' open':'')+' data-open-key="'+esc(openKey||'')+'" data-state="'+state+'"'+(live?' data-live="1"':'')+'><summary>'+sum+'</summary><div class="thinking-body">'+thinks.map(x=>'<div class="markdown'+(streaming?' streaming':'')+'">'+markdown(x.text)+'</div>').join('')+cells+'</div></details>'}`

if (!CSS_TITLE.includes("white-space:normal")) throw new Error("CSS_TITLE 缺折行");
if (!CSS_LIVE.includes(".thinking[data-live] .activity-title,")) throw new Error("CSS_LIVE 缺卡片选择器");
if (S1_B.includes("jw(true)")) throw new Error("S1_B 仍按 text 切段");
if (typeof toolTarget !== "function") throw new Error("toolTarget 缺失");
if (!CSS_TITLE.includes(".thinking summary .activity-title{flex:1 1 auto")) throw new Error("CSS_TITLE 缺 summary 标题折行规则");
if (!CSS_SUMMARY_ALIGN.includes("align-items:flex-start")) throw new Error("CSS_SUMMARY_ALIGN 缺 flex-start");
if (CSS_PROCESS_LINE_ALIGN !== "align-items:flex-start") throw new Error("CSS_PROCESS_LINE_ALIGN 值不对");
