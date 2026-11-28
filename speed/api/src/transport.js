import { createKafkaPublisher, hasKafka } from './kafka.js';
export async function createTransport() {
    if (hasKafka()) return createKafkaPublisher();
    const base = process.env.API_BASE || 'http://127.0.0.1:4000';
    const token = process.env.DEV_TOKEN;
    if (!token) throw new Error('DEV_TOKEN required for local transport');
    return {
        async publish(msg) {
            const res = await fetch(`${base}/api/dev/ingest`, {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dev-Token': token },
                body: JSON.stringify(msg), signal: AbortSignal.timeout(15000)
            });
            if (!res.ok) throw new Error(`Local ingest failed HTTP ${res.status}`);
        },
        async close() {}
    };
}
