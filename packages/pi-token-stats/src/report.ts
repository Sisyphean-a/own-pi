import { open } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import { aggregates, validateRange } from "./query.ts";

const json = (value: unknown): string => JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
export async function writeReport(db: DatabaseSync, file: string, warnings: string[], from?: string, to?: string): Promise<void> {
  validateRange(from, to);
  if (!!from !== !!to) throw new Error("请求明细必须同时指定起止日期");
  const handle = await open(file, "w", 0o600);
  try {
    await handle.write(`<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'">
<title>模型 Token 统计</title>
<style>
:root{color-scheme:light;--canvas:#eef2f6;--surface:#fff;--subtle:#f7f9fb;--line:#d9e1eb;--line-soft:#e7ecf2;--ink:#17243a;--muted:#5a6b82;--primary:#3568d4;--warning:#8f5a10;--danger:#bd403b;--control:#5a6b82}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--canvas);color:var(--ink);font:13px/1.6 Inter,"Segoe UI","Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif}
button,input,select{font:inherit;color:inherit}
button,summary{cursor:pointer}
button,input,select{height:36px;border:1px solid var(--control);border-radius:6px;background:var(--surface)}
button{padding:0 12px;white-space:nowrap}
input,select{padding:0 10px;min-width:0}
button:disabled{opacity:.5;cursor:not-allowed}
:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
input[aria-invalid=true]{border-color:var(--danger)}
h1,h2,p,dl,dd{margin:0}
h1{font-size:24px;line-height:32px;font-weight:600}
h2{font-size:13px;line-height:22px;font-weight:600}
.report{height:100dvh;max-width:1600px;margin:0 auto;padding:16px 24px;display:flex;flex-direction:column;gap:12px}
.masthead{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-shrink:0}
.identity{display:flex;align-items:center;gap:12px}
.snapshot{font-size:12px;color:var(--muted);border-left:1px solid var(--line);padding-left:12px;white-space:nowrap}
.meta{font-size:12px;color:var(--muted);text-align:right}
.filters{display:flex;align-items:end;gap:12px;flex-wrap:wrap;flex-shrink:0}
.field{display:flex;flex-direction:column;gap:4px}
.field label{font-size:12px;color:var(--muted);font-weight:500}
.field-model{width:clamp(220px,28vw,360px)}
.field-date{width:160px}
.filter-error{color:var(--danger);flex-basis:100%}
.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border-top:1px solid var(--line);border-bottom:1px solid var(--line);padding:16px 0;flex-shrink:0}
.metric{padding:0 24px;border-left:1px solid var(--line);min-width:0}
.metric:first-child{padding-left:0;border-left:0}
.metric dt{color:var(--muted);margin-bottom:8px}
.metric dd{font-size:32px;line-height:36px;font-weight:600;letter-spacing:-.02em;font-variant-numeric:tabular-nums;white-space:nowrap}
.metric .metric-note{color:var(--muted);font-size:12px;line-height:18px;font-weight:400;letter-spacing:normal;margin-top:6px;min-height:18px;white-space:normal}
.notice{font-size:12px;color:var(--warning);flex-shrink:0}
.notice summary{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-height:28px;display:list-item;align-content:center}
.notice p{max-height:120px;overflow:auto;padding:8px 0;white-space:pre-wrap}
.workspace{min-height:0;flex:1;display:flex;flex-direction:column;background:var(--surface);border:1px solid var(--line);border-radius:10px;overflow:hidden}
.tabs{display:flex;gap:24px;padding:0 20px;border-bottom:1px solid var(--line);background:var(--subtle);flex-shrink:0}
.tab{height:48px;background:transparent;border:0;border-radius:0;padding:0 4px;color:var(--muted);position:relative}
.tab[aria-selected=true]{color:var(--primary);font-weight:600}
.tab[aria-selected=true]::after{content:"";position:absolute;height:2px;background:var(--primary);bottom:0;left:0;right:0}
.view{display:flex;flex-direction:column;min-height:0;flex:1}
.view-heading{display:flex;align-items:center;justify-content:space-between;padding:12px 20px;gap:12px;flex-shrink:0}
.view-heading p{font-size:12px;color:var(--muted)}
.table-scroll{overflow:auto;min-height:0;flex:1;scrollbar-gutter:stable}
table{width:100%;border-collapse:separate;border-spacing:0;font-variant-numeric:tabular-nums;table-layout:fixed}
th,td{text-align:right;padding:6px 16px;line-height:18px;border-bottom:1px solid var(--line-soft);white-space:nowrap;height:44px}
th{position:sticky;top:0;z-index:1;background:var(--subtle);color:var(--muted);font-size:12px;font-weight:500;height:40px}
th:first-child,td:first-child{text-align:left;padding-left:20px}
th:last-child,td:last-child{padding-right:20px}
td:first-child{overflow:hidden;text-overflow:ellipsis;font-weight:500}
.summary-table .model-col{width:28%}.summary-table .requests-col{width:9%}.summary-table .cost-col{width:18%}
.daily-table .name-col,.detail-table .name-col{width:36%}
.cell-note{display:block;color:var(--muted);font-size:12px;font-weight:400;line-height:18px;overflow:hidden;text-overflow:ellipsis}
.cell-note.warning{color:var(--warning)}
.rate-qualifier{display:block;font-size:12px;color:var(--muted);line-height:18px}
tr.has-note td{height:48px}
.empty-cell{text-align:center!important;padding:32px 20px!important;white-space:normal;font-weight:400!important}
.empty-cell strong{display:block;font-size:13px;font-weight:500;margin-bottom:4px}
.empty-cell p{color:var(--muted);margin-bottom:12px}
.empty-cell code{overflow-wrap:anywhere}
.pagination{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:56px;padding:8px 20px;border-top:1px solid var(--line);color:var(--muted);font-size:12px;flex-shrink:0}
.pager{display:flex;align-items:center;gap:12px}.pager button{height:28px;font-size:12px}
.statusbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-shrink:0;font-size:12px;color:var(--muted)}
.statusbar>span{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.notes{flex-shrink:0}
.notes{position:relative}.notes summary{min-height:28px;align-content:center}
.notes-content{position:absolute;bottom:36px;right:0;width:min(560px,calc(100vw - 48px));max-height:60dvh;overflow:auto;background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:20px;box-shadow:0 18px 46px rgba(28,45,72,.16);z-index:3;font-size:13px;color:var(--ink)}
.notes-content p+p{margin-top:12px}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
@media(hover:hover) and (pointer:fine){button:not(:disabled):hover{background:var(--subtle)}tbody tr:hover td{background:var(--subtle)}.tab:hover{color:var(--ink)}}
@media(max-width:1100px){.report{padding:16px;gap:12px}.metric{padding:0 16px}.summary-table{min-width:920px}.daily-table{min-width:760px}.detail-table{min-width:1000px}.meta{max-width:320px}}
@media(max-width:600px){body{font-size:14px}h2,.empty-cell strong{font-size:14px}.notice summary{min-height:44px}.report{padding:16px;gap:12px}.masthead{align-items:flex-start;flex-direction:column;gap:4px}h1{font-size:20px;line-height:28px}.meta{text-align:left;max-width:none}.filters{gap:8px}.field-model{width:100%}.field-date{width:calc(50% - 4px)}.filters button{width:100%}button,input,select{height:44px}.metrics{grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 0;padding:16px 0}.metric{padding:0 16px}.metric:nth-child(3){padding-left:0;border-left:0}.metric dd{font-size:24px;line-height:32px}.metric dt{margin-bottom:4px}.tabs{gap:16px;padding:0 12px}.tab{height:44px;width:auto}.view-heading{padding:8px 12px}.view-heading p{max-width:60%;text-align:right}.pagination{padding:8px 12px;min-height:56px}.pager{gap:8px}.pager button{height:44px}.statusbar{align-items:flex-start}.notes summary{min-height:44px}.report{height:auto;min-height:100dvh}.workspace{flex:none;height:560px}.notes-content{width:calc(100vw - 32px)}}
@media(max-height:700px) and (min-width:601px){.report{height:auto;min-height:100dvh}.workspace{flex:none;height:560px}}
@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto}}
</style></head><body>
<div class="report">
<header class="masthead"><div class="identity"><h1>模型 Token 统计</h1><span class="snapshot">本机快照</span></div><p class="meta" id="meta"></p></header>
<div class="filters" role="group" aria-label="统计范围">
<div class="field field-model"><label for="model">模型</label><select id="model"><option value="">全部模型</option></select></div>
<div class="field field-date"><label for="from">开始日期</label><input type="date" id="from" aria-describedby="filterError"></div>
<div class="field field-date"><label for="to">结束日期</label><input type="date" id="to" aria-describedby="filterError"></div>
<button id="reset">重置筛选</button><p class="filter-error" id="filterError" role="alert" hidden></p>
</div>
<dl class="metrics" aria-label="范围概览">
<div class="metric"><dt>请求记录</dt><dd id="requestTotal">—</dd><dd class="metric-note" id="modelTotal"></dd></div>
<div class="metric"><dt>已知估算 · USD</dt><dd id="costTotal">—</dd><dd class="metric-note" id="costNote"></dd></div>
<div class="metric"><dt>缓存命中率</dt><dd id="rateTotal">—</dd><dd class="metric-note" id="rateNote"></dd></div>
<div class="metric"><dt>输出 Token</dt><dd id="outputTotal">—</dd><dd class="metric-note" id="outputNote"></dd></div>
</dl>
<details class="notice" id="notice" hidden><summary id="warningSummary"></summary><p id="warnings"></p></details>
<section class="workspace" aria-label="用量统计">
<div class="tabs" role="tablist" aria-label="统计视图">
<button class="tab" id="summaryTab" role="tab" aria-selected="true" aria-controls="summaryView">模型用量</button>
<button class="tab" id="dailyTab" role="tab" aria-selected="false" aria-controls="dailyView" tabindex="-1">按日统计</button>
<button class="tab" id="detailsTab" role="tab" aria-selected="false" aria-controls="detailsView" tabindex="-1">请求明细</button>
</div>
<div class="view" id="summaryView" role="tabpanel" aria-labelledby="summaryTab">
<div class="view-heading"><h2>模型用量</h2><p>按请求数排序</p></div>
<div class="table-scroll" tabindex="0" role="region" aria-label="模型用量表格"><table class="summary-table"><colgroup><col class="model-col"><col class="requests-col"><col><col><col><col><col class="cost-col"></colgroup><thead><tr><th scope="col">模型</th><th scope="col">记录数</th><th scope="col">未命中输入</th><th scope="col">缓存命中</th><th scope="col">输出</th><th scope="col">命中率</th><th scope="col">估算 USD / 状态</th></tr></thead><tbody id="summary"></tbody></table></div>
<footer class="pagination"><span id="summaryCount"></span><div class="pager"><button id="summaryPrev">上一页</button><span id="summaryPage"></span><button id="summaryNext">下一页</button></div></footer>
</div>
<div class="view" id="dailyView" role="tabpanel" aria-labelledby="dailyTab" hidden>
<div class="view-heading"><h2>按日统计</h2><p>本机日期 · 最近日期在前</p></div>
<div class="table-scroll" tabindex="0" role="region" aria-label="按日统计表格"><table class="daily-table"><colgroup><col class="name-col"><col><col><col><col></colgroup><thead><tr><th scope="col">日期 / 模型</th><th scope="col">未命中输入</th><th scope="col">缓存命中</th><th scope="col">输出</th><th scope="col">估算 USD</th></tr></thead><tbody id="daily"></tbody></table></div>
<footer class="pagination"><span id="dailyCount"></span><div class="pager"><button id="dailyPrev">上一页</button><span id="dailyPage"></span><button id="dailyNext">下一页</button></div></footer>
</div>
<div class="view" id="detailsView" role="tabpanel" aria-labelledby="detailsTab" hidden>
<div class="view-heading"><h2>请求明细</h2><p id="detailInfo"></p></div>
<div class="table-scroll" tabindex="0" role="region" aria-label="请求明细表格"><table class="detail-table"><colgroup><col class="name-col"><col><col><col><col><col><col></colgroup><thead><tr><th scope="col">时间 / 模型</th><th scope="col">未命中输入</th><th scope="col">缓存命中</th><th scope="col">缓存写入</th><th scope="col">输出</th><th scope="col">耗时 ms</th><th scope="col">估算 USD</th></tr></thead><tbody id="details"></tbody></table></div>
<footer class="pagination"><span id="detailCount"></span><div class="pager"><button id="prev">上一页</button><span id="page"></span><button id="next">下一页</button></div></footer>
</div>
</section>
<footer class="statusbar"><span id="scope" role="status"></span><details class="notes" id="notes"><summary>统计口径与快照说明</summary><div class="notes-content">
<p>官方 API 标准价估算，不是实际扣款或订阅月费；DeepSeek 按官方峰值价估算，不含非高峰/节假日优惠。未知费用未计入已知金额。历史导入按导入时价格估算。</p>
<p>“≥”标记缺项的计数。命中率按 token 加权：命中 ÷（未命中＋命中），缓存写入计入未命中；输入缺项的请求不参与比例，标注“仅已知输入”。无输入时显示“—”。失败/取消未返回用量不当成零消耗。</p>
<p>数据仅来自本机已记录用量。快照不会自动更新；在 Pi 中重新执行 <code>/token html</code>。导出请求明细：<code>/token html YYYY-MM-DD YYYY-MM-DD</code>。</p>
</div></details></footer>
<p id="totals" class="sr-only" aria-live="polite"></p>
<noscript>此离线报表需要 JavaScript 才能筛选和显示统计，请在浏览器中启用 JavaScript 后重新打开。</noscript>
</div>
<script type="application/json" id="data">{"generatedAt":${json(new Date().toISOString())},"rows":${json(aggregates(db, true))},"warnings":${json(warnings)},"range":${json(from && to ? [from, to] : null)},"details":[`);
    if (from && to) {
      let separator = "";
      for (const row of db.prepare("SELECT data FROM records WHERE strftime('%Y-%m-%d',time/1000,'unixepoch','localtime') BETWEEN ? AND ? ORDER BY time,id").iterate(from, to)) {
        await handle.write(separator + json(JSON.parse(String(row.data)))); separator = ",";
      }
    }
    await handle.write(`]}</script><script>
'use strict';
const data=JSON.parse(document.getElementById('data').textContent), $=id=>document.getElementById(id), fmt=n=>n===null?'未知':Number(n).toLocaleString(), money=n=>n===null?'未知':'$'+Number(n).toFixed(6);
const tokens=n=>n===null?'未知':n>=1000000?Number((n/1000000).toFixed(1))+'百万':n>=10000?Number((n/10000).toFixed(1))+'万':fmt(n);
const count=(n,missing,requests)=>missing===requests&&n===0?'未知':(missing?'≥':'')+tokens(n);
const rate=r=>r.cacheInput+r.cacheHit===0?(r.inputUnknown||r.hitUnknown?'未知':'—'):(100*r.cacheHit/(r.cacheInput+r.cacheHit)).toFixed(1)+'%'+(r.inputUnknown||r.hitUnknown?'（仅已知输入）':'');
const keys=['requests','input','hit','output','cost','unpriced','inputUnknown','hitUnknown','outputUnknown','cacheInput','cacheHit','unreported'];
const empty=()=>Object.fromEntries(keys.map(k=>[k,0]));
const cost=r=>money(r.requests&&r.unpriced===r.requests?null:r.cost);
const unknown=r=>[r.unreported?'失败/取消未返回用量 '+fmt(r.unreported)+' 条（费用未知）':'',r.unpriced>r.unreported?fmt(r.unpriced-r.unreported)+' 条费用未知':''].filter(Boolean).join('；')||'—';
const feeNote=r=>[r.unreported?fmt(r.unreported)+' 条缺用量':'',r.unpriced>r.unreported?fmt(r.unpriced-r.unreported)+' 条费用未知':''].filter(Boolean).join(' · ');
$('meta').textContent='生成于 '+new Date(data.generatedAt).toLocaleString()+' · '+Intl.DateTimeFormat().resolvedOptions().timeZone;
$('warnings').textContent=data.warnings.join('\\n');$('notice').hidden=!data.warnings.length;$('warningSummary').textContent='数据提示 · '+data.warnings.map(w=>w.split('（')[0].split('；')[0]).join(' · ');
for(const name of [...new Set(data.rows.map(r=>r.model))].sort()){const option=document.createElement('option');option.value=name;option.textContent=name;$('model').append(option);}
$('detailInfo').textContent=data.range?data.range.join(' 至 '):'当前快照仅含汇总';
let page=0,dailyPage=0,summaryPage=0;
const localDay=t=>{const d=new Date(t);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');};
const selected=(model,day)=>(!$('model').value||model===$('model').value)&&(!$('from').value||day>=$('from').value)&&(!$('to').value||day<=$('to').value);
function fill(id,rows){
 const body=$(id);body.replaceChildren();
 for(const row of rows){const tr=document.createElement('tr');for(const cell of row){const td=document.createElement('td');const value=typeof cell==='object'?cell:{text:cell};td.textContent=String(value.text);td.title=String(value.title||value.text);if(value.note){const note=document.createElement('span');note.className='cell-note'+(value.warning?' warning':'');note.textContent=value.note;td.append(note);tr.className='has-note';}if(String(value.text).includes('（仅已知输入）')){td.textContent='';td.append(String(value.text).split('（')[0]);const note=document.createElement('span');note.className='rate-qualifier';note.textContent='（仅已知输入）';td.append(note);tr.className='has-note';}tr.append(td);}body.append(tr);}
}
function emptyTable(id,columns,title,message,action){
 const tr=document.createElement('tr'),td=document.createElement('td'),heading=document.createElement('strong'),p=document.createElement('p');
 td.colSpan=columns;td.className='empty-cell';heading.textContent=title;p.textContent=message;td.append(heading,p);
 if(action){const button=document.createElement('button');button.textContent='重置筛选';button.onclick=()=>$('reset').onclick();td.append(button);}
 else if(id==='details'&&!data.range){const code=document.createElement('code');code.textContent='/token html YYYY-MM-DD YYYY-MM-DD';td.append(code);}
 else{const button=document.createElement('button');button.textContent='查看生成命令';button.onclick=()=>{$('notes').open=true;$('notes').firstElementChild.focus();};td.append(button);}
 tr.append(td);$(id).append(tr);
}
function pagination(prefix,index,length){
 const pages=Math.max(1,Math.ceil(length/100));$(prefix+'Page').textContent=(index+1)+' / '+pages;$(prefix+'Prev').disabled=index===0;$(prefix+'Next').disabled=index>=pages-1;
 $(prefix+'Prev').title=index===0?'已是第一页':'查看上一页';$(prefix+'Next').title=index>=pages-1?'已是最后一页':'查看下一页';
}
function render(){
 const invalid=!!($('from').value&&$('to').value&&$('from').value>$('to').value);
 $('filterError').hidden=!invalid;$('filterError').textContent=invalid?'结束日期早于开始日期，请调整日期范围。当前保留上次结果。':'';
 for(const id of ['from','to'])$(id).setAttribute('aria-invalid',String(invalid));
 if(invalid)return;
 const rows=data.rows.filter(r=>selected(r.model,r.day)), groups=new Map(),total=empty();
 for(const r of rows){let sum=groups.get(r.model);if(!sum){sum={model:r.model,...empty()};groups.set(r.model,sum);}for(const k of keys){sum[k]+=r[k];total[k]+=r[k];}}
 const list=[...groups.values()].sort((a,b)=>b.requests-a.requests||a.model.localeCompare(b.model));
 summaryPage=Math.min(summaryPage,Math.max(0,Math.ceil(list.length/100)-1));
 fill('summary',list.slice(summaryPage*100,summaryPage*100+100).map(r=>[r.model,fmt(r.requests),count(r.input,r.inputUnknown,r.requests),count(r.hit,r.hitUnknown,r.requests),count(r.output,r.outputUnknown,r.requests),rate(r),{text:cost(r),note:feeNote(r),title:cost(r)+' · '+unknown(r),warning:!!r.unpriced}]));
 $('requestTotal').textContent=fmt(total.requests);$('modelTotal').textContent=fmt(list.length)+' 个模型';
 $('costTotal').textContent=total.requests?(total.unpriced===total.requests?'未知':'$'+total.cost.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})):'—';$('costTotal').title=cost(total);
 $('costNote').textContent=total.unpriced?fmt(total.unpriced)+' 条费用未知，未计入':'官方 API 标准价估算';
 $('rateTotal').textContent=total.requests?rate(total).split('（')[0]:'—';$('rateNote').textContent=total.inputUnknown||total.hitUnknown?'仅已知输入 · Token 加权':'按输入 Token 加权';
 $('outputTotal').textContent=total.requests?count(total.output,total.outputUnknown,total.requests):'—';$('outputNote').textContent=total.outputUnknown?fmt(total.outputUnknown)+' 条输出未知':'含已上报的推理 Token';
 $('totals').textContent=total.requests?'整体命中率 '+rate(total)+' · 已知估算 '+cost(total)+(total.unpriced?' · '+unknown(total):''):'当前范围没有请求记录';
 $('summaryCount').textContent=fmt(list.length)+' 个模型 · '+fmt(total.requests)+' 条记录';pagination('summary',summaryPage,list.length);
 const sorted=rows.slice().reverse();dailyPage=Math.min(dailyPage,Math.max(0,Math.ceil(sorted.length/100)-1));
 fill('daily',sorted.slice(dailyPage*100,dailyPage*100+100).map(r=>[r.day+' / '+r.model,count(r.input,r.inputUnknown,r.requests),count(r.hit,r.hitUnknown,r.requests),count(r.output,r.outputUnknown,r.requests),{text:cost(r),note:feeNote(r),title:cost(r)+' · '+unknown(r),warning:!!r.unpriced}]));
 $('dailyCount').textContent=fmt(sorted.length)+' 条日汇总';pagination('daily',dailyPage,sorted.length);
 const details=data.details.filter(r=>selected(r.model,localDay(r.startedAt??r.recordedAt)));page=Math.min(page,Math.max(0,Math.ceil(details.length/100)-1));
 fill('details',details.slice(page*100,page*100+100).map(r=>[new Date(r.startedAt??r.recordedAt).toLocaleString()+(r.startedAt===null?'（记录时间）':'')+' / '+r.model+(r.historicalEstimate?'（历史估算）':''),r.counts.input===null||r.counts.cacheWrite===null?'未知':tokens(r.counts.input+r.counts.cacheWrite),tokens(r.counts.cacheRead),tokens(r.counts.cacheWrite),tokens(r.counts.output),fmt(r.durationMs),money(r.cost)]));
 $('detailCount').textContent=data.range?fmt(details.length)+' 条请求记录':'未导出请求明细';
 $('page').textContent=(page+1)+' / '+Math.max(1,Math.ceil(details.length/100));$('prev').disabled=page===0;$('next').disabled=page>=Math.ceil(details.length/100)-1;
 $('prev').title=page===0?'已是第一页':'查看上一页';$('next').title=$('next').disabled?'已是最后一页':'查看下一页';
 const filtered=!!($('model').value||$('from').value||$('to').value),emptyTitle=filtered?'当前筛选没有匹配记录':'尚未记录模型用量',emptyMessage=filtered?'调整模型或日期范围后重试。':'使用模型后，在 Pi 中重新生成报表。';
 if(!list.length)emptyTable('summary',7,emptyTitle,emptyMessage,filtered);
 if(!sorted.length)emptyTable('daily',5,emptyTitle,emptyMessage,filtered);
 if(!details.length)emptyTable('details',7,data.range?emptyTitle:'此快照未包含请求明细',data.range?emptyMessage:'在 Pi 中指定起止日期重新导出。',data.range&&filtered);
 $('scope').textContent=($('model').value||'全部模型')+' · '+($('from').value||'最早记录')+' 至 '+($('to').value||'最新记录');$('scope').title=$('scope').textContent;
}
const views=['summary','daily','details'];
function showView(name,focus){for(const id of views){const active=id===name;$(id+'View').hidden=!active;$(id+'Tab').setAttribute('aria-selected',String(active));$(id+'Tab').tabIndex=active?0:-1;}if(focus)$(name+'Tab').focus();}
for(const [index,id] of views.entries()){$(id+'Tab').onclick=()=>showView(id,false);$(id+'Tab').addEventListener('keydown',event=>{let next=index;if(event.key==='ArrowRight')next=(index+1)%views.length;else if(event.key==='ArrowLeft')next=(index+views.length-1)%views.length;else if(event.key==='Home')next=0;else if(event.key==='End')next=views.length-1;else return;event.preventDefault();showView(views[next],true);});}
for(const id of ['model','from','to'])$(id).addEventListener('change',()=>{page=0;dailyPage=0;summaryPage=0;render();});
$('reset').onclick=()=>{for(const id of ['model','from','to'])$(id).value='';page=0;dailyPage=0;summaryPage=0;render();};
$('prev').onclick=()=>{page=Math.max(0,page-1);render();};$('next').onclick=()=>{page++;render();};
$('dailyPrev').onclick=()=>{dailyPage=Math.max(0,dailyPage-1);render();};$('dailyNext').onclick=()=>{dailyPage++;render();};
$('summaryPrev').onclick=()=>{summaryPage=Math.max(0,summaryPage-1);render();};$('summaryNext').onclick=()=>{summaryPage++;render();};
$('notes').addEventListener('keydown',event=>{if(event.key==='Escape'){$('notes').open=false;$('notes').firstElementChild.focus();}});
render();
</script></body></html>`);
  } finally { await handle.close(); }
}
