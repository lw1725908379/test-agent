/**
 * ROW-168 language-switch walkthrough orchestration. Layer: flows, driven by
 * specs with an injected `provider` (open/read/select/capture/close) and a
 * `record` sink. I/O and side effects are owned by the provider: UI navigation,
 * taps and screenshots. This module only sequences them, validates fresh
 * samples and guarantees a best-effort restore to the original language plus
 * provider.close in `finally`. No product state is mutated directly here.
 * Real-device providers are not available in the current APK.
 */
// ROW-168 orchestration. Providers are injected; no product state is mutated
// directly here. Real-device providers are not available in the current APK.
const languages=Object.freeze(['zh','en','th','id']);
const code = message => new Error(message);
// True only when the sample's selected language and <html lang> agree; zh
// accepts any `zh-*` locale, others match their two-letter prefix.
const matched = (sample,lang) => sample?.selected===lang &&
  (lang==='zh' ? sample?.htmlLang?.startsWith('zh') : sample?.htmlLang?.startsWith(lang));
/**
 * Fail-closed validation of one injected language sample. Checks test env,
 * verified bindings, a strictly increasing fresh `seq`/`sampleAtMs`, a complete
 * zh/en/th/id option set, a matching `<html lang>` and positive text/missing
 * counters. When `binding` is given, also rejects a stale generation or clock.
 * Returns the sample or throws an `oracle-invalid` error; never synthesizes it.
 */
function validateSample(s, binding) {
  if (!s || s.environment!=='test' || s.accountBinding!=='verified' || s.sceneBinding!=='verified' ||
      typeof s.connectionId!=='string' || !s.connectionId || typeof s.sceneId!=='string' || !s.sceneId ||
      !Number.isSafeInteger(s.seq) || s.seq<0 || !Number.isFinite(s.sampleAtMs) ||
      !Array.isArray(s.options) || s.options.length!==languages.length ||
      new Set(s.options).size!==languages.length || languages.some(x=>!s.options.includes(x)) ||
      !languages.includes(s.selected) || typeof s.htmlLang!=='string' || !matched(s,s.selected) ||
      s.freshness!=='verified' || !Number.isSafeInteger(s.textLength) || s.textLength<=0 ||
      !Number.isSafeInteger(s.missingCount) || s.missingCount<0)
    throw code('oracle-invalid: language-sample-incomplete');
  if(binding && (s.connectionId!==binding.connectionId || s.sceneId!==binding.sceneId ||
      s.seq<=binding.seq || s.sampleAtMs<=binding.sampleAtMs)) throw code('oracle-invalid: language-sample-stale');
  return s;
}
/**
 * Copy a validated sample into a report-safe snapshot (selected/htmlLang/
 * textLength/missingCount/options/seq/sampleAtMs). Excludes binding ids and
 * provenance so evidence never leaks account or connection identifiers.
 */
function safeSnapshot(s) {
  return {selected:s.selected,htmlLang:s.htmlLang,textLength:s.textLength,missingCount:s.missingCount,
    options:[...s.options],seq:s.seq,sampleAtMs:s.sampleAtMs};
}

/**
 * Walk through all four languages in order, recording each transition and
 * restoring the original language before closing. Requires a `provider` with
 * open/read/select/capture/close and a `record` sink; each select must return
 * {inputDelivered,released} and each capture {redactionVerified,sameFrameVerified}
 * all true, else fail closed. If the first option is already zh, switch to en
 * first so a real zh transition is counted. `finally` always re-reads current
 * state, restores the true original even after a mid-change failure, and closes
 * the UI; restore/close errors aggregate with the primary error.
 * Returns {status:'executed',switched,coverage,records,verdict:'recorded-only',
 * restored} — verdict is recorded-only, never a product pass. Throws on any
 * validation, touch, screenshot, restore or close failure.
 */
export async function runLanguageWalkthrough({provider,record}) {
  if (!provider || !['open','read','select','capture','close'].every(k=>typeof provider[k]==='function') ||
      typeof record!=='function') throw code('env-block: language-provider-unavailable');
  let original=null,current=null,opened=false,primaryError=null,result;
  try {
    opened=true; // open may change the UI before a provider error is returned
    await provider.open();
    current=validateSample(await provider.read());original=current.selected;
    await record({stage:'before',state:safeSnapshot(current)});
    // A tap on the already-selected first option proves no transition. Put the
    // UI in another language first, then verify the requested zh/en/th/id order.
    if(current.selected===languages[0]) {
      const before=current, alternate=languages[1];
      await record({stage:'prepare-requested',language:alternate,before:safeSnapshot(before)});
      const receipt=await provider.select(alternate);
      if(receipt?.inputDelivered!==true || receipt?.released!==true) throw code('env-block: language-touch-unverified');
      current=validateSample(await provider.read(),before);
      if(!matched(current,alternate)) throw code('language-preparation-mismatch');
      await record({stage:'prepared',language:alternate,before:safeSnapshot(before),after:safeSnapshot(current)});
    }
    const switched=[], records=[];
    for(const language of languages) {
      const before=current;
      await record({stage:'selection-requested',language,before:safeSnapshot(before)});
      const receipt=await provider.select(language);
      if(receipt?.inputDelivered!==true || receipt?.released!==true) throw code('env-block: language-touch-unverified');
      const after=validateSample(await provider.read(),before);
      current=after; // retain actual latest state for a safe restore even on mismatch
      if(!matched(after,language)) throw code('language-selection-mismatch');
      const image=await provider.capture(language);
      if(image?.redactionVerified!==true || image?.sameFrameVerified!==true) throw code('env-block: language-screenshot-unverified');
      switched.push(language);records.push({language,state:safeSnapshot(current)});
      await record({stage:'language',language,before:safeSnapshot(before),after:safeSnapshot(current)});
    }
    result={status:'executed',switched,coverage:records.length,records,verdict:'recorded-only',restored:false};
  } catch(error) {primaryError=error;}
  finally {
    if(opened && original!==null) {
      try {
        if(!current) throw code('env-block: language-restore-unverified');
        // A failed selection can change state despite an error: always re-read
        // before deciding whether restore is unnecessary.
        const observed=validateSample(await provider.read(),current);current=observed;
        if(current.selected!==original) {
          const previous=current, receipt=await provider.select(original);
          if(receipt?.inputDelivered!==true || receipt?.released!==true) throw code('env-block: language-restore-unverified');
          current=validateSample(await provider.read(),previous);
        }
        if(!matched(current,original)) throw code('env-block: language-restore-unverified');
        await record({stage:'restored',state:safeSnapshot(current)});
        if(result)result.restored=true;
      } catch(error) {
        primaryError=primaryError ? new AggregateError([primaryError,error],'env-block: language-restore-unverified') : error;
      }
    }
    if(opened) {
      try {await provider.close();} catch(error) {
        primaryError=primaryError ? new AggregateError([primaryError,error],'env-block: language-close-unverified') : code('env-block: language-close-unverified');
      }
    }
  }
  if(primaryError)throw primaryError;
  return result;
}

export {languages};
