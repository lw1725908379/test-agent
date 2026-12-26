/**
 * page-pick：按**配置的 origin** 选游戏页，避免多环境并存时连错页。
 *
 * 背景（2026-12-11 迁移 rn-test 时踩到）：原来的选择条件 `/rn-test|zaohua\.top\/game/`
 * 同时匹配 `rn-dev-test.zaohua.top` 和 `rn-test.zaohua.top`，`.find()` 取第一个 →
 * 框架会附着到**旧环境页**，表现为「登录成功但 __game 不对/场景不对」。
 *
 * 规则：
 *   1. 优先精确匹配 `origin`（来自 RN_BASE_URL）；
 *   2. 否则取「任意 zaohua 游戏页但排除 rn-dev-test / admin / devcloud」；
 *   3. 再否则返回最后一个可用页（调用方自行判断是否导航）。
 */
export function pickGamePage(pages, origin) {
  const open = (pages ?? []).filter((p) => p && !p.isClosed());
  const games = open.filter((p) => /zaohua\.top\/game/.test(p.url()));
  if (origin) {
    const hit = games.find((p) => p.url().startsWith(origin));
    if (hit) return hit;
  }
  const other = games.filter((p) => !/rn-dev-test\.|rn-admin|devcloud\.woa\.com/.test(p.url()));
  return other[0] ?? games[0] ?? open.at(-1) ?? null;
}
