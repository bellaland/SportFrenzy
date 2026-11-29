from pathlib import Path
import subprocess

feedback = Path("speed/api/src/feedback.js")
app = Path("speed/api/src/app.js")

f = feedback.read_text()
a = app.read_text()

# ============================================================
# Personal feedback retrieval
# ============================================================

addition = """
export function personalFeedback(
    verifiedUser,
    entityId = ''
) {
    if (!verifiedUser?.sub) {
        throw Object.assign(
            new Error('Sign in required'),
            { status: 401 }
        );
    }

    read();

    const userKey = createHash('sha256')
        .update(verifiedUser.sub)
        .digest('hex');

    return [...bySession.values()]
        .filter(row =>
            row.userKey === userKey &&
            (!entityId || row.entityId === entityId)
        )
        .sort((a, b) =>
            String(b.createdAt).localeCompare(
                String(a.createdAt)
            )
        )
        .map(row => ({
            id: row.id,
            entityId: row.entityId,
            rating: row.rating,
            comment: row.comment,
            createdAt: row.createdAt
        }));
}
"""

if "export function personalFeedback(" not in f:
    f = f.rstrip() + "\n\n" + addition

# Include the submitted user's current review
# in the successful response.
old_return = "    return feedbackSummary(entityId);"

new_return = """    return {
        ...feedbackSummary(entityId),
        myReview: personalFeedback(
            verifiedUser,
            entityId
        )[0] || null
    };"""

if old_return in f:
    assert f.count(old_return) == 1

    f = f.replace(
        old_return,
        new_return,
        1
    )

# ============================================================
# Register authenticated feedback retrieval
# ============================================================

old_import = """import { localFeedbackEnabled, feedbackSummary, submitFeedback } from './feedback.js';"""

new_import = """import {
    localFeedbackEnabled,
    feedbackSummary,
    submitFeedback,
    personalFeedback
} from './feedback.js';"""

if "personalFeedback" not in a:
    assert a.count(old_import) == 1

    a = a.replace(
        old_import,
        new_import,
        1
    )

anchor = """            if (req.method === 'GET' && path === '/api/feedback/summary') {"""

routes = """
            if (
                req.method === 'GET' &&
                path === '/api/feedback/me'
            ) {
                const user = await requireUser(req);

                const entityId =
                    base.searchParams.get('entityId') || '';

                if (
                    entityId &&
                    !/^[A-Za-z0-9:._|\\-]{3,256}$/.test(entityId)
                ) {
                    return send(400, {
                        error: 'Invalid game identifier'
                    });
                }

                const reviews = personalFeedback(
                    user,
                    entityId
                ).map(row => {
                    const game = historicalGameSummary(
                        row.entityId
                    );

                    const liveRecord = store.games.get(
                        row.entityId
                    )?.data;

                    let gameName = null;
                    let gameDate = null;

                    if (game) {
                        const away =
                            game.away_team_name ||
                            game.away_team_code;

                        const home =
                            game.home_team_name ||
                            game.home_team_code;

                        gameName = `${away} vs ${home}`;

                        gameDate = game.game_date;
                    } else if (liveRecord) {
                        gameName =
                            `${liveRecord.awayTeam || 'Away'} vs ` +
                            `${liveRecord.homeTeam || 'Home'}`;

                        gameDate =
                            liveRecord.queryDate ||
                            liveRecord.startAt?.slice(0, 10) ||
                            null;
                    }

                    return {
                        ...row,
                        gameName,
                        gameDate,
                        summary: feedbackSummary(
                            row.entityId
                        )
                    };
                });

                return send(200, {
                    data: reviews,
                    total: reviews.length
                });
            }

"""

if "path === '/api/feedback/me'" not in a:
    assert a.count(anchor) == 1

    a = a.replace(
        anchor,
        routes + anchor,
        1
    )

# ============================================================
# Validate both modules before installation
# ============================================================

updates = [
    (feedback, f),
    (app, a)
]

for target, content in updates:
    candidate = target.with_suffix(".candidate.mjs")

    candidate.write_text(content)

    subprocess.run(
        ["node", "--check", str(candidate)],
        check=True
    )

for target, content in updates:
    backup = target.with_suffix(".js.account.bak")

    if not backup.exists():
        backup.write_text(target.read_text())

    target.with_suffix(".candidate.mjs").replace(target)

    print("Updated:", target)

print("Account feedback backend updated successfully")
