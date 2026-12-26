/**
 * 全量坐标列表本机服务：只监听 loopback，持有随机令牌，保存人工结果。
 * 连接与传送均为占位，不访问 ADB、设备或游戏。
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {indexCatalog,searchCatalog,catalogSummary,catalogCategories,numberOrNull} from './model.mjs';
const dir=path.dirname(fileURLToPath(import.meta.url));

/** 读取本地人工复验状态；不读取任何浏览器配置或游戏会话。 */
async function readState(file) {
  try {const data=JSON.parse(await fs.readFile(file,'utf8'));return data && typeof data==='object'?data:{};}
  catch(e){if(e.code==='ENOENT')return {};throw e;}
}
/** 以同目录临时文件原子更新状态，避免中断时产生半份文件。 */
async function saveState(file,state) {
  await fs.mkdir(path.dirname(file),{recursive:true});const temp=`${file}.${randomBytes(8).toString('hex')}.tmp`;
  await fs.writeFile(temp,JSON.stringify(state,null,2),{mode:0o600});await fs.rename(temp,file);
}
/** 有界读取 JSON，用户内容不作为 shell、路径或外部 URL 使用。 */
async function readBody(req){let body='';for await(const chunk of req){body+=chunk;if(body.length>65536)throw new Error('请求过大');}return JSON.parse(body||'{}');}
/** 启动隔离本机服务，路径可注入，方便数据层离线验证。 */
export async function createServer({catalogPath,stateFile}={}){
  if(!catalogPath||!stateFile)throw new Error('catalog-and-state-path-required');
  const catalog=JSON.parse(await fs.readFile(catalogPath,'utf8'));
  const index=indexCatalog(catalog),byKey=new Map(index.map(item=>[item.key,item])),categories=catalogCategories(catalog);
  const sheets=new Set(catalog.tables.map(t=>t.sheet));
  const token=randomBytes(32).toString('hex');let server,writeQueue=Promise.resolve();
  /** 输出不缓存的 JSON。 */
  const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));};
  /** 校验本机 Host、随机令牌和来源，阻止其它页面跨源调用。 */
  const authorized=req=>{const host=`127.0.0.1:${server.address().port}`;return req.headers.host===host&&req.headers['x-app-token']===token&&(!req.headers.origin||req.headers.origin===`http://${host}`);};
  server=http.createServer(async(req,res)=>{try{
    const host=`127.0.0.1:${server.address().port}`;if(req.headers.host!==host)return json(res,403,{error:'forbidden'});
    const url=new URL(req.url,`http://${host}`);
    if(req.method==='GET'&&['/','/app.js','/style.css'].includes(url.pathname)){
      const name=url.pathname==='/'?'index.html':url.pathname.slice(1);const data=await fs.readFile(path.join(dir,name));
      res.writeHead(200,{'Content-Type':name.endsWith('.html')?'text/html; charset=utf-8':name.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",'X-Content-Type-Options':'nosniff'});return res.end(data);
    }
    if(!authorized(req))return json(res,403,{error:'forbidden'});
    if(req.method==='GET'&&url.pathname==='/api/device')return json(res,200,{state:'placeholder',message:'手机连接功能待接入'});
    if(req.method==='GET'&&url.pathname==='/api/categories')return json(res,200,categories);
    if(req.method==='GET'&&url.pathname==='/api/catalog'){
      const offset=Number(url.searchParams.get('offset')||0),sheet=url.searchParams.get('sheet')||'';
      if(sheet&&!sheets.has(sheet))return json(res,400,{error:'未找到所选分类'});
      const found=searchCatalog(sheet?index.filter(item=>item.sheet===sheet):index,url.searchParams.get('q'),25,offset);const state=await readState(stateFile);
      return json(res,200,{total:found.total,items:found.items.map(item=>({...item,...catalogSummary(item),override:state.coordinateOverrides?.[item.key]??null,result:state.coordinateResults?.[item.key]??null}))});
    }
    if(req.method==='GET'&&url.pathname==='/api/export'){
      const state=await readState(stateFile);
      const items=index.filter(item=>state.coordinateResults?.[item.key]||state.coordinateOverrides?.[item.key]).map(item=>({map:catalog.map?.name??'迈阿密',sheet:item.sheet,row:item.row,name:catalogSummary(item).title,original:catalogSummary(item).points,override:state.coordinateOverrides?.[item.key]??null,result:state.coordinateResults?.[item.key]??null}));
      return json(res,200,{exportedAt:new Date().toISOString(),source:catalog.source?.filename??null,items});
    }
    if(req.method==='POST'&&url.pathname==='/api/coordinate'){
      const body=await readBody(req);if(!byKey.has(body.key))return json(res,404,{error:'未找到这条坐标'});
      const xyz=body.reset===true?null:['x','y','z'].map(k=>numberOrNull(body[k]));
      if(xyz&&xyz.some(v=>v===null||Math.abs(v)>100000))return json(res,400,{error:'请填写完整有效的 XYZ；Y 是高度。'});
      const update=async()=>{const state=await readState(stateFile);state.coordinateOverrides??={};if(xyz)state.coordinateOverrides[body.key]={x:xyz[0],y:xyz[1],z:xyz[2]};else delete state.coordinateOverrides[body.key];await saveState(stateFile,state);};
      const next=writeQueue.then(update);writeQueue=next.catch(()=>{});await next;return json(res,200,{ok:true});
    }
    if(req.method==='POST'&&url.pathname==='/api/result'){
      const body=await readBody(req);if(!byKey.has(body.key))return json(res,404,{error:'未找到这条坐标'});
      if(!['','阻塞','通过','失败'].includes(body.result))return json(res,400,{error:'请选择有效的结果'});
      const update=async()=>{const state=await readState(stateFile);state.coordinateResults??={};if(body.result)state.coordinateResults[body.key]={status:body.result,updatedAt:new Date().toISOString()};else delete state.coordinateResults[body.key];await saveState(stateFile,state);};
      const next=writeQueue.then(update);writeQueue=next.catch(()=>{});await next;return json(res,200,{ok:true});
    }
    if(req.method==='POST'&&url.pathname==='/api/tp'){
      const body=await readBody(req);if(!byKey.has(body.key))return json(res,404,{error:'未找到这条坐标'});
      return json(res,409,{error:'TP 功能待接入，当前仅展示坐标和保存检查结果。'});
    }
    return json(res,404,{error:'not-found'});
  }catch(e){return json(res,400,{error:String(e.message??'请求失败').slice(0,200)});}});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  return {url:`http://127.0.0.1:${server.address().port}/#${token}`,server,token,close:()=>new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()))};
}
