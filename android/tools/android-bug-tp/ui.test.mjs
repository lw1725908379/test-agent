/** UI 集成测试使用隔离无头浏览器，不接管真实游戏浏览器或连接手机。 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {createServer} from './server.mjs';
test('列表分类、检索分页、结果互斥和坐标恢复',async()=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'bug-tp-ui-'));
  const app=await createServer({catalogPath:process.env.BUG_TP_CATALOG,stateFile:path.join(temp,'progress.json')});let browser;
  try{
    browser=await chromium.launch({headless:true,executablePath:process.env.BUG_TP_BROWSER||undefined});const page=await browser.newPage();await page.goto(app.url);
    await page.getByText('手机连接：待接入').waitFor();await page.locator('#category option').filter({hasText:'布里克尔电路坊'}).first().waitFor({state:'attached'});
    const sheet=await page.locator('#category option').filter({hasText:'布里克尔电路坊'}).first().getAttribute('value');await page.locator('#category').selectOption(sheet);await page.getByText('共 26 条').waitFor();if(process.env.BUG_TP_SCREENSHOT)await page.screenshot({path:process.env.BUG_TP_SCREENSHOT});
    await page.locator('#query').fill('b07_safe_1');const row=page.locator('#rows tr').filter({hasText:'储物柜'}).first();await row.waitFor();assert.match(await row.innerText(),/234\.836/);assert.doesNotMatch(await row.innerText(),/b07_safe_1/);
    await row.getByRole('checkbox',{name:'储物柜 通过'}).check();await page.getByText('结果已保存到本机。').waitFor();
    const saved=page.waitForResponse(r=>r.url().endsWith('/api/result')&&r.request().method()==='POST');await row.getByRole('checkbox',{name:'储物柜 阻塞'}).check();await saved;assert.equal(await row.getByRole('checkbox',{name:'储物柜 通过'}).isChecked(),false);
    await row.getByText('详情').click();await row.getByLabel('储物柜 X').fill('99');await row.getByRole('button',{name:'保存坐标'}).click();await page.getByText('坐标已保存到本机。').waitFor();
    assert.equal(await row.getByRole('button',{name:'储物柜 TP 待接入'}).isDisabled(),true);
    const downloading=page.waitForEvent('download');await page.getByRole('button',{name:'导出记录'}).click();const download=await downloading;assert.match(download.suggestedFilename(),/迈阿密坐标检查记录/);
    await page.locator('#query').fill('');await page.getByText('共 26 条').waitFor();await page.getByRole('button',{name:'下一页'}).click();await page.locator('#page').getByText(/第 2/).waitFor();
    await page.locator('#query').fill('b07_safe_1');const row2=page.locator('#rows tr').filter({hasText:'储物柜'}).first();await row2.waitFor();assert.equal(await row2.getByRole('checkbox',{name:'储物柜 阻塞'}).isChecked(),true);assert.match(await row2.innerText(),/本地修正：99，0\.19，534\.505/);
    await row2.getByText('详情').click();await row2.getByRole('button',{name:'恢复原始坐标'}).click();await page.getByText('已恢复原始坐标。').waitFor();assert.doesNotMatch(await row2.innerText(),/本地修正/);
  }finally{if(browser)await browser.close();await app.close();await fs.rm(temp,{recursive:true,force:true});}
});
