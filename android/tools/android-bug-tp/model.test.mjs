/** 数据模型测试：验证缺失数值、来源冲突、历史坐标索引与人工覆盖。 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {numberOrNull,parseLocation,taskLocation,indexCatalog,searchCatalog,validateOverride,sourceFingerprint} from './model.mjs';

test('缺失和非法数字不会伪装为零',()=>{for(const v of [null,'','  ','NaN','Infinity','1abc']) assert.equal(numberOrNull(v),null);assert.equal(numberOrNull('0'),0);assert.equal(numberOrNull('-0.15'),-0.15);});
test('现场 URL 和安卓中文逗号坐标完整解析',()=>{assert.deepEqual(parseLocation('https://example.test/game?loc=roam&px=0&py=2&pz=-3'),{loc:'roam',x:0,y:2,z:-3,source:'scene'});assert.deepEqual(parseLocation('迈阿密(roam) | X 0, Y 2, Z -3'),{loc:'roam',x:0,y:2,z:-3,source:'position'});});
test('缺少高度和不同来源冲突需要复核',()=>{assert.equal(taskLocation({scene:'https://example.test/?loc=roam&px=0&pz=1'}).status,'incomplete');assert.equal(taskLocation({scene:'https://example.test/?loc=roam&px=0&py=2&pz=3',position:'迈阿密(roam) · X 0 · Y 2 · Z 4'}).status,'conflict');});
test('人工覆盖缺 Y 拒绝；来源变更更换指纹',()=>{const task={code:'7',scene:'old'};assert.throws(()=>validateOverride({loc:'roam',x:0,y:'',z:1},task));const saved=validateOverride({loc:'roam',x:0,y:0,z:1},task);assert.equal(saved.y,0);assert.notEqual(saved.sourceFingerprint,sourceFingerprint({...task,scene:'new'}));});
test('真实坐标库全表可搜索，保留对象和参考落点的区别',async()=>{const path=process.env.BUG_TP_CATALOG;if(!path)throw new Error('BUG_TP_CATALOG required');const index=indexCatalog(JSON.parse(await fs.readFile(path,'utf8')));assert.equal(index.length,2290);const r=searchCatalog(index,'b07_safe_1');assert.ok(r.total>0);const found=r.items.find(i=>i.objectId==='b07_safe_1');assert.ok(found);assert.equal(found.object.x,234.68);assert.equal(found.reference.x,234.836);assert.equal(found.sheet.startsWith('005_'),true);});
