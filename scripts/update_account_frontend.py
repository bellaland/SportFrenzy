from pathlib import Path
import re

p = Path("speed/client/src/main.jsx")
s = p.read_text()

marker = "import { useCognitoAuth } from './auth.js';"

new_import = """
import {
    useFanProfile,
    FanAccountMenu,
    FanProfile,
    FanReviewPage,
    FanReviews,
    accountRequest
} from './account.jsx';
"""

if "from './account.jsx'" not in s:
    assert s.count(marker) == 1

    s = s.replace(
        marker,
        marker + "\n" + new_import,
        1
    )

# Add the shared authenticated profile to App.
anchor = "    const auth = useCognitoAuth();"

addition = """
    const profile = useFanProfile(auth);

    const [reviewGame, setReviewGame] =
        useState(null);

    function openReviewPage() {
        setReviewGame(null);
        go('/rate');
    }

    async function editReview(review) {
        try {
            const result = await accountRequest(
                '/api/history/games/' +
                    encodeURIComponent(review.entityId)
            );

            const game = result.data;

            if (!game?.game_id) {
                throw new Error(
                    'Game details are unavailable'
                );
            }

            setReviewGame(game);
            go('/rate');

        } catch (error) {
            window.alert(error.message);
        }
    }

    function accountNavigate(path) {
        if (path === '/rate') {
            openReviewPage();
        } else {
            go(path);
        }
    }
"""

if "const profile = useFanProfile(auth);" not in s:
    assert s.count(anchor) == 1

    s = s.replace(
        anchor,
        anchor + "\n" + addition,
        1
    )

# Replace the existing account header, irrespective
# of its current "My account" label.
old_header = re.search(
    r'<div className="header-account">.*?</div>',
    s,
    re.DOTALL
)

new_header = """<div className="header-account">
                <FanAccountMenu
                    auth={auth}
                    profile={profile}
                    go={accountNavigate}
                />
            </div>"""

if "<FanAccountMenu" not in s:
    assert old_header is not None

    s = (
        s[:old_header.start()]
        + new_header
        + s[old_header.end():]
    )

# Replace the old account route.
old_route = """{route === '/account' && <Account auth={auth} go={go}/>}"""

new_route = """
            {route === '/account' &&
                <FanProfile
                    auth={auth}
                    profile={profile}
                    go={accountNavigate}
                />
            }

            {route === '/rate' &&
                <FanReviewPage
                    key={reviewGame?.game_id || 'new'}
                    auth={auth}
                    go={accountNavigate}
                    initialGame={reviewGame}
                />
            }

            {route === '/reviews' &&
                <FanReviews
                    auth={auth}
                    go={accountNavigate}
                    onEdit={editReview}
                />
            }
"""

if "<FanProfile" not in s:
    assert s.count(old_route) == 1

    s = s.replace(
        old_route,
        new_route,
        1
    )

# Allow the new pages in the existing 404 guard.
old_routes = "['/login','/account','/auth/callback']"

new_routes = """[
    '/login',
    '/account',
    '/rate',
    '/reviews',
    '/auth/callback'
]"""

if old_routes in s:
    s = s.replace(
        old_routes,
        new_routes,
        1
    )

backup = p.with_suffix(".jsx.account.bak")

if not backup.exists():
    backup.write_text(p.read_text())

p.write_text(s)

print("Account navigation and review pages updated")
