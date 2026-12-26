"""Offline regression check for the QA Story export staging guard.

Layer: Android test workspace unit test (``android/product``). It loads the sibling
``prepare-story-export.py`` via importlib and exercises ``verify_walk_stage`` against a
patched ``Path.read_text``; no real product file, device, or network is touched.
Run with ``python -m unittest prepare_story_export_test.py`` or directly as a script.
"""
import difflib
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

path = Path(__file__).with_name("prepare-story-export.py")
spec = importlib.util.spec_from_file_location("story_export", path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class WalkStageTest(unittest.TestCase):
    def test_source_and_stage_must_match_walk_patch_exactly(self):
        source, stage = Path("synthetic-source"), Path("synthetic-stage")
        names = ["game/src/net/client.ts", "game/src/render/inputMobile.ts",
                 "game/src/ui-overlay/originalUiApp.ts", "unity/Assets/Plugins/Android/RnAndroidWebViewBridge.java"]
        old, new = "original\n", "original\naddition\n"
        expected = []
        for name in names:
            expected.append(f"diff --git a/{name} b/{name}\n")
            expected.extend(difflib.unified_diff(old.splitlines(keepends=True),new.splitlines(keepends=True),
                                                fromfile=f"a/{name}",tofile=f"b/{name}"))
        patch_path = module.ROOT / "product" / "walk-motion-export.patch"
        contents = {source / name: old for name in names}
        contents.update({stage / name: new for name in names})
        contents[patch_path] = "".join(expected)
        with patch.object(Path,"read_text",lambda self,**_: contents[self]):
            module.verify_walk_stage(source,stage)
            contents[source / names[0]] = "changed by another checkout\n"
            with self.assertRaisesRegex(ValueError,"walk stage differs"):
                module.verify_walk_stage(source,stage)


if __name__ == "__main__":
    unittest.main()
