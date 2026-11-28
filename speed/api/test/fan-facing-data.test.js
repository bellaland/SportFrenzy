import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { knownHistoricalGame, playerDisplayName, forecastCatalog } from '../src/catalog.js';

test('historical feedback accepts only an exact catalog game ID and player name is resolved', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sportfrenzy-user-view-'));
    const old = process.env.HISTORY_CATALOG_DIR;
    process.env.HISTORY_CATALOG_DIR = dir;
    try {
        fs.writeFileSync(path.join(dir, 'games.ndjson'), JSON.stringify({
            game_id: 'NYN202507040', home_team_name: 'New York Mets', away_team_name: 'New York Yankees'
        }) + '\n');
        fs.writeFileSync(path.join(dir, 'players.ndjson'), JSON.stringify({
            player_id: 'player123', retro_player_id: 'retro123', name: 'Example Player'
        }) + '\n');
        assert.equal(knownHistoricalGame('NYN202507040'), true);
        assert.equal(knownHistoricalGame('NYN202507040extra'), false);
        assert.equal(knownHistoricalGame('../unsafe'), false);
        assert.equal(playerDisplayName('retro123'), 'Example Player');
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
        if (old === undefined) delete process.env.HISTORY_CATALOG_DIR;
        else process.env.HISTORY_CATALOG_DIR = old;
    }
});

test('published matchup win chances are numbers, normalized and optional', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sportfrenzy-win-chances-'));
    const old = process.env.HISTORY_CATALOG_DIR;
    process.env.HISTORY_CATALOG_DIR = dir;
    const base = { model:'gradient_boosted_trees', gameDate:'2027-09-15', predictedAttendance:32500 };
    try {
        fs.writeFileSync(path.join(dir, 'forecast_predictions.json'), JSON.stringify({
            status:'model_inference', predictions: [
                { ...base, eventId:'has-win', homeWinProbability:0.6025, awayWinProbability:0.3975 },
                { ...base, eventId:'attendance-only' },
                { ...base, eventId:'invalid', homeWinProbability:3, awayWinProbability:-2 },
            ]
        }));
        const report = forecastCatalog();
        assert.deepEqual(report.predictions.map(p => p.eventId), ['has-win','attendance-only']);
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
        if (old === undefined) delete process.env.HISTORY_CATALOG_DIR;
        else process.env.HISTORY_CATALOG_DIR = old;
    }
});
