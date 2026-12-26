/**
 * Android 缺陷现场工具的无副作用数据模型：解析原始现场及检索静态坐标库。
 * 历史参考坐标不是实时站位，所有结果只能供人工选择，不能直接用于传送。
 */
import {createHash} from 'node:crypto';

/** 读取完整且有限的十进制数；空值绝不转换为 0。 */
export function numberOrNull(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return Number.isFinite(n) ? n : null;
}

/** 按现场 URL 或产品上报的 XYZ 文本读取坐标；不将缺失高度补零。 */
export function parseLocation(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const url = new URL(raw.trim());
    const q = url.searchParams;
    const loc = q.get('loc');
    if (!loc && !['px','py','pz'].some(k => q.has(k))) return null;
    return {loc: loc || null, x: numberOrNull(q.get('px')), y: numberOrNull(q.get('py')), z: numberOrNull(q.get('pz')), source:'scene'};
  } catch { /* 非 URL 时继续识别移动端/PC 的坐标文本。 */ }
  const m = raw.match(/\bX\s*[:：]?\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*[,，·]\s*Y\s*[:：]?\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*[,，·]\s*Z\s*[:：]?\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))/i);
  if (!m) return null;
  const place = raw.match(/\(([^()]+)\)/);
  return {loc:place?.[1] ?? null,x:numberOrNull(m[1]),y:numberOrNull(m[2]),z:numberOrNull(m[3]),source:'position'};
}

/** 提取工单原始来源，冲突、缺地图或缺 XYZ 必须由人复核。 */
export function taskLocation(task) {
  const sources = [parseLocation(task?.scene), parseLocation(task?.position)].filter(Boolean);
  if (!sources.length) return {status:'missing',sources};
  const complete = sources.filter(p => p.loc && [p.x,p.y,p.z].every(Number.isFinite));
  if (complete.length !== sources.length) return {status:'incomplete',sources};
  const first = complete[0];
  if (complete.some(p => p.loc !== first.loc || ['x','y','z'].some(k => Math.abs(p[k]-first[k]) > 0.01))) return {status:'conflict',sources};
  return {status:'ready-for-review',sources};
}

/** 用稳定工单标识及原始版本计算覆盖绑定，源变化后必须人工复核。 */
export function sourceFingerprint(task) {
  return createHash('sha256').update(JSON.stringify([task?.code ?? task?.id ?? null, task?.scene ?? '', task?.position ?? '', task?.captureVersion ?? null, task?.version ?? null])).digest('hex');
}

/** 保留原表、列名与 Excel 行号，构建全部源行的可搜索参考索引。 */
export function indexCatalog(catalog) {
  if (!Array.isArray(catalog?.tables)) throw new Error('catalog-invalid');
  return catalog.tables.flatMap(table => (table.rows ?? []).map((row,i) => ({
    key:`${table.sheet}:${table.firstDataRow+i}`,sheet:table.sheet,section:table.section,
    row:table.firstDataRow+i,ordinal:i+1,columns:table.columns,values:row,
    ...(table.section === 'loot-objects' ? {objectId:row[3],object:{x:row[5],y:row[6],z:row[7]},reference:{x:row[8],y:row[9],z:row[10]},floor:row[13]} : {}),
    search:[table.sheet,table.section,...row].join(' ').toLocaleLowerCase(),
  })));
}

/** 以多个关键词匹配全部源行；返回条目数上限防止界面阻塞。 */
export function searchCatalog(index,query,limit=100,offset=0) {
  const words = String(query ?? '').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = index.filter(item => words.every(word => item.search.includes(word)));
  const start=Number.isSafeInteger(offset)&&offset>=0?offset:0;
  return {total:matches.length, items:matches.slice(start,start+Math.min(200,Math.max(1,limit))).map(({search,...item})=>item)};
}

const SECTION_NAMES={
  'buildings-and-yachts':'建筑和游艇','loot-objects':'建筑内物品',
  'security-and-stealth':'安保与藏身','heist-targets':'劫案',
  'economy-and-services':'服务和商店','vehicle-local-reference':'载具参考',
  'vehicles-and-transport':'载具与交通','map-exits':'地图出口','placed-npcs':'固定人物',
};

/** 保留 Excel 原表顺序，以中文分类包装可切换的工作表。 */
export function catalogCategories(catalog) {
  const groups=[];const seen=new Map();
  for(const table of catalog.tables){
    const groupName=SECTION_NAMES[table.section]??'其他位置';let group=groups.find(x=>x.name===groupName);
    if(!group){group={name:groupName,sheets:[]};groups.push(group);}
    let label=table.sheet.replace(/^\d+_/,'').replace(/^\d+(?:\.\d+)*\.?\s*/, '').replace(/^B\d+\s+/,'').replace(/^YACHT_\w+\s+/,'').replace(/（\d+\s*个?）$/,'').trim();
    if(table.section==='placed-npcs')label='固定岗位人物';
    if(table.section==='vehicle-local-reference')label='车辆局部参考';
    label=label||groupName;
    const n=(seen.get(label)??0)+1;seen.set(label,n);
    group.sheets.push({id:table.sheet,label:n===1?label:`${label}（${n}）`,count:table.rows.length});
  }
  return {map:catalog.map?.name??'迈阿密',groups};
}

/** 提取明确标记的坐标，保留点位含义和缺失轴，不推算安全落点。 */
export function catalogSummary(item) {
  const row=item.values, cols=item.columns;
  /** 按指定表头读取 XYZ；没有任何数字时不显示为坐标。 */
  const readPoint=(label,headers)=>{const indices=headers.map(name=>cols.indexOf(name));if(indices.every(i=>i<0))return null;const values=indices.map(i=>i<0?null:numberOrNull(row[i]));return values.some(v=>v!==null)?{label,x:values[0],y:values[1],z:values[2]}:null;};
  const points=[readPoint('参考落点',['落点 X','落点 Y','落点 Z']),readPoint('对象位置',['对象 X','对象 Y','对象 Z']),
    readPoint('建筑中心',['原中心 X','原中心 Y','原中心 Z']),readPoint('表内位置',['X','Y','Z']),
    readPoint('锚点位置',['锚点 X','锚点 Y','锚点 Z']),readPoint('车身中心',['车身中心 X','基准地板 Y','车身中心 Z']),
    readPoint('停机坪',['坪 X','坪 Y','坪 Z']),readPoint('召唤终端',['终端 X','终端 Y','终端 Z'])].filter(Boolean);
  const usableName=['中文名 / 英文或来源名','名称','标签','商户名','房间名','用途','类型'].map(c=>row[cols.indexOf(c)]).find(v=>typeof v==='string'&&v.trim()&&v.trim()!=='—')??(typeof row[0]==='string'&&/[\u4e00-\u9fff]/.test(row[0])?row[0]:null);
  const sheetName=item.sheet.replace(/^\d+_/,'').replace(/^\d+(?:\.\d+)*\.?\s*/,'').replace(/（\d+\s*个?）$/,'').trim();
  const title=String(usableName??`${item.section==='placed-npcs'?'固定岗位人物':sheetName||'地图位置'} ${item.ordinal}`);
  const roomIndex=cols.findIndex(c=>['楼层 / 房间','区域 / 房间','区域'].includes(c));
  const room=roomIndex<0?'':row[roomIndex];
  const description=typeof room==='string'&&room!=='—'?room:'';
  const reference=points.find(p=>p.label==='参考落点'&&[p.x,p.y,p.z].every(Number.isFinite))??null;
  return {title,description,points,reference};
}

/** 严格验证人工覆盖，保留数值零与原始来源版本。 */
export function validateOverride(value,task) {
  if (!value || typeof value !== 'object' || typeof value.loc !== 'string' || !value.loc.trim()) throw new Error('请填写地图');
  const xyz = ['x','y','z'].map(k=>numberOrNull(value[k]));
  if (xyz.some(v=>v===null)) throw new Error('请填写完整、有效的 X、Y、Z；Y 是高度');
  if (xyz.some(v=>Math.abs(v)>100000)) throw new Error('坐标超出允许范围，请检查');
  return {loc:value.loc.trim().slice(0,80),x:xyz[0],y:xyz[1],z:xyz[2],objectId:String(value.objectId ?? '').trim().slice(0,120),note:String(value.note ?? '').slice(0,1000),sourceFingerprint:sourceFingerprint(task)};
}
