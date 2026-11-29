from pathlib import Path
import subprocess

root = Path("speed/api/src")

files = {
    "store": root / "store.js",
    "polling": root / "polling.js",
    "app": root / "app.js"
}

original = {
    name: path.read_text()
    for name, path in files.items()
}

updated = dict(original)


def replace_once(source, old, new):
    if source.count(old) != 1:
        raise RuntimeError(
            f"Expected exactly one occurrence:\n{old}"
        )
    return source.replace(old, new, 1)


# ==========================================
# 1. FeedStore: coalesced snapshot broadcasting
# ==========================================

s = updated["store"]

if "scheduleBroadcast()" not in s:

    s = replace_once(
        s,
        "        this.clients = new Set();",
        """        this.clients = new Set();

        // Coalesce rapid incoming updates.
        this.broadcastTimer = null;
        this.broadcastDelayMs = 100;"""
    )

    s = replace_once(
        s,
        "        this.broadcastSnapshot();",
        "        this.scheduleBroadcast();"
    )

    start = s.index("    broadcastSnapshot() {")
    end = s.index("    upcomingEvents(", start)

    s = s[:start] + """    scheduleBroadcast() {
        if (!this.clients.size ||
            this.broadcastTimer !== null) {
            return;
        }

        this.broadcastTimer = setTimeout(() => {
            this.broadcastTimer = null;
            this.broadcastSnapshot();
        }, this.broadcastDelayMs);

        this.broadcastTimer.unref?.();
    }

    canWriteSnapshot(res) {
        return !res.destroyed &&
            !res.writableEnded &&
            !res.writableNeedDrain;
    }

    snapshotFrame() {
        return `event: snapshot\\ndata: ${
            JSON.stringify(this.snapshot())
        }\\n\\n`;
    }

    sendSnapshot(res) {
        if (!this.canWriteSnapshot(res)) {
            return false;
        }

        return res.write(this.snapshotFrame());
    }

    broadcastSnapshot() {
        for (const res of this.clients) {
            if (res.destroyed ||
                res.writableEnded) {
                this.clients.delete(res);
            }
        }

        const ready = [...this.clients]
            .filter(res => this.canWriteSnapshot(res));

        if (!ready.length) return;

        // Serialize once for all connected clients.
        const frame = this.snapshotFrame();

        for (const res of ready) {
            res.write(frame);
        }
    }

""" + s[end:]

    start = s.index("    attach(res) {")

    end = s.index(
        "\\n    }",
        start
    ) + len("\\n    }") if "\\n    }" in s[start:] else \
        s.index("\n    }", start) + len("\n    }")

    s = s[:start] + """    attach(res) {
        this.clients.add(res);
        this.sendSnapshot(res);

        return () => {
            this.clients.delete(res);

            if (!this.clients.size &&
                this.broadcastTimer !== null) {
                clearTimeout(this.broadcastTimer);
                this.broadcastTimer = null;
            }
        };
    }""" + s[end:]

    updated["store"] = s

    print("Prepared: coalesced SSE broadcasting")

else:
    print("Already optimized: store.js")


# ==========================================
# 2. Provider polling: yield to event loop
# ==========================================

s = updated["polling"]

if "await yieldToEventLoop();" not in s:

    s = """import {
    setImmediate as yieldToEventLoop
} from 'node:timers/promises';

""" + s

    s = replace_once(
        s,
        """        let count = 0;
        for (const record of records) {""",
        """        let count = 0;
        let processed = 0;

        for (const record of records) {

            // Allow HTTP requests, timers and SSE
            // writes to progress during large polls.
            processed++;

            if (processed % 50 === 0) {
                await yieldToEventLoop();
            }"""
    )

    updated["polling"] = s

    print("Prepared: cooperative provider ingestion")

else:
    print("Already optimized: polling.js")


# ==========================================
# 3. App: backpressure-aware heartbeat
# ==========================================

s = updated["app"]

if "store.sendSnapshot(res);" not in s:

    start = s.index(
        "                const heartbeat = setInterval("
    )

    end = s.index("}, 20000);", start)
    end += len("}, 20000);")

    s = s[:start] + """                const heartbeat = setInterval(() => {
                    store.sendSnapshot(res);
                }, 20000);""" + s[end:]

    updated["app"] = s

    print("Prepared: safe SSE heartbeat")

else:
    print("Already optimized: app.js")


# ==========================================
# 4. Validate every candidate before writing
# ==========================================

for name, path in files.items():

    if updated[name] == original[name]:
        continue

    temporary = path.with_suffix(
        ".optimization-check.mjs"
    )

    try:
        temporary.write_text(updated[name])

        subprocess.run(
            ["node", "--check", str(temporary)],
            check=True
        )
    finally:
        temporary.unlink(missing_ok=True)

print("All candidate syntax checks passed")


# ==========================================
# 5. Back up and install
# ==========================================

for name, path in files.items():

    if updated[name] == original[name]:
        continue

    backup = path.with_suffix(
        ".js.pre-performance.bak"
    )

    if not backup.exists():
        backup.write_text(original[name])

    path.write_text(updated[name])

    print("Updated:", path)

print("Speed-layer optimization completed")
