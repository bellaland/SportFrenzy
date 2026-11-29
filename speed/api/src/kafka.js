
import { TOPICS } from './contract.js';

const TOPIC_FOR_KIND = {
    score: TOPICS.score,
    event: TOPICS.event,
    play: TOPICS.play
};

function brokers() {
    return (process.env.KAFKA_BROKERS || '')
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);
}

export function hasKafka() {
    return brokers().length > 0;
}

export async function kafkaClient() {
    const { Kafka, logLevel } =
        await import('kafkajs');

    const mode =
        process.env.KAFKA_AUTH_MODE || 'none';

    const config = {
        clientId:
            process.env.KAFKA_CLIENT_ID ||
            'sportfrenzy-node',

        brokers: brokers(),
        logLevel: logLevel.WARN,

        connectionTimeout: 10000,
        requestTimeout: 30000,

        retry: {
            retries: 5
        }
    };

    if (mode === 'msk-iam') {
        const { generateAuthToken } =
            await import(
                'aws-msk-iam-sasl-signer-js'
            );

        const region =
            process.env.AWS_REGION ||
            'us-east-2';

        config.ssl = true;

        config.sasl = {
            mechanism: 'oauthbearer',

            oauthBearerProvider: async () => {
                const token =
                    await generateAuthToken({
                        region
                    });

                return {
                    value: token.token
                };
            }
        };

    } else if (mode !== 'none') {
        throw new Error(
            'Unsupported KAFKA_AUTH_MODE'
        );
    }

    return new Kafka(config);
}

export async function createKafkaPublisher() {
    const kafka = await kafkaClient();

    const producer = kafka.producer({
        allowAutoTopicCreation: false
    });

    await producer.connect();

    return {
        async publish(message) {
            // Route all replay observations, including score
            // snapshots, to the same replay topic.
            const topic = message.isReplay
                ? TOPICS.play
                : TOPIC_FOR_KIND[message.kind];

            if (!topic) {
                throw new Error(
                    'Unsupported message topic'
                );
            }

            await producer.send({
                topic,
                acks: -1,

                messages: [{
                    key: message.entityId,

                    value: JSON.stringify(message),

                    headers: {
                        schemaVersion: '1.0'
                    }
                }]
            });
        },

        close: () => producer.disconnect()
    };
}

export async function startKafkaConsumer(store) {
    const kafka = await kafkaClient();

    const consumer = kafka.consumer({
        groupId:
            process.env.KAFKA_GROUP_ID ||
            'sportfrenzy-api-demo',

        allowAutoTopicCreation: false
    });

    await consumer.connect();

    try {
        for (const topic of
            new Set(Object.values(TOPICS))) {

            await consumer.subscribe({
                topic,

                fromBeginning:
                    process.env.KAFKA_FROM_BEGINNING
                        === 'true'
            });
        }

        await consumer.run({
            eachMessage: async ({ message }) => {
                if (!message.value) return;

                try {
                    store.ingest(
                        JSON.parse(
                            message.value.toString('utf8')
                        )
                    );
                } catch (error) {
                    console.error(
                        'Invalid Kafka update:',
                        error.message
                    );
                }
            }
        });

    } catch (error) {
        await consumer.disconnect();
        throw error;
    }

    return () => consumer.disconnect();
}
