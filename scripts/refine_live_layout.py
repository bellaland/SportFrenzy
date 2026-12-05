from pathlib import Path

p = Path("speed/client/src/main.jsx")
source = p.read_text()


start = source.index(
    "function Live({ live, auth, go }) {"
)

end = source.index(
    "\nfunction ",
    start + 1
)

s = source[start:end]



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



old = "['replay', 'Replay']"

new = """['replay', 'Replay'],
                ['updates', 'Game updates']"""

assert s.count(old) == 1, \
    "Cannot locate Replay navigation"

s = s.replace(old, new, 1)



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


s = s.replace(
    'No games in progress have been reported.',
    'No live games are currently reported. '
    'Explore upcoming matchups or recent results.'
)



s = s.replace(
    'No newly completed games have\n'
    '                        been reported in the current collection.',
    'No new final scores are currently available.'
)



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
