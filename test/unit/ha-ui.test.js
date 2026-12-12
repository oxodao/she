'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const WEB = path.resolve(__dirname, '../../web');
let ts;
try {
    ts = require(require.resolve('typescript', { paths: [WEB] }));
} catch {
    // Like the Svelte routing tests, frontend model tests require web's optional development deps.
}

(ts ? describe : describe.skip)('Home Assistant browser state — actual frontend TypeScript', () => {
    let watchHaState, initialHaState, filterHaEntities, haFriendlyName;
    let source, emit, connection, view, browser, pending;
    const entity = (id = 'light.desk', state = 'on', name = 'Desk') => ({
        entity_id: id,
        state,
        attributes: { friendly_name: name },
        last_changed: '2026-12-12T12:00:00Z',
        last_updated: '2026-12-12T12:00:00Z',
        context: { id: 'ctx', parent_id: null, user_id: null },
    });
    const metadata = (overrides = {}) => ({ configured: true, status: 'ready', eventStatus: 'ready', eventError: null, ...overrides });
    const snapshot = (revision = 1, entities = [entity()], overrides = {}) => ({ ...metadata(), revision, entities, ...overrides });
    const batch = (revision, current, id = current?.entity_id ?? 'light.desk') => ({
        type: 'ha:entities',
        configured: true,
        revision,
        ts: Date.now(),
        changes: [{ entity_id: id, current, previous: null }],
    });
    const settle = async () => {
        await Promise.resolve();
        await Promise.resolve();
    };

    beforeAll(() => {
        const code = ts.transpileModule(fs.readFileSync(path.join(WEB, 'src/lib/ha-state.ts'), 'utf8'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
        }).outputText;
        const exports = {};
        vm.runInNewContext(code, { exports });
        ({ watchHaState, initialHaState, filterHaEntities, haFriendlyName } = exports);
    });

    beforeEach(() => {
        pending = [];
        view = initialHaState();
        source = {
            load: jest.fn(() => new Promise((resolve, reject) => pending.push({ resolve, reject }))),
            messages: jest.fn((handler) => {
                emit = handler;

                return jest.fn();
            }),
            connection: jest.fn((handler) => {
                connection = handler;
                handler(true);

                return jest.fn();
            }),
        };
        browser = watchHaState(source, (next) => {
            view = next;
        });
    });

    afterEach(() => browser.destroy());

    it('lets WS welcome and later metadata supersede in-flight REST without regressing entities or status', async () => {
        emit({ type: 'ha:snapshot', ...snapshot(4) });
        emit(batch(5, entity('light.desk', 'off')));
        emit({ type: 'ha:status', ...metadata({ status: 'stale', eventStatus: 'error', eventError: 'subscription_rejected' }) });
        pending[0].resolve(snapshot(1));
        await settle();
        expect(view.entities[0].state).toBe('off');
        expect(view.metadata).toMatchObject({ status: 'stale', eventStatus: 'error' });
        expect(view.loading).toBe(false);
    });

    it('reconciles live changes during REST-only hydration and keeps the last WS metadata', async () => {
        emit(batch(2, entity('light.desk', 'off')));
        emit(batch(3, entity('sensor.new', '12', 'Kitchen temperature')));
        emit(batch(4, null));
        emit({ type: 'ha:status', ...metadata({ eventStatus: 'error', eventError: 'timeout' }) });
        pending[0].resolve(snapshot(1));
        await settle();
        expect(view.entities).toEqual([entity('sensor.new', '12', 'Kitchen temperature')]);
        expect(view.metadata.eventStatus).toBe('error');
        expect(view.synchronized).toBe(true);
        // Duplicate/old frames must not resurrect the deleted entity.
        emit(batch(3, entity()));
        expect(view.entities).toHaveLength(1);
        emit(batch(5, entity('sensor.new', '13', 'Kitchen temperature')));
        expect(view.entities[0].state).toBe('13');
    });

    it('does not reapply changes already included in a newer REST snapshot', async () => {
        emit(batch(2, entity('light.desk', 'off')));
        pending[0].resolve(snapshot(3, [entity('light.desk', 'newer')]));
        await settle();
        expect(view.entities[0].state).toBe('newer');
    });

    it('keeps only the latest pending state per entity during a slow refresh', async () => {
        emit({ type: 'ha:snapshot', ...snapshot(1) });
        void browser.refresh();
        emit(batch(2, entity('light.desk', 'off')));
        emit(batch(3, entity('light.desk', 'on')));
        emit(batch(4, entity('light.desk', 'final')));
        pending[1].resolve(snapshot(1));
        await settle();
        expect(view.entities).toEqual([entity('light.desk', 'final')]);
        expect(view.synchronized).toBe(true);
    });

    it('marks revision gaps unsynchronized, resnapshots, and refuses an insufficient baseline', async () => {
        emit({ type: 'ha:snapshot', ...snapshot(1) });
        emit(batch(4, entity('light.desk', 'off')));
        expect(view.synchronized).toBe(false);
        expect(source.load).toHaveBeenCalledTimes(2);
        pending[1].resolve(snapshot(1));
        await settle();
        expect(view.entities[0].state).toBe('on');
        expect(view.error).toContain('synchronization interrupted');
        expect(view.synchronized).toBe(false);
        void browser.refresh();
        pending[2].resolve(snapshot(3));
        await settle();
        expect(view.entities[0].state).toBe('off');
        expect(view.synchronized).toBe(true);
        expect(view.error).toBe('');
    });

    it('replaces all entities on authoritative reconciliation, including missing/deleted entities', () => {
        emit({ type: 'ha:snapshot', ...snapshot(1, [entity(), entity('sensor.gone')]) });
        emit({ type: 'ha:snapshot', ...snapshot(2, [entity('sensor.new')]) });
        expect(view.entities.map((value) => value.entity_id)).toEqual(['sensor.new']);
        emit({ type: 'ha:snapshot', ...snapshot(1, [entity()]) });
        expect(view.entities.map((value) => value.entity_id)).toEqual(['sensor.new']);
        emit({ type: 'ha:snapshot', ...snapshot(3, []) });
        expect(view.entities).toEqual([]);
    });

    it('retains but marks offline cache stale, ignores old requests, and accepts reset revisions after restart', async () => {
        emit({ type: 'ha:snapshot', ...snapshot(50) });
        void browser.refresh();
        connection(false);
        expect(view.connected).toBe(false);
        expect(view.synchronized).toBe(false);
        expect(view.entities).toHaveLength(1);
        pending[1].resolve(snapshot(51, []));
        await settle();
        expect(view.entities).toHaveLength(1);
        connection(true);
        emit({ type: 'ha:snapshot', ...snapshot(1, [entity('sensor.restarted')]) });
        pending[2].resolve(snapshot(50));
        await settle();
        expect(view.entities.map((value) => value.entity_id)).toEqual(['sensor.restarted']);
        expect(view.connected && view.synchronized).toBe(true);
    });

    it('allows a REST-only offline view without claiming it is live; errors remain recoverable', async () => {
        connection(false);
        pending.at(-1).resolve(snapshot());
        await settle();
        expect(view.entities).toHaveLength(1);
        expect(view.connected).toBe(false);
        expect(view.synchronized).toBe(false);
        void browser.refresh();
        pending.at(-1).reject(new Error('private transport diagnostic'));
        await settle();
        expect(view.error).toBe('Could not load Home Assistant state.');
        expect(view.entities).toHaveLength(1);
        connection(true);
        emit({ type: 'ha:snapshot', ...snapshot() });
        expect(view.error).toBe('');
    });

    it('shows configured but invalid/offline metadata independently of MQTT and sheDB', async () => {
        pending[0].resolve(snapshot(0, [], { status: 'stale', eventStatus: 'stale' }));
        await settle();
        expect(view.metadata).toMatchObject({ configured: true, status: 'stale' });
        emit({ type: 'ha:snapshot', ...snapshot(0, [], { configured: false, status: 'disabled', eventStatus: 'disabled' }) });
        expect(view.metadata.configured).toBe(false);
    });

    it('cancels subscriptions and ignores late replies/frames after page teardown', async () => {
        browser.destroy();
        pending[0].resolve(snapshot());
        emit({ type: 'ha:snapshot', ...snapshot() });
        connection(true);
        await browser.refresh();
        await settle();
        expect(view.entities).toEqual([]);
        expect(source.messages.mock.results[0].value).toHaveBeenCalledTimes(1);
        expect(source.connection.mock.results[0].value).toHaveBeenCalledTimes(1);
        expect(source.load).toHaveBeenCalledTimes(1);
    });

    it('searches entity IDs and friendly names case-insensitively with multiple tokens', () => {
        const entities = [entity(), entity('sensor.room', '12', 'Kitchen temperature'), entity('sensor.no_name', '0', 42)];
        expect(filterHaEntities(entities, 'KITCHEN sensor')).toEqual([entities[1]]);
        expect(filterHaEntities(entities, 'light.desk')).toEqual([entities[0]]);
        expect(filterHaEntities(entities, '   ')).toEqual(entities);
        expect(filterHaEntities(entities, 'missing')).toEqual([]);
        expect(haFriendlyName(entities[2])).toBe('');
    });
});

(ts ? describe : describe.skip)('browser WebSocket connection lifecycle', () => {
    it('reports immediate availability, disconnect and reconnect, and releases lifecycle-only subscriptions', () => {
        jest.useFakeTimers();
        try {
            const sockets = [];
            class FakeSocket {
                static OPEN = 1;
                constructor() {
                    this.readyState = 0;
                    sockets.push(this);
                }
                send() {}
                open() {
                    this.readyState = 1;
                    this.onopen();
                }
                close() {
                    this.readyState = 3;
                    this.onclose();
                }
            }
            const code = ts.transpileModule(fs.readFileSync(path.join(WEB, 'src/lib/ws.ts'), 'utf8'), {
                compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
            }).outputText;
            const exports = {};
            vm.runInNewContext(code, {
                exports,
                WebSocket: FakeSocket,
                location: { protocol: 'http:', host: 'localhost' },
                fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve([]) }),
                setTimeout,
                clearTimeout,
            });
            const states = [];
            const unsubscribe = exports.subscribeConnection((connected) => states.push(connected));
            expect(states).toEqual([false]);
            expect(sockets).toHaveLength(1);
            sockets[0].open();
            expect(states).toEqual([false, true]);
            const lateStates = [];
            const removeLate = exports.subscribeConnection((connected) => lateStates.push(connected));
            expect(lateStates).toEqual([true]);
            sockets[0].close();
            expect(states).toEqual([false, true, false]);
            jest.advanceTimersByTime(3000);
            expect(sockets).toHaveLength(2);
            sockets[1].open();
            expect(states).toEqual([false, true, false, true]);
            removeLate();
            unsubscribe();
            jest.advanceTimersByTime(6000);
            expect(sockets[1].readyState).toBe(3);
            expect(sockets).toHaveLength(2);
            expect(states).toEqual([false, true, false, true]);
        } finally {
            jest.useRealTimers();
        }
    });
});
