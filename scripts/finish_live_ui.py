from pathlib import Path
import re

p = Path("speed/client/src/main.jsx")
original = p.read_text()
s = original

# ======================================
# 1. Hide empty final-score panels
# ======================================

def conditional_panel(title, condition):
    global s

    marker = "{" + condition + " && <Panel"

    if marker in s:
        print("Already updated:", title)
        return

    anchor = f'title="{title}"'

    if s.count(anchor) != 1:
        print("Skipped: panel not found uniquely:", title)
        return

    pos = s.index(anchor)
    start = s.rfind("<Panel", 0, pos)
    end = s.index("</Panel>", pos) + len("</Panel>")

    s = (
        s[:start]
        + "{" + condition + " && "
        + s[start:end]
        + "}"
        + s[end:]
    )

    print("Updated:", title)


conditional_panel(
    "Recently reported final scores",
    "finished.length > 0"
)

conditional_panel(
    "Shared replay broadcast",
    "replayGames.some(row => row.source !== 'demo')"
)

# ======================================
# 2. Reuse historical results
# ======================================

live_start = s.index("function Live(")

next_function = re.search(
    r"\nfunction \w+\(",
    s[live_start + 1:]
)

live_end = (
    live_start + 1 + next_function.start()
    if next_function
    else len(s)
)

live = s[live_start:live_end]

# Extract the existing historical result panel.
historical = re.search(
    r'<Panel\s+title=(?:"Latest historical results"'
    r'|\{\s*finished\.length.*?\})'
    r'\s*>(.*?)</Panel>',
    live,
    flags=re.S
)

if historical and "sf-latest-score-fallback" not in live:

    body = historical.group(1)

    fallback = """
        <div className="sf-latest-score-fallback">
            <h3>Latest available final scores</h3>
            <p className="muted">
                No games are currently reported live.
                Explore the latest recorded results.
            </p>
    """ + body + """
        </div>
    """

    # Accept the previous fallback component or
    # the original empty live-score notice.
    if "<LatestAvailableScores/>" in live:
        live = live.replace(
            "<LatestAvailableScores/>",
            fallback,
            1
        )
        print("Reused historical game cards")

    else:
        notice = re.search(
            r"<Notice(?:\s[^>]*)?>\s*"
            r"No live games.*?</Notice>",
            live,
            flags=re.S | re.I
        )

        if notice:
            live = (
                live[:notice.start()]
                + fallback
                + live[notice.end():]
            )
            print("Latest-score fallback installed")
        else:
            print("Skipped: live-score notice differs")

# ======================================
# 3. Improve the Results heading
# ======================================

live = live.replace(
    '<Panel title="Latest historical results">',
    """<Panel title={
        finished.length
            ? "Latest historical results"
            : "Latest available final scores"
    }>""",
    1
)

s = s[:live_start] + live + s[live_end:]

# ======================================
# 4. Save original and install
# ======================================

if s != original:
    backup = p.with_suffix(".jsx.before-live-ui.bak")

    if not backup.exists():
        backup.write_text(original)

    p.write_text(s)
    print("Live UI changes installed")
else:
    print("No additional matching changes required")
