import {
    setImmediate as yieldToEventLoop
} from 'node:timers/promises';

import { fetchLeagueSchedule } from './mlb-schedule.js';
import { createUpdate } from './contract.js';
import { ChangeDetector, chicagoDate, fetchSportstats, fetchTicketmaster } from './providers.js';

export function createPoller({ publish, env = process.env, now = () => new Date(),
                                 loadTicketmaster = fetchLeagueSchedule, loadSportstats = fetchSportstats, onChange = () => {} }) {
    const detector = new ChangeDetector();

    const scheduleEnabled =
        env.ENABLE_MLB_SCHEDULE === 'true' ||
        Boolean(env.TICKETMASTER_API_KEY);

    const periods = {
        score: Math.max(1800000, Number(env.SCORE_POLL_MS) || 3600000),
        event: Math.max(600000, Number(env.EVENT_POLL_MS) || 1800000)
    };
    const quotaCap = Math.min(80, Math.max(1, Number(env.SPORTSTATS_DAILY_BUDGET) || 35));
    const status = {
        ticketmaster: { configured: Boolean(env.TICKETMASTER_API_KEY), lastAttempt: null, lastSuccess: null, count: 0, updates: 0, error: null },
        sportstats: { configured: Boolean(env.SPORTSTATS_API_KEY), lastAttempt: null, lastSuccess: null, count: 0, updates: 0, queryDate: null, error: null }
    };
    let day = ''; let used = 0; let scoreBusy = false; let eventBusy = false;
    let timers = [];
    let scheduleInitialized = false;

    const emit = async (
        records,
        initialScheduleLoad = false
    ) => {
        let count = 0;
        let processed = 0;

        for (const record of records) {

            // Allow HTTP requests, timers and SSE
            // writes to progress during large polls.
            processed++;

            if (processed % 50 === 0) {
                await yieldToEventLoop();
            }
            if (!detector.isNew(record)) continue;

            const message = createUpdate(record);

            if (
                initialScheduleLoad &&
                record.kind === 'event'
            ) {
                message.initialObservation = true;
            }

            await publish(message);

            // Mark as delivered only after publishing succeeds.
            detector.remember(record);

            count++;
        }
        return count;
    };
    async function scores(dateOverride = '') {
        if (scoreBusy || !env.SPORTSTATS_API_KEY) return;
        const currentDay = now().toISOString().slice(0, 10);
        if (day !== currentDay) { day = currentDay; used = 0; }
        if (used >= quotaCap) { status.sportstats.error = 'Local daily SportStats request budget exhausted'; onChange(); return; }
        scoreBusy = true; used++;
        const queryDate = dateOverride || env.SCORE_DATE_OVERRIDE || chicagoDate(now());
        status.sportstats.lastAttempt = now().toISOString();
        status.sportstats.queryDate = queryDate;
        try {
            const rows = await loadSportstats(queryDate, env.SPORTSTATS_API_KEY, env.MLB_LEAGUE_CODE || 'l2k4');
            status.sportstats.count = rows.length;
            status.sportstats.updates = await emit(rows);
            status.sportstats.lastSuccess = now().toISOString();
            status.sportstats.error = null;
            console.log(`SportStats ${queryDate}: ${rows.length} MLB games, ${status.sportstats.updates} new updates`);
        } catch (e) {
            status.sportstats.error = e.message; console.error('SportStats:', e.message);
        } finally { scoreBusy = false; onChange(); }
    }
    async function events() {
        if (eventBusy || !scheduleEnabled) return;
        eventBusy = true;
        status.ticketmaster.lastAttempt = now().toISOString();
        try {
            const rows = await loadTicketmaster(env.TICKETMASTER_KEYWORD || 'MLB', env.TICKETMASTER_API_KEY);
            status.ticketmaster.count = rows.length;
            status.ticketmaster.updates =
                await emit(
                    rows,
                    !scheduleInitialized
                );

            if (rows.length > 0) {
                scheduleInitialized = true;
            }
            status.ticketmaster.lastSuccess = now().toISOString();
            status.ticketmaster.error = null;
            console.log(`Ticketmaster: ${rows.length} events, ${status.ticketmaster.updates} new updates`);
        } catch (e) {
            status.ticketmaster.error = e.message; console.error('Ticketmaster:', e.message);
        } finally { eventBusy = false; onChange(); }
    }
    let providerQueue = Promise.resolve();

    const queuePoll = (task) => {
        providerQueue = providerQueue
            .then(() => task())
            .catch((error) => {
                console.error('Provider polling queue:', error.message);
            });

        return providerQueue;
    };

    const start = () => {
        // Avoid registering duplicate polling intervals.
        if (timers.length > 0) return;

        if (env.SPORTSTATS_API_KEY) {
            void queuePoll(() => scores());

            timers.push(
                setInterval(
                    () => void queuePoll(() => scores()),
                    periods.score
                )
            );
        }

        if (scheduleEnabled) {
            void queuePoll(() => events());

            timers.push(
                setInterval(
                    () => void queuePoll(() => events()),
                    periods.event
                )
            );
        }
    };
    return { start, scores, events, status: () => ({ ...status, scoreRequestsToday: used, scoreBudgetPerDay: quotaCap }),
        stop: () => { for (const timer of timers) clearInterval(timer); timers = []; } };
}

