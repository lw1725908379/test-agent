/**
 * Reset only the designated Android account using the existing PC Admin
 * contract, clearing nickname and intro progression. Explicit opt-in required
 * (RN_ANDROID_CONFIRM_CREATION_RESET=1). Layer: one-off tools script that reuses
 * test/flows/admin-api.mjs (PC dependency). Gates on distinct Android/PC
 * accounts, a single authorized device and the Unity activity in foreground;
 * reads .secrets session files (categories only). The only state mutation is
 * the Android account's intro seat via Admin API. Emits one JSON line;
 * exitCode=2 on any gate failure or unexpected reset result.
 */
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {adminLogin,adminMe,adminLocatePlayer,adminGuideReset} from '../../test/flows/admin-api.mjs';

try {
  if(process.env.RN_ANDROID_CONFIRM_CREATION_RESET!=='1') throw Error('explicit-reset-opt-in-required');
  const adb=process.env.RN_ANDROID_ADB, serial=process.env.RN_ANDROID_SERIAL;
  const session=JSON.parse(readFileSync('.secrets/android-test-session.json','utf8'));
  const pc=JSON.parse(readFileSync('test/.session/game-session.json','utf8'));
  if(!adb || !serial || session.origin!=='https://rn-test.zaohua.top' || !session.openid || !pc.openid || session.openid===pc.openid) throw Error('account-gate');
  process.env.RN_ADMIN_BASE='https://rn-admin-test.zaohua.top';
  const devices=execFileSync(adb,['devices'],{encoding:'utf8',timeout:8000}).split(/\r?\n/).filter(x=>/\sdevice$/.test(x));
  if(devices.length!==1 || !devices[0].startsWith(serial+'\t')) throw Error('device-gate');
  const activities=execFileSync(adb,['-s',serial,'shell','dumpsys','activity','activities'],{encoding:'utf8',timeout:8000});
  if(!activities.split('\n').some(x=>x.includes('topResumedActivity') && x.includes('com.lqoasispteltd.redname.hybrid/com.forgeax.packager.chromium.HybridUnityActivity'))) throw Error('unity-foreground-gate');
  const login=await adminLogin({base:'https://rn-admin-test.zaohua.top'});
  if(!login.ok) throw Error('admin-login');
  const me=await adminMe({base:'https://rn-admin-test.zaohua.top'});
  if(!me.ok || !me.data?.effective_permissions?.includes('economy.gm.apply')) throw Error('admin-permission');
  const before=await adminLocatePlayer(session.openid,{realmId:'intro',cycleEpoch:1});
  if(!before.ok || before.data?.seated!==true) throw Error('intro-seat-unverified');
  const reset=await adminGuideReset(session.openid,{mode:'ADMIN_GM_GUIDE_MODE_RESET_PRISON',clearResearchTree:false,realmId:'intro',cycleEpoch:1});
  if(!reset.ok) throw Error('reset-rejected');
  const after=await adminLocatePlayer(session.openid,{realmId:'intro',cycleEpoch:1});
  console.log(JSON.stringify({status:'acknowledged',prisonReset:reset.data?.prison_reset??null,evicted:reset.data?.evicted_from_scene??null,seatAfter:after.ok ? after.data?.seated??null : 'unavailable'}));
  if(reset.data?.prison_reset!==true || !after.ok || after.data?.seated!==false) process.exitCode=2;
} catch(e) { console.log(JSON.stringify({status:'blocked',reason:/^[a-z-]+$/.test(e.message)?e.message:'operation-failed'})); process.exitCode=2; }
