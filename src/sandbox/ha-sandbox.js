'use strict';

module.exports = function (she, ctx = {}) {
    const { ha, scriptDomain, onUnload } = ctx;

    she.ha = {
        getState: (entityId) => ha?.getState(entityId),
        status: () => ha?.status() ?? 'disabled',

        sub(entityId, callback) {
            if (typeof callback !== 'function') {
                throw new TypeError('she.ha.sub: callback is not a function');
            }

            const deliver = (current, previous) => {
                try {
                    callback(current, previous);
                } catch (error) {
                    if (!scriptDomain) {
                        throw error;
                    }
                    // HaClient isolates subscribers with its own catch. Forward script errors
                    // here, inside the bound call, so the script domain still handles them.
                    scriptDomain.emit('error', error);
                }
            };

            const bound = scriptDomain ? scriptDomain.bind(deliver) : deliver;

            const subscription = ha?.sub(entityId, bound);
            if (!subscription) {
                return { cancel() {} };
            }

            let cancelled = false;
            let removeUnloadHook;

            const cancel = () => {
                if (cancelled) {
                    return;
                }

                cancelled = true;
                subscription.cancel();

                if (typeof removeUnloadHook === 'function') {
                    removeUnloadHook();
                }
            };

            if (typeof onUnload === 'function') {
                removeUnloadHook = onUnload(cancel);
            }

            return { cancel };
        },
    };
};
