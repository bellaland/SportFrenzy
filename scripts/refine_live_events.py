from pathlib import Path

p = Path("speed/client/src/main.jsx")
original = p.read_text()
s = original

def wrap_panel(title, condition):
    global s

    marker = f"{{{condition} && <Panel"

    if marker in s:
        print("Already updated:", title)
        return

    anchor = f'title="{title}"'

    assert s.count(anchor) == 1, (
        f"Expected one panel: {title}"
    )

    title_pos = s.index(anchor)
    start = s.rfind("<Panel", 0, title_pos)

    assert start >= 0

    end = s.index("</Panel>", title_pos)
    end += len("</Panel>")

    panel = s[start:end]

    replacement = (
        "{" + condition + " && "
        + panel + "}"
    )

    s = s[:start] + replacement + s[end:]

    print("Conditional panel:", title)


# Show newly reported final scores only when available.
wrap_panel(
    "Recently reported final scores",
    "finished.length > 0"
)

# Show shared replay only when real replay records exist.
wrap_panel(
    "Shared replay broadcast",
    "replayGames.some(row => row.source !== 'demo')"
)

# Historical results are the fallback when there
# are no newly reported final scores.
old = '<Panel title="Latest historical results">'

new = """<Panel title={
                finished.length
                    ? "Latest historical results"
                    : "Latest available final scores"
            }>"""

if old in s:
    assert s.count(old) == 1
    s = s.replace(old, new, 1)

    print("Results fallback heading updated")

backup = p.with_suffix(".jsx.live-refinement.bak")

if not backup.exists():
    backup.write_text(original)

p.write_text(s)

print("Live & Events refinements installed")
