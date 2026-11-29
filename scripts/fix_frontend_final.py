from pathlib import Path
import re
import subprocess

root = Path("speed/client/src")

account = root / "account.jsx"
main = root / "main.jsx"
style = root / "style.css"

original = {
    p: p.read_text()
    for p in [account, main, style]
}

a = original[account]
m = original[main]
c = original[style]


def replace_once(s, old, new):
    assert s.count(old) == 1, (
        "Expected exactly one occurrence:\n" + old
    )
    return s.replace(old, new, 1)


# ==========================================
# 1. Remove Explore SportFrenzy card
# ==========================================

profile_start = a.index("export function FanProfile(")
profile = a[profile_start:]

if "Explore SportFrenzy" in profile:

    pattern = (
        r'<article className="fan-panel">\s*'
        r'<h2>Explore SportFrenzy</h2>'
        r'.*?</article>'
    )

    profile, count = re.subn(
        pattern,
        '',
        profile,
        count=1,
        flags=re.S
    )

    assert count == 1, "Profile card removal failed"

    a = a[:profile_start] + profile

    print("UPDATED: Explore SportFrenzy removed")
else:
    print("VERIFIED: Explore card already removed")


# ==========================================
# 2. Create two-column review workspace
# ==========================================

start = a.index("export function FanReviewPage(")
end = a.index("export function FanReviews(", start)

review = a[start:end]

if 'className="fan-review-workspace"' not in review:

    pattern = (
        r'<div className="fan-panel">\s*'
        r'<h2>Find a game</h2>'
    )

    match = re.search(pattern, review)

    assert match, "Game browser panel not found"

    opening = """
        <div className="fan-review-workspace">
        <div className="fan-panel fan-game-browser">
            <h2>Find a game</h2>"""

    review = (
        review[:match.start()]
        + opening
        + review[match.end():]
    )

    # Close the workspace immediately before
    # the enclosing review page section.
    finish = review.rfind("</section>")

    assert finish >= 0

    placeholder = """
        {!selected && <div className="fan-panel">
            <h2>Your game review</h2>
            <p className="muted">
                Select a completed game from the
                list to leave a rating and comment.
            </p>
        </div>}
        </div>
    """

    review = (
        review[:finish]
        + placeholder
        + review[finish:]
    )

    print("UPDATED: Review workspace structure")
else:
    print("VERIFIED: Review workspace exists")

review = review.replace(
    "<h1>Rate a game</h1>",
    "<h1>Rate &amp; Comment</h1>"
)

a = a[:start] + review + a[end:]


# ==========================================
# 3. Remove duplicate Results review form
# ==========================================

pattern = (
    r"\{tab\s*===\s*'results'\s*&&\s*\("
    r"\s*<Feedback\b.*?/>"
    r"\s*\)\}"
)

m, count = re.subn(
    pattern,
    '',
    m,
    count=1,
    flags=re.S
)

if count:
    print("UPDATED: Duplicate review removed")
else:
    assert "<Feedback" not in m, (
        "Feedback still exists in an unmatched location"
    )
    print("VERIFIED: Duplicate review already removed")


# ==========================================
# 4. Locate existing historical game cards
# ==========================================

live_start = m.index("function Live(")

next_function = re.search(
    r"\nfunction \w+\(",
    m[live_start + 1:]
)

live_end = (
    live_start + 1 + next_function.start()
    if next_function
    else len(m)
)

live = m[live_start:live_end]

if 'className="sf-final-score-fallback"' not in live:

    historical = re.search(
        r'<Panel\s+title='
        r'(?:"Latest historical results"'
        r'|"Latest available final scores"'
        r'|\{\s*finished\.length.*?\})'
        r'\s*>(.*?)</Panel>',
        live,
        flags=re.S
    )

    assert historical, (
        "Existing historical results panel not found"
    )

    history_body = historical.group(1)

    # The actual local notice contains a conditional
    # expression, not ordinary JSX text.
    panel_start = live.index(
        '<Panel title="Games in progress">'
    )

    panel_end = live.index(
        '</Panel>',
        panel_start
    ) + len('</Panel>')

    score_panel = live[panel_start:panel_end]

    notice = re.search(
        r'<Notice>.*?No live games are currently '
        r'reported.*?</Notice>',
        score_panel,
        flags=re.S
    )

    assert notice, "Live scores notice not found"

    replacement = """
        <div className="sf-final-score-fallback">
            <p className="muted">
                {scoreProvider?.error
                    ? 'Current scores are temporarily unavailable.'
                    : scoreProvider?.lastSuccess
                        ? 'No games are currently reported live.'
                        : 'Checking current game scores.'}
                {' '}
                Showing the latest recorded results.
            </p>
    """ + history_body + """
        </div>
    """

    score_panel = (
        score_panel[:notice.start()]
        + replacement
        + score_panel[notice.end():]
    )

    score_panel = replace_once(
        score_panel,
        'title="Games in progress"',
        '''title={
            inProgress.length
                ? "Games in progress"
                : "Latest available final scores"
        }'''
    )

    live = (
        live[:panel_start]
        + score_panel
        + live[panel_end:]
    )

    print("UPDATED: Latest available scores fallback")
else:
    print("VERIFIED: Latest scores fallback exists")


# ==========================================
# 5. Hide empty activity panel
# ==========================================

if "sf-hide-empty-activity" not in live:

    anchor = 'title="Game updates"'

    if anchor in live:

        pos = live.index(anchor)
        panel_start = live.rfind("<Panel", 0, pos)

        panel_end = live.index(
            "</Panel>", pos
        ) + len("</Panel>")

        panel = live[panel_start:panel_end]

        # The local panel is inside a JSX conditional.
        # Find that conditional before replacing it.
        prefix = live[:panel_start]

        match = re.search(
            r"\{tab\s*===\s*['\"]\w+['\"]"
            r"\s*&&\s*\(\s*$",
            prefix
        )

        assert match, (
            "Activity panel condition differs"
        )

        condition = match.group(0)

        condition = condition.replace(
            "&&",
            """&&
            (live.activity || []).length > 0 &&""",
            1
        )

        live = (
            live[:match.start()]
            + condition
            + panel
            + live[panel_end:]
        )

        live = live.replace(
            anchor,
            anchor + " /* sf-hide-empty-activity */",
            1
        )

        # JSX comments cannot appear directly
        # between attributes. Remove marker there
        # and store it in the JS conditional.
        live = live.replace(
            anchor + " /* sf-hide-empty-activity */",
            anchor,
            1
        )

        live = live.replace(
            "(live.activity || []).length > 0 &&",
            "(live.activity || []).length > 0 "
            "/* sf-hide-empty-activity */ &&",
            1
        )

        print("UPDATED: Empty activity panel hidden")

    else:
        print("Activity panel already absent")

else:
    print("VERIFIED: Activity visibility configured")

m = m[:live_start] + live + m[live_end:]


# ==========================================
# 6. Scoped layout and styling
# ==========================================

marker = "/* SportFrenzy verified account layout */"

if marker in c:
    c = c.split(marker)[0].rstrip()

c += """

/* SportFrenzy verified account layout */

.fan-profile-grid {
    display: grid;
    grid-template-columns:
        repeat(2, minmax(0, 1fr));
    gap: 24px;
}

.fan-review-workspace {
    display: grid;
    grid-template-columns:
        minmax(0, 1fr) minmax(0, 1fr);
    align-items: start;
    gap: 24px;
}

.fan-review-workspace > * {
    min-width: 0;
    margin: 0;
}

.fan-review-workspace > :not(:first-child) {
    grid-column: 2;
    position: sticky;
    top: 24px;
}

.fan-game-browser {
    grid-column: 1;
    grid-row: 1;
}

.fan-game-browser .fan-search-filters {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
}

.fan-game-browser .fan-search-filters
label:first-child {
    grid-column: 1 / -1;
}

.fan-game-browser input {
    box-sizing: border-box;
    width: 100%;
    padding: 12px;
    border: 1px solid #cbd9eb;
    border-radius: 9px;
    color: #081f43;
    background: #f7f9fc;
}

.fan-game-browser .fan-game-options,
.fan-game-browser .fan-game-grid,
.fan-game-browser :has(> button.fan-game-option) {
    display: grid;
    grid-template-columns: 1fr;
    gap: 10px;
    max-height: 500px;
    overflow-y: auto;
    padding: 4px 8px 4px 4px;
}

.fan-game-browser button.fan-game-option,
.fan-game-browser .fan-game-grid > button,
.fan-game-browser .fan-game-options > button {
    background: #ffffff;
    color: #081f43;
    border: 1px solid #cbd9eb;
    border-radius: 10px;
    text-align: left;
    padding: 16px;
    box-shadow: none;
}

.fan-game-browser button.fan-game-option:hover {
    background: #f0f5fc;
    color: #081f43;
}

.fan-game-browser button.selected,
.fan-game-browser button[aria-pressed="true"] {
    background: #eef4ff;
    color: #081f43;
    border-left: 5px solid #b92437;
}

.fan-game-browser button strong {
    color: #081f43;
}

.fan-game-browser button b {
    color: #114b91;
}

@media (max-width: 900px) {
    .fan-review-workspace {
        grid-template-columns: 1fr;
    }

    .fan-review-workspace > :not(:first-child) {
        grid-column: 1;
        position: static;
    }
}

@media (max-width: 600px) {
    .fan-profile-grid {
        grid-template-columns: 1fr;
    }
}
"""

# ==========================================
# 7. Install and validate
# ==========================================

changes = {
    account: a,
    main: m,
    style: c
}

for path, content in changes.items():
    backup = path.with_suffix(
        path.suffix + ".verified-ui.bak"
    )

    if not backup.exists():
        backup.write_text(original[path])

    path.write_text(content)

try:
    subprocess.run(
        ["npm", "run", "build"],
        cwd="speed/client",
        check=True
    )
except Exception:
    for path, content in original.items():
        path.write_text(content)

    print("Build failed. Original files restored.")
    raise

print("SUCCESS: Frontend corrections installed")
