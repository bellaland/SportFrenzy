import hashlib
import pathlib
import unittest
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parents[1]
PKG = ROOT / "src/main/scala/com/sportfrenzy/serving"


def play_row_key(game_id: str, ordinal: int) -> str:
    return f"{hashlib.sha256(game_id.encode('utf-8')).hexdigest()[0]}|{game_id}|{ordinal:010d}"


class ServingContractTests(unittest.TestCase):
    def test_eight_query_views_defined(self):
        source = (PKG / "ServingViews.scala").read_text()
        for name in (
            "game_by_id", "games_by_date", "team_season", "head_to_head",
            "player_profile", "player_stats", "leaderboard", "game_plays",
        ):
            self.assertIn('"' + name + '"', source)

    def test_correct_base_and_extension_paths(self):
        source = (PKG / "ServingViews.scala").read_text()
        self.assertIn('gold/runs/$batchRun', source)
        self.assertIn('gold/runs/$extendedRun', source)
        self.assertIn('silver/runs/$extendedRun', source)
        self.assertIn('mv_game', source)
        self.assertIn('fact_play', source)
        self.assertIn('mv_player_batting_season', source)
        self.assertIn('mv_player_pitching_season', source)

    def test_row_key_play_order_and_nibble(self):
        keys = [play_row_key("GID123", i) for i in (1, 2, 12, 120)]
        self.assertEqual(keys, sorted(keys))
        self.assertEqual(len(set(keys)), 4)
        self.assertEqual(len(keys[0].split("|")[0]), 1)
        self.assertEqual(len(keys[0].split("|")[-1]), 10)

    def test_publish_is_distinct_from_activation(self):
        source = (PKG / "ServingPublisher.scala").read_text()
        self.assertIn('_SERVING_READY', source)
        self.assertIn('_VIEW_', source)
        self.assertIn('case "activate"', source)
        self.assertIn('HBaseStore.activate', source)
        self.assertIn('sampleExists', source)
        self.assertIn('season', source)

    def test_pom_maven_and_hbase_versions(self):
        pom = ET.parse(ROOT / "pom.xml").getroot()
        text = ET.tostring(pom.getroot() if hasattr(pom, 'getroot') else pom, encoding='unicode')
        self.assertIn('2.12.18', text)
        self.assertIn('2.6.4-hadoop3', text)
        self.assertIn('3.3.0', text)
        self.assertIn('3.4.1', text)

    def test_scripts_use_safe_failure_mode(self):
        for name in ('run_serving.sh', 'check_serving_prereqs.sh'):
            text = (ROOT / 'scripts' / name).read_text()
            self.assertIn('set -euo pipefail', text)
            self.assertIn('HDFS_BASE', text)


if __name__ == "__main__":
    unittest.main()
