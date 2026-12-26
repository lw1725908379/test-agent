/**
 * Purpose: loopback-only HTTP front end for the local Android coordinator.
 * Exposes read-only GET endpoints (health, queue, runs, run detail) and a
 * constrained POST /api/runs that accepts only {platform:'android',
 * action:'preflight-readonly'}; no command lines, credentials, paths or device
 * serials are accepted over HTTP.
 * Layer: runner entry point, invoked as `node runner/server.mjs`. Binds to
 * 127.0.0.1 on RN_ANDROID_RUNNER_PORT (a port number, not a secret). Starts and
 * owns the coordinator's service lease; defers shutdown while a run is active.
 */
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createCoordinator} from './coordinator.mjs';
const androidRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const configured=Number(process.env.RN_ANDROID_RUNNER_PORT||0);
if(!Number.isInteger(configured)||configured<0||configured>65535)throw Error('runner-port-invalid');
const coordinator=createCoordinator({androidRoot});
await coordinator.start();
/**
 * Send one JSON response with cache/no-sniff security headers and a trailing
 * newline. @param res Node ServerResponse, code HTTP status, body JSON value.
 * No return value; the response is ended here.
 */
function send(res,code,body){res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(body)+'\n')}
/**
 * HTTP request dispatcher. Rejects any non-loopback Host or any Origin/
 * Sec-Fetch-Site header (local-only, no browser cross-site calls), then routes
 * GET health/queue/runs/<id> to coordinator reads and POST /api/runs to a
 * schema-checked, <=4096-byte JSON submission. Sends its own error responses
 * and returns after `send`; never mutates the coordinator outside submit().
 */
const server=createServer(async(req,res)=>{
 const host=req.headers.host??'';
 if(!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)||req.headers.origin||req.headers['sec-fetch-site'])return send(res,403,{error:'local-only'});
 let pathname;try{pathname=new URL(req.url,'http://127.0.0.1').pathname}catch{return send(res,400,{error:'invalid-url'})}
 if(req.method==='GET'&&pathname==='/api/health')return send(res,200,coordinator.health());
 if(req.method==='GET'&&pathname==='/api/queue')return send(res,200,coordinator.queue());
 if(req.method==='GET'&&pathname==='/api/runs')return send(res,200,{runs:coordinator.list()});
 const match=/^\/api\/runs\/(android-[a-f0-9-]{36})$/.exec(pathname);
 if(req.method==='GET'&&match){const r=coordinator.get(match[1]);return r?send(res,200,r):send(res,404,{error:'not-found'})}
 if(req.method==='POST'&&pathname==='/api/runs'){
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))return send(res,415,{error:'json-required'});
  let data='',bytes=0;for await(const chunk of req){bytes+=chunk.length;if(bytes>4096)return send(res,413,{error:'request-too-large'});data+=chunk.toString('utf8')}
  let payload;try{payload=JSON.parse(data)}catch{return send(res,400,{error:'invalid-json'})}
  try{return send(res,202,coordinator.submit(payload))}catch(e){return send(res,e.message==='runner-busy'?409:400,{error:e.message==='runner-busy'?'runner-busy':'request-invalid'})}
 }
 return send(res,404,{error:'not-found'});
});
/**
 * Listen-failure handler: release the coordinator's service lease and mark a
 * failed exit. Runs at most once; `error` is not logged verbatim to avoid
 * leaking bind details.
 */
server.once('error',async error=>{await coordinator.close().catch(()=>{});console.error('runner-listen-failed');process.exitCode=1});
/**
 * SIGINT/SIGTERM handler: defer shutdown while a run is active (so an in-flight
 * run is not orphaned), otherwise close the server, release the service lease
 * and exit cleanly. No forced kill of the child process.
 */
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{if(coordinator.health().active){console.error('runner-busy-stop-deferred');return}server.close(async()=>{await coordinator.close().catch(()=>{});process.exitCode=0})});
server.listen(configured,'127.0.0.1',()=>console.log(JSON.stringify({platform:'android',address:'127.0.0.1',port:server.address().port,status:'listening'})));



