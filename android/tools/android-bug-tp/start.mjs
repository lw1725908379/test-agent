/** 开发版入口：启动独立本机服务和独立 Edge 应用窗口；不读取或接管已有浏览器。 */
import {spawn} from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createServer} from './server.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const data=process.env.LOCALAPPDATA || process.env.TEMP;
if(!data) throw new Error('找不到用户数据目录');
const home=path.join(data,'RednameAndroidAllTpPreview');
const edgeCandidates=[path.join(process.env['PROGRAMFILES(X86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),path.join(process.env.PROGRAMFILES || '', 'Microsoft/Edge/Application/msedge.exe')];
const edge=edgeCandidates.find(p=>fs.existsSync(p));
if(!edge) throw new Error('未找到 Microsoft Edge，开发版无法打开界面');
const app=await createServer({catalogPath:path.join(root,'../../docs/data/miami-map-coordinates.json'),stateFile:path.join(home,'progress.json')});
const child=spawn(edge,['--app='+app.url,'--user-data-dir='+path.join(home,'coordinate-browser-profile'),'--no-first-run'],{stdio:'ignore',windowsHide:true});
child.once('error',async()=>{await app.close();process.exitCode=1;});
child.once('exit',async()=>{await app.close();});
