import { createPoller } from './polling.js';
import { kafkaClient, hasKafka } from './kafka.js';
import { TOPICS } from './contract.js';

// Invoke via two EventBridge schedules with {"kind":"event"} or {"kind":"score"}.
// Cold starts can re-emit a snapshot; stable IDs and revision checks handle retries.
export async function handler(event) {
    if (!['event','score'].includes(event?.kind)) throw new Error('Invalid provider job');
    if (!hasKafka()) throw new Error('Kafka required');
    const messages=[];
    const poller=createPoller({publish: async msg=>{messages.push(msg);}});
    if(event.kind==='event') await poller.events(); else await poller.scores();
    const status=poller.status()[event.kind==='event'?'ticketmaster':'sportstats'];
    if (!status.lastSuccess || status.error) throw new Error('Provider poll did not succeed');
    if(!messages.length) return {kind:event.kind,published:0};
    const kafka=await kafkaClient();
    const producer=kafka.producer({allowAutoTopicCreation:false});
    try {
        await producer.connect();
        for(let i=0;i<messages.length;i+=100) {
            await producer.send({topic:TOPICS[event.kind],acks:-1,messages:messages.slice(i,i+100).map(msg=>({key:msg.entityId,value:JSON.stringify(msg)}))});
        }
    } finally { await producer.disconnect().catch(()=>{}); }
    return {kind:event.kind,published:messages.length};
}
