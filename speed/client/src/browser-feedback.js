export const browserFeedbackEnabled =
    import.meta.env.PROD &&
    import.meta.env.VITE_BROWSER_FEEDBACK === 'true';

const summary = review => ({
    enabled: true,
    responses: review ? 1 : 0,
    averageRating: review?.rating ?? null,
    mode: 'browser_local'
});

export async function browserFeedback(
    route,
    token,
    options,
    verifyUser
) {
    const url = new URL(route, location.origin);
    const entityId =
        url.searchParams.get('entityId') || '';

    if (!token) {
        if (url.pathname === '/api/feedback/summary') {
            return summary(null);
        }

        throw new Error('Sign in to continue');
    }

    // Verify the signed-in account through the API.
    const user = await verifyUser(token);

    if (!user?.sub) {
        throw new Error('Sign in to continue');
    }

    const storageKey =
        `sportfrenzy:local-reviews:v1:${user.sub}`;

    const records = JSON.parse(
        localStorage.getItem(storageKey) || '[]'
    );

    if (url.pathname === '/api/feedback/summary') {
        return summary(
            records.find(row => row.entityId === entityId)
        );
    }

    if (url.pathname === '/api/feedback/me') {
        const data = records
            .filter(row =>
                !entityId || row.entityId === entityId
            )
            .sort((a, b) =>
                b.createdAt.localeCompare(a.createdAt)
            )
            .map(row => ({
                ...row,
                summary: summary(row)
            }));

        return { data, total: data.length };
    }

    if (
        url.pathname === '/api/feedback' &&
        options.method === 'POST'
    ) {
        const value = JSON.parse(options.body || '{}');

        if (
            !/^[A-Za-z0-9:._|-]{3,256}$/.test(
                value.entityId || ''
            ) ||
            !Number.isInteger(value.rating) ||
            value.rating < 1 ||
            value.rating > 5 ||
            typeof value.comment !== 'string' ||
            value.comment.length > 280
        ) {
            throw new Error('Invalid review');
        }

        const record = {
            id: crypto.randomUUID(),
            entityId: value.entityId,
            gameName: value.gameName || null,
            gameDate: value.gameDate || null,
            rating: value.rating,
            comment: value.comment.trim(),
            createdAt: new Date().toISOString()
        };

        const next = records.filter(
            row => row.entityId !== record.entityId
        );

        next.push(record);

        localStorage.setItem(
            storageKey,
            JSON.stringify(next)
        );

        return {
            ...summary(record),
            myReview: record
        };
    }

    throw new Error('Unsupported feedback operation');
}
