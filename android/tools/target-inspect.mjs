/**
 * Read-only probe of the Android Hybrid devtools endpoint: opens a temporary
 * adb forward to the content shell, prints package/target metadata as one JSON
 * line on stdout, and removes the forward in finally. Layer: manual diagnostic
 * tool, invoked from the repo root with RN_ANDROID_ADB and RN_ANDROID_SERIAL.
 * I/O side effects are limited to that self-created forward; no device state,
 * session or screenshot is written.
 */
import {execFileSync} from 'node:child_process';
const adb=process.env.RN_ANDROID_ADB, serial=process.env.RN_ANDROID_SERIAL;
// Run one adb command against the configured serial; returns trimmed stdout.
// execFileSync throws on non-zero exit or the 8s timeout, so callers gate on it.
const run=(...a)=>execFileSync(adb,['-s',serial,...a],{encoding:'utf8',timeout:8000}).trim();
let port;
try {
  port=run('forward','tcp:0','localabstract:content_shell_devtools_remote');
  if(!/^\d+$/.test(port)) throw Error('forward');
  const base=`http://127.0.0.1:${port}`;
  // Fetch each devtools endpoint and keep only reported fields; the loopback
  // check parses the URL so a malformed target URL is a false flag, not a throw.
  const [v,p]=await Promise.all(['/json/version','/json/list'].map(async x=>(await fetch(base+x,{signal:AbortSignal.timeout(5000)})).json()));
  console.log(JSON.stringify({packageMatches:v['Android-Package']==='com.lqoasispteltd.redname.hybrid',targets:p.map(x=>({type:x.type,titleIsGame:x.title==='RED NAME',hasWebSocket:!!x.webSocketDebuggerUrl,isLoopback:(()=>{try{return new URL(x.url).hostname==='127.0.0.1'}catch{return false}})()}))}));
} finally {if(port&&/^\d+$/.test(port))run('forward','--remove',`tcp:${port}`)}
