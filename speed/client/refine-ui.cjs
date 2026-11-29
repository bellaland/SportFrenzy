const fs = require('node:fs');
const parser = require('@babel/parser');

const options = {
    sourceType: 'module',
    plugins: ['jsx']
};

function parse(source) {
    return parser.parse(source, options);
}

function collect(node, parent = null, result = []) {
    if (!node || typeof node !== 'object') return result;

    if (typeof node.type === 'string') {
        result.push({ node, parent });
    }

    for (const [key, value] of Object.entries(node)) {
        if (['loc', 'start', 'end'].includes(key)) continue;

        if (Array.isArray(value)) {
            for (const child of value) {
                collect(child, node, result);
            }
        } else if (value && typeof value === 'object') {
            collect(value, node, result);
        }
    }

    return result;
}

function tag(node) {
    return node?.openingElement?.name?.name;
}

function attr(node, name) {
    return node?.openingElement?.attributes
        ?.find(a => a.name?.name === name)
        ?.value?.value;
}

function label(node) {
    return (node?.children || [])
        .filter(n => n.type === 'JSXText')
        .map(n => n.value)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function change(file, description, transform) {
    const original = fs.readFileSync(file, 'utf8');

    try {
        const ast = parse(original);
        const nodes = collect(ast);
        const updated = transform(original, nodes);

        if (!updated || updated === original) {
            console.log('SKIPPED:', description);
            return;
        }

        // Do not install invalid JSX.
        parse(updated);

        const backup = file + '.before-final-ui.bak';

        if (!fs.existsSync(backup)) {
            fs.writeFileSync(backup, original);
        }

        fs.writeFileSync(file, updated);

        console.log('UPDATED:', description);

    } catch (error) {
        console.log('SKIPPED:', description);
        console.log(error.message);
    }
}

// 1. Remove Explore SportFrenzy profile card.
change(
    'src/account.jsx',
    'Remove Explore SportFrenzy',
    (s, nodes) => {
        const card = nodes
            .map(x => x.node)
            .filter(n =>
                n.type === 'JSXElement' &&
                ['div', 'article', 'section'].includes(tag(n)) &&
                s.slice(n.start, n.end)
                    .includes('Explore SportFrenzy') &&
                s.slice(n.start, n.end)
                    .includes('Continue exploring')
            )
            .sort((a, b) =>
                (a.end - a.start) - (b.end - b.start)
            )[0];

        if (!card) return s;

        return s.slice(0, card.start) +
            s.slice(card.end);
    }
);

// 2. Remove duplicate review form from Live.
change(
    'src/main.jsx',
    'Remove duplicate game review form',
    (s, nodes) => {
        const matches = nodes
            .map(x => x.node)
            .filter(n =>
                n.type === 'JSXElement' &&
                tag(n) === 'Feedback'
            )
            .sort((a, b) => b.start - a.start);

        for (const n of matches) {
            s = s.slice(0, n.start) +
                '<></>' +
                s.slice(n.end);
        }

        return s;
    }
);

// 3. Use existing historical game cards
//    when no live games are available.
change(
    'src/main.jsx',
    'Latest available scores fallback',
    (s, nodes) => {
        if (s.includes('sf-final-score-fallback')) {
            return s;
        }

        const elements = nodes
            .map(x => x.node)
            .filter(n => n.type === 'JSXElement');

        const history = elements.find(n =>
            tag(n) === 'Panel' &&
            s.slice(n.openingElement.start,
                    n.openingElement.end)
                .match(
                    /Latest historical results|Latest available final scores/
                )
        );

        const livePanel = elements.find(n =>
            tag(n) === 'Panel' &&
            attr(n, 'title') === 'Games in progress'
        );

        if (!history || !livePanel) return s;

        const notice = elements.find(n =>
            n.start > livePanel.start &&
            n.end < livePanel.end &&
            tag(n) === 'Notice' &&
            /No live games/.test(label(n))
        );

        if (!notice) return s;

        const body = s.slice(
            history.openingElement.end,
            history.closingElement.start
        );

        const replacement = `
            <div className="sf-final-score-fallback">
                <h3>Latest available final scores</h3>
                <p className="muted">
                    No games are currently reported live.
                    Showing the latest recorded results.
                </p>
                ${body}
            </div>
        `;

        s = s.slice(0, notice.start) +
            replacement +
            s.slice(notice.end);

        s = s.replace(
            'title="Games in progress"',
            'title="MLB scores"'
        );

        return s;
    }
);

// 4. Hide empty Game updates panel.
//    Preserve the separate schedule overview.
change(
    'src/main.jsx',
    'Hide empty activity panel',
    (s, nodes) => {
        if (s.includes('sf-hide-empty-activity')) {
            return s;
        }

        const panel = nodes
            .map(x => x.node)
            .find(n =>
                n.type === 'JSXElement' &&
                tag(n) === 'Panel' &&
                attr(n, 'title') === 'Game updates'
            );

        const live = nodes
            .map(x => x.node)
            .find(n =>
                n.type === 'FunctionDeclaration' &&
                n.id?.name === 'Live'
            );

        if (!panel || !live ||
            panel.start < live.start ||
            panel.end > live.end) {
            return s;
        }

        const entry = nodes.find(x => x.node === panel);
        const parent = entry?.parent;

        const condition =
            '(live.activity || []).length > 0';

        const replacement = `
            (${condition} ?
                ${s.slice(panel.start, panel.end)}
                : null /* sf-hide-empty-activity */)
        `;

        const inJSX = [
            'JSXElement',
            'JSXFragment'
        ].includes(parent?.type);

        return s.slice(0, panel.start) +
            (inJSX ? '{' + replacement + '}' : replacement) +
            s.slice(panel.end);
    }
);

// 5. Put game selection and review editor
//    beside each other.
change(
    'src/account.jsx',
    'Two-column review workspace',
    (s, nodes) => {
        if (s.includes('className="fan-review-workspace"')) {
            return s;
        }

        const elements = nodes
            .map(x => x.node)
            .filter(n =>
                n.type === 'JSXElement' ||
                n.type === 'JSXFragment'
            );

        for (const parent of elements) {
            const children = parent.children || [];

            const browserIndex = children.findIndex(n =>
                n.type === 'JSXElement' &&
                s.slice(n.start, n.end)
                    .includes('Find a game') &&
                s.slice(n.start, n.end)
                    .includes('Team or matchup')
            );

            if (browserIndex < 0) continue;

            const browser = children[browserIndex];

            const editor = children
                .slice(browserIndex + 1)
                .find(n =>
                    ['JSXElement', 'JSXExpressionContainer']
                        .includes(n.type) &&
                    /rating|comment|review/i.test(
                        s.slice(n.start, n.end)
                    )
                );

            if (!editor) continue;

            const between = s.slice(
                browser.end, editor.start
            );

            if (between.trim()) continue;

            const replacement = `
                <div className="fan-review-workspace">
                    <div className="fan-game-browser">
                        ${s.slice(browser.start, browser.end)}
                    </div>
                    <div className="fan-review-editor">
                        ${s.slice(editor.start, editor.end)}
                        {!selected && <div className="fan-panel">
                            <h2>Your game review</h2>
                            <p>Select a game to leave a review.</p>
                        </div>}
                    </div>
                </div>
            `;

            return s.slice(0, browser.start) +
                replacement +
                s.slice(editor.end);
        }

        return s;
    }
);

console.log('UI refinement checks finished.');
