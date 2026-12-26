/**
 * ROW-012-014 前端展示合同派生（对齐 PC 冒烟业务步骤/截图标签）。
 *
 * Layer: flow helper；只读 result.json 的真实 gates/steps/screenshots，不写设备、不改判定。
 * 由 android/specs/ROW-012-014.spec.mjs 在 finally 中生成 result.frontendDisplay；
 * 由 android/tools/check-frontend-display.mjs 校验合同与真实证据的一致性。
 * 规则见 .codebuddy/skills/rn-android-frontend-display/SKILL.md。
 */
const BUSINESS_STEPS = [
  '剧情前置：重置到起点 + 进入红名号',
  '与烙印经纪人交谈（走位与面向）',
  '餐盘长按踢翻（移动端不适用）',
  '回话（移动端不适用）',
  '快艇码头乘艇离开',
  '到达火烈鸟礁',
];

function requiresSatisfied(requires, gates) {
  if (!requires || typeof requires !== 'object') return true;
  return Object.entries(requires).every(([key, allowed]) => {
    const actual = gates?.[key];
    return Array.isArray(allowed) ? allowed.includes(actual) : actual === allowed;
  });
}

function step(index, name, status, message, evidenceRefs = []) {
  return {index, name, status, durationMs: null, message, evidenceRefs};
}

/**
 * 由合同 + 真实结果生成 PC 同形展示数据。
 * 状态只用 passed/failed/skipped/blocked/not-run；失败/跳过/未执行都带中文原因；
 * PC 专属的餐盘/回话节点按移动端口径显式标 skipped/not-run，不伪造通过。
 * @param {{schemaVersion?:number, steps?:Array, shots?:Array}} contract assert.json.frontendDisplay
 * @param {object} result ROW-012-014 result.json
 * @returns {{schemaVersion:number, steps:Array, shots:Array}}
 */
export function buildFrontendDisplay(contract, result) {
  const gates = result?.gates || {};
  const contractSteps = Array.isArray(contract?.steps) ? contract.steps : [];
  const contractShots = Array.isArray(contract?.shots) ? contract.shots : [];
  const nameOf = (index, fallback) => String(contractSteps[index]?.name || fallback || BUSINESS_STEPS[index] || `步骤 ${index + 1}`);
  const refsOf = (index) => Array.isArray(contractSteps[index]?.evidenceRefs) ? contractSteps[index].evidenceRefs : [];
  const reason = String(result?.reason || '').slice(0, 160);
  const introOk = gates.environment === 'verified' && gates.session === 'verified' && gates.intro === 'verified';
  const step1Status = introOk ? 'passed'
    : (result?.steps?.[0]?.status === 'blocked' ? 'blocked' : 'failed');
  const step1Message = introOk
    ? '重置剧情并进入红名号，Unity 场景就绪已核验'
    : `环境与剧情前置未完成${reason ? `（${reason}）` : ''}`;

  const walkFaceOk = gates.walk === 'verified' && gates.face === 'verified';
  const row012 = gates.row012;
  let step2Status, step2Message;
  if (step1Status !== 'passed') {
    step2Status = 'not-run';
    step2Message = '剧情前置未完成，未执行走位与首次对话';
  } else if (walkFaceOk && row012 === 'passed') {
    step2Status = 'passed';
    step2Message = '走位到烙印经纪人、面向对齐并完成首次交谈，剧情状态已核验';
  } else if (walkFaceOk && row012 === 'dialogue-action-observed') {
    step2Status = 'blocked';
    step2Message = '走位与面向已核验，首次对话界面动作已执行；剧情状态判据无效，不能记通过';
  } else if (walkFaceOk || row012 === 'not-run') {
    step2Status = 'not-run';
    step2Message = '走位/面向或对话前置未满足，本轮未完整执行交谈校验';
  } else {
    step2Status = 'failed';
    step2Message = '走位、面向或首次对话的业务校验未通过';
  }

  const dockAttempted = gates.dock !== 'not-run' || gates.dockFace !== 'not-run' || gates.boat !== 'not-run';
  const boatOk = gates.boat === 'verified' && gates.motel === 'verified';
  let step5Status, step5Message;
  if (boatOk && gates.dock === 'verified' && gates.dockFace === 'verified') {
    step5Status = 'passed';
    step5Message = '步行到快艇码头、面向快艇并乘艇离开，产品状态已核验';
  } else if (dockAttempted) {
    step5Status = 'failed';
    step5Message = '已到快艇码头并面向快艇，点击乘艇离开后未到达火烈鸟礁（业务失败）';
  } else {
    step5Status = 'not-run';
    step5Message = '前置交谈/面向未满足，未执行码头乘艇';
  }

  let step6Status, step6Message;
  if (gates.motel === 'verified') {
    step6Status = 'passed';
    step6Message = '已到达火烈鸟礁，场景就绪与剧情状态已核验';
  } else if (dockAttempted) {
    step6Status = 'failed';
    step6Message = '乘艇后未到达火烈鸟礁：当前状态仍为壳页面或场景未就绪';
  } else {
    step6Status = 'not-run';
    step6Message = '尚未执行乘艇流程，未到达火烈鸟礁';
  }

  const statuses = [step1Status, step2Status, 'skipped', 'not-run', step5Status, step6Status];
  const messages = [step1Message, step2Message,
    '移动端不执行餐盘长按 E；PC 专属业务节点按移动端口径跳过，不等于通过',
    '移动端不执行 PC 回话构造节点；按移动端口径不适用，不记通过',
    step5Message, step6Message];
  const steps = BUSINESS_STEPS.map((fallback, index) => step(
    index + 1, nameOf(index, fallback), statuses[index], messages[index], refsOf(index),
  ));

  const entries = Array.isArray(result?.screenshots?.entries) ? result.screenshots.entries : [];
  const hasFile = (name) => {
    const stem = String(name || '').replace(/\.(?:png|jpe?g|webp)$/i, '');
    return entries.some((entry) => String(entry?.name || '').replace(/\.(?:png|jpe?g|webp)$/i, '') === stem
      && Boolean(entry?.file) && Number(entry?.bytes) > 0);
  };
  const shots = contractShots
    .filter((shot) => shot?.name && shot?.label && requiresSatisfied(shot.requires, gates) && hasFile(shot.name))
    .map((shot) => ({name: String(shot.name), label: String(shot.label), requires: shot.requires || {}}));

  return {schemaVersion: 1, steps, shots};
}

/**
 * Generic contract-driven display builder for RN atomic specs.
 * Contract steps are emitted in contract order; `describe(result)` supplies
 * `{status,message}` per step (statuses restricted to PC business states by
 * the gate). Shots are kept only when their `requires` gates are satisfied
 * AND the screenshot entry exists with a real file; labels come from contract.
 * @param {{steps?:Array,shots?:Array}} contract assert.json.frontendDisplay
 * @param {object} result result.json
 * @param {(result:object)=>Array<{status:string,message:string}>} describe
 */
export function buildContractDisplay(contract, result, describe) {
  const gates = result?.gates || {};
  const contractSteps = Array.isArray(contract?.steps) ? contract.steps : [];
  let described = [];
  try { described = typeof describe === 'function' ? (describe(result) || []) : []; }
  catch { described = []; }
  const steps = contractSteps.map((cstep, index) => {
    const d = described[index] || {};
    const status = ['passed', 'failed', 'skipped', 'blocked', 'not-run'].includes(d.status) ? d.status : 'not-run';
    const message = String(d.message || (status === 'passed' ? '业务校验已通过' : `本步骤未通过（${String(result?.reason || 'unverified')}）`)).slice(0, 480);
    return {
      index: index + 1,
      name: String(cstep?.name || `步骤 ${index + 1}`),
      status,
      durationMs: null,
      message,
      evidenceRefs: Array.isArray(cstep?.evidenceRefs) ? cstep.evidenceRefs : [],
    };
  });
  const entries = Array.isArray(result?.screenshots?.entries) ? result.screenshots.entries : [];
  const hasFile = name => {
    const stem = String(name || '').replace(/\.(?:png|jpe?g|webp)$/i, '');
    return entries.some(entry => String(entry?.name || '').replace(/\.(?:png|jpe?g|webp)$/i, '') === stem
      && Boolean(entry?.file) && Number(entry?.bytes) > 0);
  };
  const shots = (Array.isArray(contract?.shots) ? contract.shots : [])
    .filter(shot => shot?.name && shot?.label && requiresSatisfied(shot.requires, gates) && hasFile(shot.name))
    .map(shot => ({name: String(shot.name), label: String(shot.label), requires: shot.requires || {}}));
  return {schemaVersion: 1, steps, shots};
}

export {requiresSatisfied, BUSINESS_STEPS};
