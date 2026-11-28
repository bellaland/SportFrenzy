import csv
import json
import pathlib
import re
import unittest

HERE = pathlib.Path(__file__).resolve().parents[1]

class ManifestTest(unittest.TestCase):
    def test_fourteen_csvs_and_unique_paths(self):
        manifest = json.loads((HERE / "schemas/bronze_sources.json").read_text())
        files = manifest["files"]
        self.assertEqual(len(files), 14)
        self.assertEqual(len({(f["source"], f["file"]) for f in files}), 14)
        self.assertEqual(sum(f["source"] == "retrosheet" for f in files), 9)
        self.assertEqual(sum(f["source"] == "lahman" for f in files), 5)
        self.assertTrue(all(len(f["columns"]) == f["column_count"] for f in files))
        self.assertTrue(all(f["expected_bytes"] > 0 for f in files))

    def test_scala_source_specs_match_json_manifest(self):
        source = (HERE / "src/main/scala/com/sportfrenzy/batch/BronzeSchemas.scala").read_text()
        matches = re.findall(
            r'SourceSpec\("([^"]+)", "([^"]+)",\s*"([^"]+)"\.split\(","\)\.toVector\)',
            source,
        )
        actual = {(source, filename): col_string.split(",") for source, filename, col_string in matches}
        expected = {
            (f["source"], f["file"]): f["columns"]
            for f in json.loads((HERE / "schemas/bronze_sources.json").read_text())["files"]
        }
        self.assertEqual(actual, expected)

    def test_sample_headers_match_uploaded_files_when_present(self):
        uploaded = pathlib.Path("/mnt/data")
        manifest = json.loads((HERE / "schemas/bronze_sources.json").read_text())
        for f in manifest["files"]:
            p = uploaded / f["file"]
            if p.exists() and f["file"] not in ("plays.csv",):
                with p.open(encoding="utf-8-sig", newline="") as stream:
                    header = next(csv.reader(stream))
                self.assertEqual(header, f["columns"], str(p))
                
if __name__ == "__main__":
    unittest.main()
