/** 全量坐标列表界面；用户勾选结果时才保存，不读取或操作游戏浏览器。 */
const $=id=>document.getElementById(id);const token=location.hash.slice(1)||sessionStorage.getItem('local-app-token')||'';sessionStorage.setItem('local-app-token',token);history.replaceState(null,'',location.pathname);
const PAGE_SIZE=25;let offset=0,total=0,sequence=0;
/** 调用本机 API；所有错误以中文展示。 */
async function api(url,body){const r=await fetch(url,{method:body?'POST':'GET',headers:{'x-app-token':token,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,cache:'no-store'});const d=await r.json();if(!r.ok)throw new Error(d.error||'请求失败');return d;}
/** 只使用文本节点呈现表格输入，防止外部数据成为 HTML。 */
function text(tag,value){const el=document.createElement(tag);el.textContent=value;return el;}
/** 加载当前页；丢弃过期的搜索响应。 */
async function load(){const seq=++sequence;const params=new URLSearchParams({q:$('query').value,sheet:$('category').value,offset:String(offset)});const data=await api(`/api/catalog?${params}`);if(seq!==sequence)return;total=data.total;$('rows').replaceChildren();for(const item of data.items)renderRow(item);if(!total){const tr=document.createElement('tr'),td=text('td','没有找到符合条件的位置');td.colSpan=4;tr.append(td);$('rows').append(tr);}$('count').textContent=`共 ${total} 条`;$('page').textContent=`第 ${Math.floor(offset/PAGE_SIZE)+1} / ${Math.max(1,Math.ceil(total/PAGE_SIZE))} 页`;$('prev').disabled=offset===0;$('next').disabled=offset+PAGE_SIZE>=total;}
/** 从 Excel 工作表生成中文分类，保留原表顺序。 */
async function loadCategories(){const data=await api('/api/categories');$('map').options[0].textContent=data.map;for(const group of data.groups){const el=document.createElement('optgroup');el.label=group.name;for(const sheet of group.sheets){const option=document.createElement('option');option.value=sheet.id;option.textContent=`${sheet.label}（${sheet.count}）`;el.append(option);}$('category').append(el);}}
/** 渲染原始信息、互斥复选框和此条专属 TP 按钮。 */
function renderRow(item){
  const tr=document.createElement('tr'),target=document.createElement('td'),coords=document.createElement('td'),result=document.createElement('td'),action=document.createElement('td');
  target.append(text('strong',item.title));if(item.description)target.append(text('p',item.description));
  const detail=document.createElement('details'),summary=text('summary','详情'),pre=text('pre',item.columns.map((c,i)=>`${c}：${item.values[i]??''}`).join('\n'));detail.append(summary,pre);target.append(detail);
  const point=item.override??item.reference??item.points.find(p=>[p.x,p.y,p.z].every(Number.isFinite));
  /** 展示单组 XYZ，不将缺失高度写成零。 */
  const showPoint=(label,p)=>{const line=text('div',`${label}：${[p.x,p.y,p.z].map(v=>v??'—').join('，')}`);coords.append(line);};
  if(item.override)showPoint('本地修正',item.override);for(const p of item.points)showPoint(p.label,p);if(!item.override&&!item.points.length)coords.textContent='表中没有完整位置';
  const edit=text('p','修正参考坐标（不会修改原表）：'),fields=document.createElement('div');fields.className='coordinate-edit';
  const inputs={};for(const axis of ['x','y','z']){const input=document.createElement('input');input.placeholder=axis.toUpperCase();input.setAttribute('aria-label',`${item.title} ${axis.toUpperCase()}`);input.value=point?.[axis]??'';fields.append(input);inputs[axis]=input;}
  const save=text('button','保存坐标');save.onclick=async()=>{save.disabled=true;try{await api('/api/coordinate',{key:item.key,...Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.value]))});item.override=Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.value]));coords.replaceChildren();showPoint('本地修正',item.override);for(const p of item.points)showPoint(p.label,p);$('notice').textContent='坐标已保存到本机。';}catch(e){$('notice').textContent=e.message;}finally{save.disabled=false;}};
  const reset=text('button','恢复原始坐标');reset.onclick=async()=>{reset.disabled=true;try{await api('/api/coordinate',{key:item.key,reset:true});item.override=null;coords.replaceChildren();for(const p of item.points)showPoint(p.label,p);if(!item.points.length)coords.textContent='表中没有完整位置';const original=item.reference??item.points.find(p=>[p.x,p.y,p.z].every(Number.isFinite));for(const axis of ['x','y','z'])inputs[axis].value=original?.[axis]??'';$('notice').textContent='已恢复原始坐标。';}catch(e){$('notice').textContent=e.message;}finally{reset.disabled=false;}};fields.append(save,reset);detail.append(edit,fields);
  result.className='result';const boxes=[];
  for(const label of ['阻塞','通过','失败']){const el=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.checked=item.result?.status===label;input.setAttribute('aria-label',`${item.title} ${label}`);boxes.push(input);el.append(input,document.createTextNode(label));result.append(el);
    input.onchange=async()=>{const previous=item.result?.status??'',chosen=input.checked?label:'';for(const b of boxes){b.checked=b===input&&!!chosen;b.disabled=true;}try{await api('/api/result',{key:item.key,result:chosen});item.result=chosen?{status:chosen}:null;$('notice').textContent='结果已保存到本机。';}catch(e){for(const b of boxes)b.checked=b.getAttribute('aria-label')===`${item.title} ${previous}`;$('notice').textContent=e.message;}finally{for(const b of boxes)b.disabled=false;}};
  }
  action.className='action';const button=text('button','TP 待接入');button.disabled=true;button.className='tp';button.setAttribute('aria-label',`${item.title} TP 待接入`);action.append(button);tr.append(target,coords,result,action);$('rows').append(tr);
}
/** 下载本机记录副本；只包含人工结果和坐标，不包含账户或设备信息。 */
async function exportRecords(){const data=await api('/api/export');const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json;charset=utf-8'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='迈阿密坐标检查记录.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);$('notice').textContent=`已导出 ${data.items.length} 条记录。`;}
$('query').oninput=$('category').onchange=()=>{offset=0;load().catch(e=>$('notice').textContent=e.message);};$('prev').onclick=()=>{offset=Math.max(0,offset-PAGE_SIZE);load().catch(e=>$('notice').textContent=e.message);};$('next').onclick=()=>{if(offset+PAGE_SIZE<total){offset+=PAGE_SIZE;load().catch(e=>$('notice').textContent=e.message);}};
$('export').onclick=()=>exportRecords().catch(e=>$('notice').textContent=e.message);
loadCategories().then(load).catch(e=>$('notice').textContent=e.message);
