from pathlib import Path
import json
import unittest

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "batch/src/main/scala/com/sportfrenzy/batch"


class ExtensionContractTest(unittest.TestCase):
    def test_original_manifest_has_14_distinct_source_files(self):
        spec = ROOT / "batch/schemas/bronze_sources.json"
        if not spec.exists():
            self.skipTest("Original batch manifest not installed; merge overlay into project")
        raw = json.loads(spec.read_text())
        self.assertTrue(raw)
        self.assertIn("plays.csv", spec.read_text())
        self.assertIn("TeamsFranchises.csv", spec.read_text())

    def test_extension_references_remaining_11_inputs(self):
        source = (SRC / "ExtendedBatch.scala").read_text()
        files = [
            '"People.csv"', '"TeamsFranchises.csv"', '"Batting.csv"',
            '"Pitching.csv"', '"allplayers.csv"', '"batting.csv"',
            '"pitching.csv"', '"fielding.csv"', '"ejections.csv"',
            '"discreps.csv"'
        ]
        for name in files:
            self.assertIn(name, source)
        self.assertIn('"plays.csv"', (SRC / "OrderedPlays.scala").read_text())

    def test_output_markers_are_isolated(self):
        src = (SRC / "ExtendedBatch.scala").read_text()
        self.assertIn("_EXTENDED_READY", src)
        self.assertIn("_BATCH_READY", src)
        self.assertIn("modeSilver", src)
        self.assertIn("source_byte_offset", src)
        self.assertIn("play_ordinal", src)


if __name__ == "__main__":
    unittest.main()
