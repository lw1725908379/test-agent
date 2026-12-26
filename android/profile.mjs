/**
 * Read-only probe of the dedicated Android account's lobby progression (profile + route) from the
 * verified test server. Layer: standalone diagnostic entry; no device, shell or CDP involvement.
 * I/O & side effects: reads the local Android test-session JSON only for origin/token/expiry gates
 *   (credential values are never printed); two authenticated POST reads (`profile.view`, `route.view`)
 *   with fresh `op_id` and 12s timeouts. Emits one JSON status line; exitCode 2 when blocked. No writes.
 */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
try {
  const s = JSON.parse(readFileSync('.secrets/android-test-session.json', 'utf8'));
  if (s.origin !== 'https://rn-test.zaohua.top' || !s.token || s.expires * 1000 <= Date.now()) throw Error('session-gate');
  const r = await fetch(s.origin + '/api/realm/profile.view', {method:'POST', signal:AbortSignal.timeout(12000), headers:{'Content-Type':'application/json',Authorization:`Bearer ${s.token}`,'X-Redname-Client-Version':'0.1.0','X-Redname-Client-Proto':'83','X-Redname-Client-Platform':'web','X-Redname-Client-Channel':'web'},body:JSON.stringify({realm_id:'permanent',cycle_epoch:1,op_id:randomUUID()})});
  const j = await r.json(); const p = j.data;
  if (!r.ok || j.code !== 0 || !p) throw Error('profile-unavailable');
  const routeResponse = await fetch(s.origin + '/api/realm/route.view', {method:'POST', signal:AbortSignal.timeout(12000), headers:{'Content-Type':'application/json',Authorization:`Bearer ${s.token}`,'X-Redname-Client-Version':'0.1.0','X-Redname-Client-Proto':'83','X-Redname-Client-Platform':'web','X-Redname-Client-Channel':'web'},body:JSON.stringify({realm_id:String(p.realm || 'permanent'),cycle_epoch:Number(p.epoch) || 1,op_id:randomUUID()})});
  const route = await routeResponse.json();
  console.log(JSON.stringify({status:'ok',realm:p.realm ?? null,epoch:p.epoch ?? null,prison_cleared:p.prison_cleared ?? null,hasName:!!p.name,aliasLocked:p.alias_locked ?? null,hasSentence:!!p.sentence,guide:p.sys?.guide ?? null,route:{http:routeResponse.status,code:route.code ?? null,status:route.data?.status ?? null,scene:route.data?.scene ?? null}}));
} catch(e) { console.log(JSON.stringify({status:'blocked',reason:e.message})); process.exitCode=2; }
