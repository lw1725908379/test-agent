import setup from "./global-setup.mjs";

try {
  await setup();
  console.log("[global-setup] OK");
} catch (error) {
  const detail = String((error && (error.stdout || error.message)) || error).trim().slice(0, 500);
  console.error("[global-setup] FAILED exit=" + (error && error.status ? error.status : 1) + " " + detail);
  process.exit(1);
}
