"""Offline unit tests for the fail-closed Lumine action adapter.

Layer: Android visual test workspace. Tests build synthetic native-protocol strings
and call :class:`LumineActionAdapter.translate` directly; no image, model, device, or
input path is exercised. Run with ``python -m unittest lumine_action_adapter_test.py``
or directly as a script from ``android/visual``.
"""
import unittest
from lumine_action_adapter import LumineActionAdapter


def proposal(parts=" W", mouse="0 0 0"):
    """Build native action protocol text for a synthetic key/mouse proposal.

    ``parts`` holds keyboard keys and may contain ``<|action_sep|>`` to define
    successive slices; ``mouse`` is the shared mouse tuple reused on every slice.
    Returns raw reply text for :meth:`LumineActionAdapter.translate`; no parser or
    device is involved.
    """
    return "<|action_start|>" + mouse + "<|action_sep|>" + parts + "<|action_end|>"


def gate():
    """Return a fresh one-shot adapter bound to frame f1 / scene s1 at 1000 ms.

    Rebuilding per test avoids ``frame-already-consumed`` leaking from an earlier
    call, since the adapter is intentionally single-use.
    """
    return LumineActionAdapter(frame_id="f1", scene_id="s1", frame_ms=1000)


CTX = dict(frame_id="f1", scene_id="s1", now_ms=1200, remaining=2,
           foreground_verified=True, session_verified=True, redaction_verified=True,
           joystick_calibrated=True, movement_allowed=True)


class TestLumineActionAdapter(unittest.TestCase):
    def test_forward_then_release_is_bounded(self):
        result = gate().translate(proposal(" W<|action_sep|> W"), **CTX)
        self.assertEqual(result, {"ok": True, "action": "stick", "right": 0,
                                  "forward": 1, "durationMs": 66, "mustRelease": True})

    def test_wait_is_not_a_business_pass(self):
        self.assertEqual(gate().translate(proposal(""), **CTX),
                         {"ok": True, "action": "wait", "durationMs": 200})

    def test_unsafe_outputs_fail_closed(self):
        for raw, expected in [
            (proposal(" W", "5 0 0"), "mouse-motion-unmapped"),
            (proposal(" E"), "key-unmapped"),
            (proposal(" W Shift"), "key-unmapped"),
            (proposal(" W<|action_sep|> A"), "multi-phase-unmapped"),
            (proposal("<|action_sep|> W"), "multi-phase-unmapped"),
            ('{"action":"tap"}', "invalid-native-action"),
        ]:
            with self.subTest(expected=expected):
                self.assertEqual(gate().translate(raw, **CTX)["reason"], expected)

    def test_unverified_or_stale_context_does_not_move(self):
        for change, reason in [
            ({"now_ms": 2600}, "stale-frame"),
            ({"scene_id": "s2"}, "context-changed"),
            ({"frame_id": "f2"}, "context-changed"),
            ({"redaction_verified": False}, "context-unverified"),
            ({"session_verified": False}, "context-unverified"),
            ({"remaining": 0}, "budget-exhausted"),
            ({"joystick_calibrated": False}, "joystick-unverified"),
            ({"movement_allowed": False}, "joystick-unverified"),
        ]:
            context = dict(CTX, **change)
            with self.subTest(reason=reason):
                self.assertEqual(gate().translate(proposal(), **context)["reason"], reason)

    def test_rejected_response_cannot_replay(self):
        adapter = gate()
        self.assertFalse(adapter.translate("bad", **CTX)["ok"])
        self.assertEqual(adapter.translate(proposal(), **CTX)["reason"], "frame-already-consumed")


if __name__ == "__main__":
    unittest.main()
