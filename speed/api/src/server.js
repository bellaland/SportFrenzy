import { createApp } from './app.js';
import { hasKafka, startKafkaConsumer, createKafkaPublisher } from './kafka.js';
import { createPoller } from './polling.js';
import {
    persistentSpeedEnabled,
    startPersistentSpeed
} from './persistent-speed.js';

let poller = null;
const { server, store } = createApp({ getProviderStatus: () => poller?.status() ?? {
        ticketmaster: { configured: Boolean(process.env.TICKETMASTER_API_KEY), lastSuccess: null },
        sportstats: { configured: Boolean(process.env.SPORTSTATS_API_KEY), lastSuccess: null }
    } });
let stopConsumer = null, publisher = null;
let stopPersistent = null;
const persistent = persistentSpeedEnabled();
try {
    if (persistent) {
        stopPersistent = await startPersistentSpeed(store);
    } else if (hasKafka()) {
        stopConsumer = await startKafkaConsumer(store);
    }
    const port = Number(process.env.PORT || 4000);
    const host = process.env.HOST || '127.0.0.1';
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, resolve);
    });
    console.log(`SportFrenzy API at http://${host}:${port} (${persistent ? 'persistent' : hasKafka() ? 'Kafka' : 'local'} mode)`);
    if (persistent) {
        console.log('Persistent mode: using independently produced Kafka events');
    } else if (process.env.AUTO_POLL_PROVIDERS === 'true') {
        if (hasKafka()) publisher = await createKafkaPublisher();
        poller = createPoller({ publish: publisher ? msg => publisher.publish(msg) : async msg => { store.ingest(msg); } });
        poller.start();
        console.log('Provider polling enabled; see /api/providers/status. Never start a second poller with the same free API keys.');
    } else console.log('Provider polling disabled; set AUTO_POLL_PROVIDERS=true in api/.env to enable.');
} catch (err) {
    console.error('Startup failed:', err.message);
    server.close();
    process.exitCode = 1;
}
for (const name of ['SIGINT', 'SIGTERM']) {
    process.on(name, async () => {
        poller?.stop();
        stopPersistent?.();
        server.close();
        if (publisher) await publisher.close();
        if (stopConsumer) await stopConsumer();
        process.exit(0);
    });
}
