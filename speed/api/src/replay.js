import fs from 'node:fs';
import readline from 'node:readline';
import { createUpdate, newSessionId } from './contract.js';
import { createTransport } from './transport.js';

const file = process.argv[2] || process.env.REPLAY_FILE || '../fixtures/sample_replay.ndjson';
const delayMs = Math.min(30000, Math.max(10, Number(process.env.REPLAY_DELAY_MS || 1000)));
const sessionId = newSessionId();
const transport = await createTransport();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
console.log(`Replaying ${file}; session=${sessionId}`);
let emitted = 0;
try {
    for await (const line of readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })) {
        if (!line.trim() || line.trim().startsWith('#')) continue;
        const record = JSON.parse(line);
        const msg = createUpdate({
            kind: record.kind, source: record.source || 'demo',
            entityId: record.entityId, data: record.data,
            sourceUpdatedAt: record.sourceUpdatedAt ?? null,
            occurredAt: record.occurredAt ?? null,
            isReplay: true, sessionId
        });
        await transport.publish(msg);
        emitted++;
        await sleep(delayMs);
    }
    console.log(`Replay published ${emitted} updates. These are labeled REPLAY, not live scores.`);
} finally { await transport.close(); }
