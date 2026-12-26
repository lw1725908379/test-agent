import test from 'node:test';
import assert from 'node:assert/strict';
import { leaveIntroScene } from './scene-leave.mjs';

const seat = (seated, accountMatches = true) => ({ok:true, status:200, data:{
  seated, accountMatches, podId:seated?'pod-1':null, podGeneration:seated?'gen-1':null, scene:seated?'prison':null,
}});
const ack = evicted => ({ok:true, status:200, data:{evicted, mode:evicted?'gamesvr':'not_in_scene',
  podId:'pod-1', generation:'gen-1', realmId:'intro', cycleEpoch:1, scene:'prison'}});

function fakeClock(){let t=0;return {now:()=>t,sleepImpl:async ms=>{t+=ms;}};}

test('leaveIntroScene performs one evict, confirms seat release and shell recovery', async () => {
  const clock=fakeClock(); let evicts=0; let reads=0; let foregroundReads=0; let cleaned=0;
  const result=await leaveIntroScene({
    openid:'mock-openid', now:clock.now, sleepImpl:clock.sleepImpl, pollMs:10,
    readSeat:async()=>seat(++reads<3),
    evict:async args=>{evicts++; assert.equal(args.realmId,'intro'); return ack(true);},
    readForeground:async()=>(++foregroundReads===1?'unity':'shell'),
    cleanup:async()=>{cleaned++;},
  });
  assert.equal(result.ok,true);
  assert.equal(result.status,'left');
  assert.equal(evicts,1);
  assert.equal(result.evictRequests,1);
  assert.equal(result.seatReleased,true);
  assert.equal(result.shellRestored,true);
  assert.equal(cleaned,1);
  assert.equal(result.cleanup.status,'passed');
  assert.equal(JSON.stringify(result).includes('mock-openid'),false);
});

test('leaveIntroScene times out evict, aborts signal and still runs cleanup', async () => {
  let cleaned=0; let signal;
  const result=await leaveIntroScene({
    openid:'mock-openid', evictTimeoutMs:30,
    readSeat:async()=>seat(true),
    evict:args=>{signal=args.signal; return new Promise(()=>{});},
    cleanup:async()=>{cleaned++;},
  });
  assert.equal(result.ok,false);
  assert.equal(result.status,'failed');
  assert.equal(result.reason,'env-block: leave-timeout');
  assert.equal(result.stage,'evict');
  assert.equal(result.evictRequests,1);
  assert.equal(signal.aborted,true);
  assert.equal(cleaned,1);
  assert.equal(result.cleanup.status,'passed');
});

test('leaveIntroScene rejects identity mismatch before any evict', async () => {
  let evicts=0; let cleaned=0;
  const result=await leaveIntroScene({
    openid:'mock-openid',
    readSeat:async()=>seat(true,false),
    evict:async()=>{evicts++;return ack(true);},
    cleanup:async()=>{cleaned++;},
  });
  assert.equal(result.ok,false);
  assert.equal(result.reason,'env-block: leave-identity-mismatch');
  assert.equal(evicts,0);
  assert.equal(result.evictRequests,0);
  assert.equal(cleaned,1);
});

test('leaveIntroScene fails closed when seat release is not confirmed', async () => {
  const clock=fakeClock(); let cleaned=0;
  const result=await leaveIntroScene({
    openid:'mock-openid', now:clock.now, sleepImpl:clock.sleepImpl, pollMs:10, seatTimeoutMs:50,
    readSeat:async()=>seat(true),
    evict:async()=>ack(true),
    cleanup:async()=>{cleaned++;},
  });
  assert.equal(result.ok,false);
  assert.equal(result.reason,'env-block: leave-seat-unconfirmed');
  assert.equal(result.stage,'seat-release');
  assert.equal(result.seatReleased,false);
  assert.equal(result.evictRequests,1);
  assert.equal(cleaned,1);
});

test('leaveIntroScene reports cleanup failure without hiding primary success', async () => {
  const clock=fakeClock(); let reads=0; let fg=0;
  const result=await leaveIntroScene({
    openid:'mock-openid', now:clock.now, sleepImpl:clock.sleepImpl, pollMs:10,
    readSeat:async()=>seat(++reads<2),
    evict:async()=>ack(true),
    readForeground:async()=>(++fg===1?'shell':'shell'),
    cleanup:async()=>{throw new Error('lease-release-failed');},
  });
  assert.equal(result.ok,false);
  assert.equal(result.status,'cleanup-failed');
  assert.equal(result.seatReleased,true);
  assert.equal(result.shellRestored,true);
  assert.equal(result.cleanup.status,'failed');
  assert.equal(result.cleanup.error.message,'lease-release-failed');
});

test('leaveIntroScene records already-unseated without sending evict or re-entering', async () => {
  let evicts=0; let cleaned=0;
  const result=await leaveIntroScene({
    openid:'mock-openid',
    readSeat:async()=>seat(false),
    evict:async()=>{evicts++;return ack(true);},
    cleanup:async()=>{cleaned++;},
  });
  assert.equal(result.ok,true);
  assert.equal(result.status,'not-seated');
  assert.equal(result.evictRequests,0);
  assert.equal(evicts,0);
  assert.equal(result.seatBefore.seated,false);
  assert.equal(cleaned,1);
});
