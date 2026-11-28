import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from win_probability import estimate_win_chances

class WinChanceTests(unittest.TestCase):
    def setUp(self):
        self.games = []
        for i in range(40):
            self.games.append({'game_date':f'2025-05-{i % 28 + 1:02}', 'game_id':f'H{i}',
                               'home_team_code':'NYA', 'away_team_code':'CHA',
                               'home_runs':7 if i < 30 else 2, 'away_runs':4})

    def test_stronger_home_team_has_higher_estimate(self):
        got=estimate_win_chances(self.games, '2027-09-15', 'NYA', 'CHA')
        self.assertGreater(got['homeWinProbability'], 0.5)
        self.assertAlmostEqual(got['homeWinProbability'] + got['awayWinProbability'], 1)
        self.assertEqual(got['winProbabilityMethod'],'historical_form_baseline')

    def test_no_future_results_or_fabricated_values(self):
        self.assertIsNone(estimate_win_chances(self.games, '2025-04-01', 'NYA','CHA'))
        self.assertIsNone(estimate_win_chances(self.games[:3], '2027-09-15', 'NYA','CHA'))
        self.assertIsNone(estimate_win_chances(self.games, '2027-09-15', 'NYA','NYA'))

if __name__=='__main__': unittest.main()
