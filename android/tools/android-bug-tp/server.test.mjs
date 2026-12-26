/** 本地 API 集成测试：验证列表分页、占位接口和人工状态持久化。 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createServer} from './server.mjs';

test('列表分页、互斥结果、并发保存与 TP 安全停止',async()=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'bug-tp-api-'));const file=path.join(temp,'progress.json');
  const app=await createServer({catalogPath:process.env.BUG_TP_CATALOG,stateFile:file});const base=app.url.split('#')[0];const headers={'x-app-token':app.token,'content-type':'application/json'};
  /** 调用当前隔离实例。 */
  const call=(route,body,extra={})=>fetch(base+route,{method:body?'POST':'GET',headers:{...headers,...extra},body:body?JSON.stringify(body):undefined});
  try{
    assert.equal((await fetch(base+'api/catalog')).status,403);assert.equal((await call('api/catalog',null,{origin:'https://evil.test'})).status,403);assert.equal((await (await call('api/device')).json()).state,'placeholder');
    const categories=await (await call('api/categories')).json();assert.equal(categories.map,'迈阿密');assert.equal(categories.groups.flatMap(g=>g.sheets).length,69);assert.equal(categories.groups.flatMap(g=>g.sheets).reduce((n,s)=>n+s.count,0),2290);
    const first=await (await call('api/catalog')).json();const next=await (await call('api/catalog?offset=25')).json();assert.equal(first.total,2290);assert.equal(first.items.length,25);assert.notEqual(first.items[0].key,next.items[0].key);
    const sheet=categories.groups.flatMap(g=>g.sheets).find(s=>s.id.startsWith('005_'));const filtered=await (await call(`api/catalog?sheet=${encodeURIComponent(sheet.id)}`)).json();assert.equal(filtered.total,26);assert.ok(filtered.items.every(i=>i.sheet===sheet.id));assert.equal(filtered.items[0].title,'储物柜');assert.equal((await call('api/catalog?sheet=unknown')).status,400);
    const keys=[first.items[0].key,first.items[1].key];
    assert.ok((await Promise.all(keys.map((key,i)=>call('api/result',{key,result:i?'失败':'通过'})))).every(r=>r.ok));
    let state=JSON.parse(await fs.readFile(file,'utf8'));assert.equal(state.coordinateResults[keys[0]].status,'通过');assert.equal(state.coordinateResults[keys[1]].status,'失败');
    assert.equal((await call('api/result',{key:keys[0],result:'不合法'})).status,400);assert.equal((await call('api/result',{key:'unknown',result:'通过'})).status,404);
    assert.equal((await call('api/result',{key:keys[0],result:'阻塞'})).status,200);state=JSON.parse(await fs.readFile(file,'utf8'));assert.equal(state.coordinateResults[keys[0]].status,'阻塞');
    assert.equal((await call('api/coordinate',{key:keys[0],x:'0',y:'',z:'1'})).status,400);assert.equal((await call('api/coordinate',{key:keys[0],x:'0',y:'1.5',z:'-2'})).status,200);
    const withOverride=await (await call('api/catalog')).json();assert.equal(withOverride.items[0].override.x,0);assert.equal(withOverride.items[0].override.y,1.5);assert.ok(withOverride.items[0].values.length>0);
    const exported=await (await call('api/export')).json();assert.equal(exported.items.length,2);assert.equal(exported.items[0].override.x,0);assert.equal(exported.items[0].result.status,'阻塞');
    assert.equal((await call('api/coordinate',{key:keys[0],reset:true})).status,200);const restored=await (await call('api/catalog')).json();assert.equal(restored.items[0].override,null);assert.deepEqual(restored.items[0].points,first.items[0].points);
    const tp=await call('api/tp',{key:keys[0]});assert.equal(tp.status,409);assert.match((await tp.json()).error,/待接入/);assert.equal((await call('api/tp',{key:'unknown'})).status,404);
    const actual=await (await call('api/catalog?q=b07_safe_1')).json();assert.equal(actual.items[0].objectId,'b07_safe_1');assert.equal(actual.items[0].reference.x,234.836);assert.equal(actual.items[0].points.find(p=>p.label==='对象位置').x,234.68);
    const missingHeight=await (await call('api/catalog?sheet='+encodeURIComponent(categories.groups.flatMap(g=>g.sheets).find(s=>s.id.startsWith('067_')).id))).json();assert.equal(missingHeight.items[0].points[0].y,null);
  }finally{await app.close();await fs.rm(temp,{recursive:true,force:true});}
});
