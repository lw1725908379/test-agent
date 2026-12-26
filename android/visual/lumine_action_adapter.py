"""Fail-closed, offline translation of a tiny Lumine2 action subset.

This module does not acquire images, contact a model, or inject input. It uses
the upstream PC parser only to decode protocol syntax. The physical meaning of
WASD on the phone requires a separately verified, current calibration.
"""

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import math
import re

_ROOT = Path(__file__).resolve().parents[2]
_PARSER = _ROOT / "lumine2/client/lumine2_client/model/action_protocol.py"
_SPEC = spec_from_file_location("rn_lumine2_action_protocol", _PARSER)
_MODULE = module_from_spec(_SPEC)
_SPEC.loader.exec_module(_MODULE)

_ID = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
_AXES = {"w": (0, 1), "s": (0, -1), "a": (-1, 0), "d": (1, 0)}


class LumineActionAdapter:
    """One frame, one response. Instances must never be reused across frames."""

    def __init__(self, *, frame_id, scene_id, frame_ms, expires_ms=1500):
        """Bind this one-shot instance to a single frame and scene context.

        ``frame_ms`` is the frame's monotonic timestamp in milliseconds;
        ``expires_ms`` is the accepted age window in milliseconds (1..3000, default
        1500). ``frame_id`` and ``scene_id`` must match ``[A-Za-z0-9_-]{1,80}``.
        Raises ``ValueError`` on any invalid argument; otherwise marks the instance
        unused. Performs no I/O and touches no product state.
        """
        if not isinstance(frame_id, str) or not _ID.fullmatch(frame_id):
            raise ValueError("invalid-frame-id")
        if not isinstance(scene_id, str) or not _ID.fullmatch(scene_id):
            raise ValueError("invalid-scene-id")
        if not isinstance(frame_ms, (int, float)) or not math.isfinite(frame_ms):
            raise ValueError("invalid-frame-time")
        if not isinstance(expires_ms, int) or not 1 <= expires_ms <= 3000:
            raise ValueError("invalid-expiry")
        self.frame_id = frame_id
        self.scene_id = scene_id
        self.frame_ms = frame_ms
        self.expires_ms = expires_ms
        self.used = False

    def translate(self, reply, *, frame_id, scene_id, now_ms, remaining,
                  foreground_verified, session_verified, redaction_verified,
                  joystick_calibrated, movement_allowed):
        """Translate one native reply into a single bounded stick or wait action.

        Fails closed with ``{"ok": False, "reason": ...}`` for stale or rebound
        context, unverified foreground/session/redaction, an exhausted budget, or any
        action outside the calibrated subset. ``now_ms`` is the current monotonic time
        in milliseconds and must lie within ``expires_ms`` of the frame; ``remaining``
        is the integer request budget (1..30); the three ``*_verified`` flags plus
        ``joystick_calibrated`` and ``movement_allowed`` must all be exactly ``True``
        before movement is emitted. Diagonals, modifiers, mouse motion and multi-phase
        slices stay unmapped because they have no verified Android calibration.

        On success returns ``wait`` (200 ms) or ``stick`` with integer ``right`` /
        ``forward`` axes, ``durationMs`` not exceeding one 200 ms slice, and
        ``mustRelease`` so the caller releases the stick. The first call consumes the
        instance even on rejection, preventing replay. No I/O or device input here.
        """
        if self.used:
            return {"ok": False, "reason": "frame-already-consumed"}
        self.used = True
        if not isinstance(now_ms, (int, float)) or not math.isfinite(now_ms):
            return {"ok": False, "reason": "invalid-time"}
        if now_ms < self.frame_ms or now_ms - self.frame_ms > self.expires_ms:
            return {"ok": False, "reason": "stale-frame"}
        if frame_id != self.frame_id or scene_id != self.scene_id:
            return {"ok": False, "reason": "context-changed"}
        if not all(x is True for x in (foreground_verified, session_verified, redaction_verified)):
            return {"ok": False, "reason": "context-unverified"}
        if not isinstance(remaining, int) or isinstance(remaining, bool) or not 1 <= remaining <= 30:
            return {"ok": False, "reason": "budget-exhausted"}
        try:
            _, frames = _MODULE.parse_output(reply)
        except (ValueError, TypeError):
            return {"ok": False, "reason": "invalid-native-action"}
        if len(frames) != 6:
            return {"ok": False, "reason": "invalid-native-action"}
        if any(tuple(mouse) != (0, 0, 0) for mouse, _ in frames):
            return {"ok": False, "reason": "mouse-motion-unmapped"}
        directions = []
        for _, keys in frames:
            # Diagonal, modifiers, mouse buttons and game actions all require
            # independent calibration or a UI candidate; never guess a mapping.
            if len(keys) > 1 or (keys and keys[0] not in _AXES):
                return {"ok": False, "reason": "key-unmapped"}
            directions.append(keys[0] if keys else None)
        if not any(directions):
            return {"ok": True, "action": "wait", "durationMs": 200}
        if not (joystick_calibrated is True and movement_allowed is True):
            return {"ok": False, "reason": "joystick-unverified"}
        # Restrict to one constant direction followed by optional release.
        # Changing direction inside 200 ms is uncalibrated on Android.
        nonempty = [x for x in directions if x]
        if len(set(nonempty)) != 1 or directions[:len(nonempty)] != nonempty:
            return {"ok": False, "reason": "multi-phase-unmapped"}
        right, forward = _AXES[nonempty[0]]
        # Six slices are 200 ms, and integer division never exceeds the slice.
        duration = len(nonempty) * 200 // 6
        return {"ok": True, "action": "stick", "right": right, "forward": forward,
                "durationMs": duration, "mustRelease": True}
