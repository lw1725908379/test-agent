/**
 * DEV-G2-16 / ROW-266：涂装入口、spark/valkyrie 货源、余额不足/毁车车库。
 * rental/spark 不在 TREE；valkyra 在 TREE（CSV「不在货源」与源码不一致，只记录）。
 * 未实现的车库修理不得写成预期。
 */
export { readTreeVehicle, tryBuyVehicle } from "./g2-dev-g2-15.mjs";

export const TREE_ABSENT = ["rental", "spark", "kestrel"];
export const TREE_PRESENT_CSV_DENIED = ["valkyra"];

export async function treeHas(page, id) {
  const st = await readTreeVehicle(page);
  const researched = (st.tree || []).includes(id);
  return { researched, tree: st.tree, owned: st.owned };
}
