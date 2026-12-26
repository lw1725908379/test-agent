/**
 * Two-process guardian for the RED NAME shell popup. Layer: daemon/supervisor.
 * Parent owns the lock, state.json, STOP file and worker lifetime; a forked worker
 * connects the shell, verifies identity and runs popup-guard + Unity popup scan.
 * I/O: reads env ADB/serial and account config, writes state under
 * .reports/popup-watchdog, and taps only through explicit allow flags. Stops
 * cooperatively via STOP file or SIGINT/SIGTERM; restart is parent-only.
 */
import {fork} from 'node:child_process';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {acquireLock,atomicJson} from './core.mjs';

const filename=fileURLToPath(import.meta.url);
const dir=fileURLToPath(new URL('../.reports/popup-watchdog/',import.meta.url));
const stopFile=path.join(dir,'STOP');
let stop=false;
// Flip the shared stop flag on SIGINT/SIGTERM; loops below observe it between waits.
for(const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>{stop=true;});

// Worker branch: reconnect the shell and continuously guard popups until told to stop.
if(process.argv.includes('--worker')) {
  // Parent disconnect is a stop signal, so a graceful parent shutdown stops the worker too.
  process.on('disconnect',()=>{stop=true;});
  const {connectShell}=await import('../device/app.mjs');
  const {readAccountConfig,verifyBackend,readIdentity}=await import('../flows/account.mjs');
  const {runPopupGuard}=await import('./popup-guard.mjs');
  const {scanUnityPopup}=await import('./unity-popup.mjs');
  const account=await readAccountConfig();
  const unitySeen={};
  await runPopupGuard({
    stopped:()=>stop,
    scanUnity:()=>scanUnityPopup({adb:process.env.RN_ANDROID_ADB,serial:process.env.RN_ANDROID_SERIAL,seen:unitySeen,
      allowTap:process.env.RN_ANDROID_UNITY_POPUP_TAP==='1'}),
    connect:()=>connectShell({adb:process.env.RN_ANDROID_ADB,serial:process.env.RN_ANDROID_SERIAL}),
    // Fail the worker if backend or identity cannot be verified; popup clicks
    // require an authenticated, bound shell.
    verify:async app=>{
      await verifyBackend(app);
      if((await readIdentity(app,account.openid)).status!=='verified') throw Error('identity-unverified');
    },
    // Send status to the parent over IPC only while the channel is open.
    report:status=>{if(process.connected)process.send(status);},
  });
  process.disconnect?.();
} else {
  // Supervisor branch: keep one worker alive, restart it after a gap, and stop on request.
  if(!process.env.RN_ANDROID_ADB||!process.env.RN_ANDROID_SERIAL) throw Error('adb and serial required');
  const lock=acquireLock(dir);
  // Persist the current supervisor/worker pid and status atomically for operators.
  const state=(status,workerPid=null)=>atomicJson(path.join(dir,'state.json'),{status,pid:process.pid,workerPid,updatedAt:new Date().toISOString()});
  try {
    while(!stop&&!existsSync(stopFile)){
      const child=fork(filename,['--worker'],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
      let ended=false,last=Date.now(),stopAt=0;
      // Track child liveness and its last reported status; the loop uses these to
      // decide when to request a graceful disconnect and when to force-kill.
      child.once('exit',()=>{ended=true;});
      child.once('error',()=>{ended=true;});
      child.on('message',status=>{last=Date.now();state(status,child.pid);});
      state('worker-starting',child.pid);
      while(!ended){
        if(!stopAt&&(stop||existsSync(stopFile)||Date.now()-last>45000)){
          if(existsSync(stopFile))stop=true;
          stopAt=Date.now();
          if(child.connected)child.disconnect();
        }
        if(stopAt&&Date.now()-stopAt>12000)child.kill();
        await delay(500);
      }
      if(!stop){state('worker-restarting');await delay(2000);}
    }
  } finally {try{state('stopped');}finally{lock.release();}}
}
