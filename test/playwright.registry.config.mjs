/**
 * legacy adapter 专用配置：只跑 registry.spec.mjs（动态读取未迁移的 case-packs）。
 *
 * 用法：
 *   npx playwright test --config=playwright.registry.config.mjs
 *   npx playwright test --config=playwright.registry.config.mjs --grep "ROW-057 "
 *
 * 默认跑测（playwright.config.mjs）已 testIgnore 掉 registry，不会带 31 个旧点。
 */
import base from "./playwright.config.mjs";

const cfg = { ...base, testMatch: "registry.spec.mjs", testIgnore: [] };
export default cfg;
