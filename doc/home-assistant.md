# Home Assistant — read-only state access

`she.ha` reads and follows entities from a Home Assistant instance. One daemon-owned WebSocket and one unfiltered `subscribe_entities` subscription serve every script; HA's permissions determine which entities are visible. MQTT and sheDB are not required.

This is separate from [`she.home`](home-model.md), which uses MQTT discovery. It does not import entities into the home model, call HA services/actions, or persist the HA cache.

## Configuration

### Access token

Create a long-lived access token in your Home Assistant user profile. In she's **Secrets** tab, store it in the group `homeassistant`, in a field named `token`. Keep the field marked **secret**, not plain.

The resulting reference is `homeassistant/token`. The token itself does not belong in the configuration or in a script. See [Secrets](sandbox-api.md#shesecrets) if you prefer to manage it through the CLI.

### Connection

Add `homeAssistant` to your existing daemon configuration:

```json
{
    "homeAssistant": {
        "url": "http://homeassistant.local:8123",
        "tokenSecret": "homeassistant/token"
    }
}
```

| Key           | Value                                                         |
| ------------- | ------------------------------------------------------------- |
| `url`         | Your Home Assistant base URL. Prefer HTTPS when available.     |
| `tokenSecret` | The `group/field` reference of the token stored in **Secrets**. |

The default configuration file is `~/.she/config/config.json`. With `--data-dir`, it is `<data-dir>/config/config.json`; `--config` can select another file. There is no dedicated HA configuration form.

Restart the daemon after changing the connection settings or the token. Reloading a script is not enough.

## Status and synchronization

`she.ha.status()` returns the integration status, also available as `/she/status.homeAssistant`:

| Status     | Meaning                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `disabled` | No `homeAssistant` configuration, including an empty JSON block `{}`.                                                                                         |
| `loading`  | Connection started; waiting for the first complete snapshot.                                                                                                  |
| `ready`    | Connected and the subscription snapshot has been applied, even if it is empty.                                                                                |
| `stale`    | Connection/authentication failure, reconnection, invalid configuration, or an unavailable token secret (missing, locked, invalid reference, or marked plain). |

HA never gates daemon startup. Connection failures retry with exponential delays capped at 30 seconds; configuration/secret problems require correction and restart. During reconnection the previous cache remains readable but **stale**, until the new snapshot arrives. A daemon restart starts with an empty cache.

- The **first snapshot is silent**, including an empty one: its initial entities do not trigger callbacks.
- Later additions and changes do notify subscribers. Partial updates preserve untouched fields and remove attributes explicitly deleted by HA.
- Each reconnect snapshot is authoritative: missing entities are removed. Only records that differ from the cache notify, comparing state, attributes, context **and timestamps**.
- The entire cache is reconciled, and status is `ready`, before those callbacks run; reads of other entities already see the new snapshot.
- Subscriptions do not replay the current value when registered, even after `ready`. They are not status-change notifications. Read explicitly when you need the current state; first hydration alone will not call your callback.
- SIGINT/SIGTERM stop the connection and cancel its timers.

## Script API

### `she.ha.getState(entityId)`

Synchronous: returns an independent deep copy, or `undefined` if the entity is unknown, deleted, not yet hydrated, or the integration is disabled. A stale record can still be returned: check `status()` separately.

The record has this shape, **not** MQTT's `{ val, ts, lc }` wrapper:

```json
{
    "entity_id": "light.desk",
    "state": "on",
    "attributes": { "brightness": 128, "friendly_name": "Desk" },
    "last_changed": "2026-12-05T12:00:00.125Z",
    "last_updated": "2026-12-05T12:00:05.250Z",
    "context": { "id": "example-context", "parent_id": null, "user_id": null }
}
```

`state` is an HA string; `"unknown"` and `"unavailable"` are entity states, not `undefined` or an integration status. Attributes are HA-provided values. Context IDs are strings or `null`.

Both timestamps come from HA, represented as UTC ISO strings with millisecond precision. `last_changed` tracks the state string; `last_updated` also advances for attribute changes. On a full state, an omitted update time inherits the change time; a new change time also sets the update time. Partial updates otherwise preserve omitted timestamps. Internally, the shared StateStore uses `ha::<entity_id>` keys with `val` holding this record and `ts`/`lc` holding those HA update/change times as epoch milliseconds, not local receipt times. These entries are not persisted or exported as MQTT state.

```js
const status = she.ha.status();
const light = she.ha.getState('light.desk');

if (status !== 'ready') {
    she.warn('HA state is not current:', status);
} else if (light === undefined) {
    she.info('light.desk is not known to HA');
} else {
    she.info('Desk:', light.state, 'brightness:', light.attributes.brightness);
}
```

### `she.ha.sub(entityId, callback)`

Follows one exact entity ID, including one not yet known. Calls `callback(current, previous)` with independent deep copies for each subscriber. An addition has `previous === undefined`; deletion delivers `(undefined, previous)`. Mutating returned records, nested attributes, or callback arguments affects neither HA, the cache, nor another subscriber.

```js
const follow = she.ha.sub('light.desk', (current, previous) => {
    if (current === undefined) {
        she.info('Desk entity removed; previous state:', previous?.state);

        return;
    }

    // Attribute-only changes also arrive while state stays "on".
    she.info('Desk:', current.state, 'brightness:', current.attributes.brightness);
});
```

The first snapshot does not invoke this callback. The read example above reports only the cache at that moment; if it runs during `loading`, read again after synchronization when you need an initial value.

The handle exposes only `cancel()`. To stop following manually:

```js
follow.cancel();
follow.cancel(); // Safe to call more than once.
```

Callbacks run in the script's domain. Saving/reloading, stopping, or deleting a script cancels its subscriptions automatically. Manual cancellation also removes its unload hook. Other scripts keep their subscriptions and the shared HA connection. When disabled, `sub()` returns an inert cancellable handle without calling the callback, and `getState()` returns `undefined`.

## Security and implementation choice

`she.ha` exposes neither the token nor connection internals or action methods. It is **not a security boundary for scripts**: scripts are trusted code with the daemon's privileges and can already read `she.secrets.get('homeassistant/token')`. Protect script editing and the secrets key; see [Security](security.md#secrets).

Use a dedicated HA account with the least privileges needed. The integration only reads states, but this does not restrict what its token could do through other HA clients. Use a base URL without embedded credentials, query strings, or fragments; the client rejects these.

The client uses the existing `ws` dependency. Published `home-assistant-js-websocket` **9.9.0** was evaluated using a local WebSocket test server: its public API did not cancel stalled authentication, closing left retry/collection teardown timers pending, and some remote payloads escaped through warnings or unhandled subscription rejections. Those version-specific findings motivated the small custom client; reconsider the official library when those lifecycle and diagnostic guarantees are available. Current validation uses simulated HA servers, not a live installation.
