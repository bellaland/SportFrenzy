import { createTransport } from './transport.js';
import { createPoller } from './polling.js';

const transport = await createTransport();
const poller = createPoller({ publish: msg => transport.publish(msg) });
const once = process.argv.includes('--once');
const dateOption = process.argv.find(x => x.startsWith('--date='));
const date = dateOption?.split('=')[1] || '';
try {
    if (once) {
        await Promise.all([poller.scores(date), poller.events()]);
        console.log('One-off provider poll complete:', JSON.stringify(poller.status()));
        await transport.close();
    } else {
        poller.start();
        console.log('Standalone provider polling enabled. Stop with Ctrl-C.');
        for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
            poller.stop(); await transport.close(); process.exit(0);
        });
    }
} catch (error) {
    console.error('Provider poll failed:', error.message);
    await transport.close(); process.exitCode = 1;
}


