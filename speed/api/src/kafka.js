import { TOPICS } from './contract.js';

const TOPIC_FOR_KIND = { score: TOPICS.score, event: TOPICS.event, play: TOPICS.play };
function brokers() { return (process.env.KAFKA_BROKERS || '').split(',').map(s => s.trim()).filter(Boolean); }
export function hasKafka() { return brokers().length > 0; }
async function kafkaClient() {
    const { Kafka, logLevel } = await import('kafkajs');
    return new Kafka({ clientId: process.env.KAFKA_CLIENT_ID || 'sportfrenzy-node', brokers: brokers(), logLevel: logLevel.WARN });
}
export async function createKafkaPublisher() {
    const kafka = await kafkaClient(); const producer = kafka.producer({ allowAutoTopicCreation: false });
    await producer.connect();
    return {
        async publish(message) {
            await producer.send({ topic: TOPIC_FOR_KIND[message.kind], messages: [{
                    key: message.entityId, value: JSON.stringify(message), headers: { schemaVersion: '1.0' }
                }] });
        },
        close: () => producer.disconnect()
    };
}
export async function startKafkaConsumer(store) {
    const kafka = await kafkaClient();
    const consumer = kafka.consumer({ groupId: process.env.KAFKA_GROUP_ID || 'sportfrenzy-api-demo' });
    await consumer.connect();
    for (const topic of Object.values(TOPICS)) await consumer.subscribe({ topic, fromBeginning: false });
    await consumer.run({ eachMessage: async ({ message }) => {
            try { store.ingest(JSON.parse(message.value.toString('utf8'))); }
            catch (err) { console.error('Invalid Kafka update:', err.message); }
        } });
    return () => consumer.disconnect();
}
