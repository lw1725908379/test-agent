/**
 * b09-dev-b09-11：ROW-436 公共频道/单字符/长消息 专属辅助（文本构造与长度观测）。
 *
 * 产品源码（D:\codes\redname @ 47d35716ec，只读）：
 *   - `core/util/chatText.ts:3` `CHAT_TEXT_LIMIT = realmRules.multiplayerDefaults.chatMaxChars`（realm-economy-rules.json chatMaxChars=120）；
 *     `normalizeChatText` 去标签/控制字符/合并空白/trim；`limitChatText` 按 Unicode 码点截断（含增补字符）。
 *   - `ui-components/web/social/social-chat-view/chatInput.ts:29-45,120-185`：`onInput → enforceCodePointLimit → limitByCodePoints(maxCodePoints)`
 *     （maxCodePoints 来自 `data.maxLength = CHAT_TEXT_LIMIT`），`prepareSubmit` 再次 enforce 后提交；无原生 maxlength 属性。
 *   - CSV 0584/0585 明确「不判定未定义的长度阈值」→ 仅记录输入/截断/发送实际值与内容一致性，不硬判 120 这个数字。
 */

/** 按 Unicode 码点计数（与产品 limitByCodePoints / limitChatText 口径一致）。 */
export function codePointLength(text) {
  return [...String(text ?? "")].length;
}

/** 构造 >120 码点的较长文本：前缀含唯一 stamp（保证截断后仍唯一），总码点默认 133。 */
export function buildLongChatText(stamp, { lead = "长消息", fill = "A", totalCodePoints = 133 } = {}) {
  const head = `${lead}${stamp}`;
  const headLen = codePointLength(head);
  return head + String(fill).repeat(Math.max(0, Number(totalCodePoints) - headLen));
}

/** 单字符待测文本（固定 Z，避免与长消息/历史行重名）。 */
export function buildSingleCharText() {
  return "Z";
}

/**
 * 观测输入框与原始文本的码点关系（只读记录；不判阈值）。
 * @param {string} rawText 计划输入的原始文本
 * @param {object} state readOnlineChat 返回的状态（typed 后）
 */
export function observeDraft(rawText, state) {
  const value = String(state?.input?.value ?? "");
  const rawLen = codePointLength(rawText);
  const inputLen = codePointLength(value);
  return {
    rawLen,
    rawChars: String(rawText ?? "").length,
    inputLen,
    inputChars: value.length,
    inputValue: value,
    truncated: inputLen < rawLen,
    maxLengthAttr: state?.input?.maxLengthAttr ?? null,
    equalsRaw: value === rawText,
    nonEmpty: inputLen > 0,
    limitSource: "core/util/chatText.ts CHAT_TEXT_LIMIT = realmRules.multiplayerDefaults.chatMaxChars (120)",
  };
}

export default {
  codePointLength,
  buildLongChatText,
  buildSingleCharText,
  observeDraft,
};
