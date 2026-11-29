from pathlib import Path

p = Path("speed/client/src/main.jsx")
source = p.read_text()

# Identify only the existing Live component.
start = source.index(
    "function Live({ live, auth, go }) {"
)

end = source.index(
    "\nfunction ",
    start + 1
)

s = source[start:end]

# ============================================================
# 1. Remove redundant top-level statistics
# ============================================================

metrics_start = s.index(
    '<div className="metric-grid">'
)

tabs_start = s.index(
    '<div className="analytics-tabs">',
    metrics_start
)

s = (
    s[:metrics_start] +
    s[tabs_start:]
)

# ============================================================
# 2. Add dedicated Game Updates tab
# ============================================================

old = "['replay', 'Replay']"

new = """['replay', 'Replay'],
                ['updates', 'Game updates']"""

assert s.count(old) == 1, \
    "Cannot locate Replay navigation"

s = s.replace(old, new, 1)

# ============================================================
# 3. Display Game Updates only in its own tab
# ============================================================

updates_start = s.index(
    '<Panel title="Game updates">'
)

feedback_start = s.index(
    '<Feedback',
    updates_start
)

updates_end = s.rfind(
    '</Panel>',
    updates_start,
    feedback_start
) + len('</Panel>')

updates = s[updates_start:updates_end]

s = (
    s[:updates_start] +
    "{tab === 'updates' && (\n" +
    updates +
    "\n        )}" +
    s[updates_end:]
)

# ============================================================
# 4. Keep feedback only under Results for now
# ============================================================

feedback_start = s.index(
    '<Feedback'
)

feedback_end = s.index(
    '/>',
    feedback_start
) + len('/>')

feedback = s[
    feedback_start:feedback_end
]

s = (
    s[:feedback_start] +
    "{tab === 'results' && (\n" +
    feedback +
    "\n        )}" +
    s[feedback_end:]
)

# ============================================================
# 5. Improve empty live game wording
# ============================================================

s = s.replace(
    'No games in progress have been reported.',
    'No live games are currently reported. '
    'Explore upcoming matchups or recent results.'
)

# ============================================================
# 6. Improve empty results wording
# ============================================================

s = s.replace(
    'No newly completed games have\n'
    '                        been reported in the current collection.',
    'No new final scores are currently available.'
)

# ============================================================
# Save only the updated Live component
# ============================================================

updated = (
    source[:start] +
    s +
    source[end:]
)

p.write_text(updated)

print("Removed redundant Live page metrics")
print("Added dedicated Game Updates tab")
print("Separated feedback from unrelated tabs")
print("Preserved personal historical replay")
