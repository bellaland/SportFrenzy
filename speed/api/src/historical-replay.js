
function nonnegativeInteger(value) {
    if (
        value === null ||
        value === undefined ||
        value === ''
    ) {
        return null;
    }

    const n = Number(value);

    return Number.isSafeInteger(n) && n >= 0
        ? n
        : null;
}

function playDescription(value) {
    const code = String(value || '').trim();

    if (!code) return 'Recorded baseball play';

    const main = code.split(/[/.]/)[0];

    // Interpret only recognizable Retrosheet event types.
    // Keep the original event code for source verification.
    if (/^HR/.test(main)) return 'Home run';
    if (/^DGR/.test(main)) return 'Ground-rule double';
    if (/^S[1-9]?$/.test(main)) return 'Single';
    if (/^D[1-9]?$/.test(main)) return 'Double';
    if (/^T[1-9]?$/.test(main)) return 'Triple';
    if (/^K/.test(main)) return 'Strikeout';
    if (/^IW/.test(main)) return 'Intentional walk';
    if (/^W/.test(main)) return 'Walk';
    if (/^HP/.test(main)) return 'Hit by pitch';
    if (/^SB/.test(main)) return 'Stolen base';
    if (/^CS/.test(main)) return 'Caught stealing';
    if (/^WP/.test(main)) return 'Wild pitch';
    if (/^PB/.test(main)) return 'Passed ball';
    if (/^E[1-9]/.test(main)) return 'Fielding error';
    if (/^FC/.test(main)) return 'Fielder’s choice';

    if (/^[1-9]/.test(main)) {
        return 'Recorded fielding play';
    }

    return 'Recorded baseball play';
}

export function buildHistoricalReplay(
    game,
    plays,
    {
        resolvePlayer = () => null,
        possiblyTruncated = false
    } = {}
) {
    const ordered = [...plays].sort((a, b) =>
        Number(a.play_ordinal) -
        Number(b.play_ordinal)
    );

    const awayTeam =
        game.away_team_name ||
        game.away_team_code ||
        'Away team';

    const homeTeam =
        game.home_team_name ||
        game.home_team_code ||
        'Home team';

    const recordedAway =
        nonnegativeInteger(game.away_runs);

    const recordedHome =
        nonnegativeInteger(game.home_runs);

    const frames = [];

    let previous = null;
    let warning = null;

    for (const play of ordered) {
        const ordinal =
            nonnegativeInteger(play.play_ordinal);

        const inning =
            nonnegativeInteger(play.inning);

        const half = String(
            play.half_inning || ''
        ).toLowerCase();

        const awayBefore =
            nonnegativeInteger(
                play.away_score_before
            );

        const homeBefore =
            nonnegativeInteger(
                play.home_score_before
            );

        const runs =
            nonnegativeInteger(
                play.runs_on_play
            );

        const outsAfter =
            nonnegativeInteger(
                play.outs_after
            );

        if (
            play.game_id !== game.game_id ||
            ordinal === null ||
            inning === null ||
            inning < 1 ||
            !['top', 'bottom'].includes(half) ||
            awayBefore === null ||
            homeBefore === null ||
            runs === null
        ) {
            warning =
                'A play contains incomplete score information.';

            break;
        }

        // A sequence beginning mid-game is not presented
        // as a complete replay from the first play.
        if (!previous && ordinal !== 1) {
            warning =
                'The opening play records are unavailable.';

            break;
        }

        if (
            previous &&
            ordinal !== previous.playOrdinal + 1
        ) {
            warning =
                'The recorded play sequence contains a gap.';

            break;
        }

        if (
            previous &&
            (
                previous.awayScore !== awayBefore ||
                previous.homeScore !== homeBefore
            )
        ) {
            warning =
                'Recorded scores are discontinuous between plays.';

            break;
        }

        const battingCode =
            play.batting_team_code;

        const expectedBattingCode =
            half === 'top'
                ? game.away_team_code
                : game.home_team_code;

        if (
            battingCode &&
            expectedBattingCode &&
            battingCode !== expectedBattingCode
        ) {
            warning =
                'A recorded batting team does not match the inning.';

            break;
        }

        const awayScore =
            awayBefore +
            (half === 'top' ? runs : 0);

        const homeScore =
            homeBefore +
            (half === 'bottom' ? runs : 0);

        const frame = {
            playOrdinal: ordinal,
            inning,
            halfInning: half,

            awayTeam,
            homeTeam,

            awayScoreBefore: awayBefore,
            homeScoreBefore: homeBefore,

            awayScore,
            homeScore,

            runsOnPlay: runs,

            outsBefore:
                nonnegativeInteger(
                    play.outs_before
                ),

            outsAfter:
                outsAfter !== null &&
                outsAfter <= 3
                    ? outsAfter
                    : null,

            battingTeam:
                half === 'top'
                    ? awayTeam
                    : homeTeam,

            batterName:
                play.batter_name ||
                (play.retro_batter_id
                    ? resolvePlayer(
                        play.retro_batter_id
                    )
                    : null),

            pitcherName:
                play.pitcher_name ||
                (play.retro_pitcher_id
                    ? resolvePlayer(
                        play.retro_pitcher_id
                    )
                    : null),

            description:
                String(game.game_id).startsWith('mlb_')
                    ? String(
                        play.source_event ||
                        'Recorded baseball play'
                    )
                    : playDescription(
                        play.source_event
                    ),

            sourceEvent:
                play.source_event || null
        };

        frames.push(frame);
        previous = frame;
    }

    const last = frames.at(-1);

    const finalScoreMatches = Boolean(
        last &&
        recordedAway !== null &&
        recordedHome !== null &&
        last.awayScore === recordedAway &&
        last.homeScore === recordedHome
    );

    if (possiblyTruncated && !warning) {
        warning =
            'The available play sequence may be truncated.';
    }

    if (
        frames.length &&
        !finalScoreMatches &&
        !warning
    ) {
        warning =
            'The last available play does not match the recorded final score.';
    }

    const sequenceVerified =
        frames.length > 0 &&
        frames.length === ordered.length &&
        !warning &&
        finalScoreMatches &&
        game.completed_result !== false;

    return {
        game: {
            gameId: game.game_id,
            date: game.game_date,
            season: game.season,

            awayTeam,
            homeTeam,

            awayTeamCode:
                game.away_team_code,

            homeTeamCode:
                game.home_team_code,

            recordedAwayScore:
                recordedAway,

            recordedHomeScore:
                recordedHome,

            attendance:
                game.attendance ?? null
        },

        ready: frames.length > 0,

        receivedPlayCount:
            ordered.length,

        playCount:
            frames.length,

        finalScoreMatches,
        sequenceVerified,

        warning:
            warning ||
            (!frames.length
                ? 'No usable historical plays are available.'
                : null),

        frames
    };
}
