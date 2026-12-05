'use strict';

// eslint-disable-next-line n/no-deprecated-api -- script callbacks use the daemon's domains
const domain = require('domain');
const haSandbox = require('../../src/sandbox/ha-sandbox');

describe('she.ha sandbox delegation and unload hooks', () => {
    it('exposes only the read-only API and is inactive without a configured integration', () => {
        const she = {};
        const onUnload = jest.fn();
        haSandbox(she, { onUnload });
        expect(Object.keys(she.ha).sort()).toEqual(['getState', 'status', 'sub']);
        expect(she.ha.status()).toBe('disabled');
        expect(she.ha.getState('light.desk')).toBeUndefined();
        const callback = jest.fn();
        const handle = she.ha.sub('light.desk', callback);
        expect(Object.keys(handle)).toEqual(['cancel']);
        handle.cancel();
        handle.cancel();
        expect(callback).not.toHaveBeenCalled();
        expect(onUnload).not.toHaveBeenCalled();
        expect(() => she.ha.sub('light.desk', null)).toThrow('she.ha.sub: callback is not a function');
    });

    it.each(['disabled', 'loading', 'ready', 'stale'])('delegates %s status and reads without another cache or copy layer', (status) => {
        const she = {};
        const record = { entity_id: 'light.desk' };
        const ha = { status: () => status, getState: jest.fn(() => record), sub: () => undefined };
        haSandbox(she, { ha });
        expect(she.ha.status()).toBe(status);
        expect(she.ha.getState('light.desk')).toBe(record);
        expect(ha.getState).toHaveBeenCalledWith('light.desk');
        expect(() => she.ha.sub('light.desk', () => {}).cancel()).not.toThrow();
    });

    it('registers cleanup and removes that hook on idempotent manual cancellation', () => {
        const she = {};
        const hooks = new Set();
        const upstreamCancel = jest.fn();
        const ha = { sub: jest.fn(() => ({ cancel: upstreamCancel })) };
        haSandbox(she, {
            ha,
            onUnload: (fn) => {
                hooks.add(fn);

                return () => hooks.delete(fn);
            },
        });
        const callback = jest.fn();
        const handle = she.ha.sub('light.desk', callback);
        expect(hooks.size).toBe(1);
        const deliver = ha.sub.mock.calls[0][1];
        const previous = { state: 'on' };
        deliver(undefined, previous);
        expect(callback).toHaveBeenCalledWith(undefined, previous);
        handle.cancel();
        handle.cancel();
        expect(upstreamCancel).toHaveBeenCalledTimes(1);
        expect(hooks.size).toBe(0);

        const next = she.ha.sub('light.desk', callback);
        for (const unload of hooks) {
            unload();
        }
        next.cancel();
        expect(hooks.size).toBe(0);
        expect(upstreamCancel).toHaveBeenCalledTimes(2);
    });

    it('keeps script hooks and cancellation handles independent', () => {
        const she = {};
        const hooks = [];
        const cancels = [];
        haSandbox(she, {
            ha: {
                sub: () => {
                    const cancel = jest.fn();
                    cancels.push(cancel);

                    return { cancel };
                },
            },
            onUnload: (fn) => hooks.push(fn), // existing modules also run with hooks that return no remover
        });
        const a = she.ha.sub('light.desk', () => {});
        she.ha.sub('light.desk', () => {});
        a.cancel();
        expect(cancels[0]).toHaveBeenCalledTimes(1);
        expect(cancels[1]).not.toHaveBeenCalled();
        for (const unload of hooks) {
            unload();
        }
        expect(cancels[0]).toHaveBeenCalledTimes(1);
        expect(cancels[1]).toHaveBeenCalledTimes(1);
    });

    it('binds callbacks to the script domain and forwards synchronous errors before HaClient can swallow them', () => {
        const scriptDomain = domain.create();
        const errors = [];
        scriptDomain.on('error', (error) => errors.push(error));
        const ha = { sub: jest.fn(() => ({ cancel() {} })) };
        const she = {};
        haSandbox(she, { ha, scriptDomain });
        const error = new Error('HA script callback failed');
        const callback = jest.fn(() => {
            expect(process.domain).toBe(scriptDomain);
            throw error;
        });
        she.ha.sub('light.desk', callback);
        const deliver = ha.sub.mock.calls[0][1];
        const priorDomain = process.domain;
        expect(() => deliver({ state: 'off' }, { state: 'on' })).not.toThrow();
        expect(callback).toHaveBeenCalledWith({ state: 'off' }, { state: 'on' });
        expect(errors).toEqual([error]);
        expect(process.domain ?? null).toBe(priorDomain ?? null);
    });
});
