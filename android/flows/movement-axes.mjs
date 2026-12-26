/** Convert a world-space direction into the mobile joystick axes used by QA. */
export function stickVectorTowardWorldDirection({worldX, worldZ, cameraYaw, magnitude = 0.8} = {}) {
  if (![worldX, worldZ, cameraYaw, magnitude].every(Number.isFinite)
      || Math.hypot(worldX, worldZ) < 1e-6 || magnitude <= 0 || magnitude > 1)
    throw new Error('movement-axis-input-invalid');
  const length = Math.hypot(worldX, worldZ);
  const dx = worldX / length, dz = worldZ / length;
  // Product QA diagnostic contract: mx = sin(yaw)*forward - cos(yaw)*right;
  // mz = cos(yaw)*forward + sin(yaw)*right (qaReadonlyDiag.ts:637).
  const forward = dx * Math.sin(cameraYaw) + dz * Math.cos(cameraYaw);
  const right = -dx * Math.cos(cameraYaw) + dz * Math.sin(cameraYaw);
  return {right: right * magnitude, forward: forward * magnitude};
}

/** Resolve a normalized joystick vector that moves away from a world target. */
export function stickVectorAwayFromTarget({player, target, cameraYaw, magnitude = 0.8} = {}) {
  if (![player?.x, player?.z, target?.x, target?.z].every(Number.isFinite))
    throw new Error('movement-axis-position-invalid');
  const worldX = player.x - target.x, worldZ = player.z - target.z;
  const distance = Math.hypot(worldX, worldZ);
  if (distance < 1e-4) throw new Error('movement-axis-radial-direction-invalid');
  return {...stickVectorTowardWorldDirection({worldX, worldZ, cameraYaw, magnitude}), distance};
}
