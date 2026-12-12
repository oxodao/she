<script lang="ts">
    import { onMount } from 'svelte';
    import { fetchHaState, type HaMessage } from '../lib/api.js';
    import { subscribeConnection, subscribeWs } from '../lib/ws.js';
    import { filterHaEntities, haFriendlyName, initialHaState, watchHaState } from '../lib/ha-state.js';

    let view = $state(initialHaState());
    let query = $state('');
    let refresh = $state<(() => Promise<void>) | null>(null);
    const filtered = $derived(filterHaEntities(view.entities, query));
    const current = $derived(view.connected && view.synchronized && view.metadata?.status === 'ready');
    const eventsCurrent = $derived(view.connected && view.metadata?.eventStatus === 'ready');
    const eventErrors = {
        subscription_rejected: 'Home Assistant rejected the automation event subscription. Check token permissions.',
        timeout: 'Home Assistant did not acknowledge the automation event subscription.',
        invalid_event: 'Home Assistant sent a malformed automation event.',
    };

    onMount(() => {
        const browser = watchHaState({
            load: fetchHaState,
            messages: (handler) => {
                const unsubs = ['ha:snapshot', 'ha:status', 'ha:entities'].map((type) =>
                    subscribeWs(type, (message) => handler(message as HaMessage)),
                );

                return () => unsubs.forEach((unsubscribe) => unsubscribe());
            },
            connection: subscribeConnection,
        }, (state) => { view = state; });
        refresh = browser.refresh;

        return () => {
            browser.destroy();
            refresh = null;
        };
    });
</script>

<section class="ha-page" aria-label="Home Assistant">
    <header class="toolbar">
        <h1>Home Assistant</h1>
        <span class="count">{filtered.length} / {view.entities.length} entities</span>
        <span class="spacer"></span>
        <button onclick={() => refresh?.()} disabled={view.loading}>Refresh</button>
    </header>

    <div class="statuses" role="status">
        <span class="badge" class:ok={view.connected}>Browser: {view.connected ? 'connected' : 'offline / reconnecting'}</span>
        <span class="badge" class:ok={current}>
            HA states: {view.metadata?.status ?? 'loading'}{#if !current && view.metadata?.status === 'ready'} (not live){/if}
        </span>
        <span class="badge" class:ok={eventsCurrent}>
            Automation events: {view.metadata?.eventStatus ?? 'loading'}{#if !view.connected && view.metadata?.eventStatus === 'ready'} (not live){/if}
        </span>
    </div>

    {#if view.error}
        <p class="notice error" role="alert">{view.error}</p>
    {/if}
    {#if view.metadata?.configured === false}
        <p class="notice">Home Assistant is not configured. Add <code>homeAssistant</code> to the daemon configuration and restart she.</p>
    {:else if !current}
        <p class="notice">
            {#if view.entities.length}
                <strong>Stale cache — these states are not confirmed current.</strong>
            {:else if view.loading || view.metadata?.status === 'loading'}
                Waiting for a complete Home Assistant snapshot.
            {:else}
                No synchronized Home Assistant states are available.
            {/if}
            {#if !view.connected}
                The browser is not receiving live daemon updates.
            {:else if view.loading || !view.synchronized}
                Synchronizing with the daemon.
            {:else if view.metadata?.status === 'stale'}
                Check the HA connection, configuration and token secret; configuration changes require a daemon restart.
            {/if}
        </p>
    {/if}
    {#if view.metadata?.eventError}
        <p class="notice error">
            {eventErrors[view.metadata.eventError]}
            States and actions are independent. Events will be retried on the next HA reconnect.
        </p>
    {/if}

    <div class="search">
        <label for="ha-entity-search">Search entities</label>
        <input id="ha-entity-search" type="search" placeholder="Entity ID or friendly name…" bind:value={query} />
    </div>

    <div class="entity-list" aria-label="Home Assistant entities" aria-busy={view.loading}>
        {#if !filtered.length}
            <p class="empty">
                {#if view.entities.length}No entities match your search.
                {:else if current}Home Assistant has no entities.
                {:else if view.loading}Loading entities…
                {:else}No cached entities.{/if}
            </p>
        {/if}
        {#each filtered as entity (entity.entity_id)}
            <details class="entity">
                <summary>
                    <span class="identity">
                        <code>{entity.entity_id}</code>
                        {#if haFriendlyName(entity)}<span class="name">{haFriendlyName(entity)}</span>{/if}
                    </span>
                    <span class="state" class:unavailable={entity.state === 'unavailable' || entity.state === 'unknown'}>{entity.state}</span>
                </summary>
                <div class="entity-detail">
                    <dl>
                        <dt>Last changed (HA)</dt><dd><time datetime={entity.last_changed}>{entity.last_changed}</time></dd>
                        <dt>Last updated (HA)</dt><dd><time datetime={entity.last_updated}>{entity.last_updated}</time></dd>
                    </dl>
                    <h2>Attributes</h2>
                    <pre>{JSON.stringify(entity.attributes, null, 2)}</pre>
                    <h2>Context</h2>
                    <pre>{JSON.stringify(entity.context, null, 2)}</pre>
                </div>
            </details>
        {/each}
    </div>
</section>

<style>
    .ha-page { display: flex; flex-direction: column; height: 100%; min-height: 0; color: var(--fg); font-size: 12px; }
    .toolbar { display: flex; align-items: center; gap: 12px; padding: 8px 12px; border-bottom: 1px solid var(--border-sub); flex-shrink: 0; }
    h1 { margin: 0; font-size: 14px; color: var(--fg-text); }
    .count, .name, dt { color: var(--fg-muted); }
    .spacer { flex: 1; }
    button { background: none; border: 1px solid var(--border); color: var(--fg); border-radius: 3px; padding: 3px 10px; cursor: pointer; font: inherit; }
    button:disabled { opacity: 0.5; cursor: default; }
    .statuses { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px 12px 4px; }
    .badge { border: 1px solid var(--border); border-radius: 10px; padding: 2px 8px; color: var(--fg-warn, #d19a66); }
    .badge.ok { color: var(--fg-ok, #7c7); }
    .notice { margin: 6px 12px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 3px; line-height: 1.5; color: var(--fg-warn, #d19a66); }
    .notice.error { color: var(--fg-err, #e74c3c); }
    .search { display: flex; align-items: center; gap: 10px; padding: 10px 12px; }
    input { flex: 1; max-width: 560px; min-width: 160px; background: var(--bg-input, var(--bg-app)); color: var(--fg-text); border: 1px solid var(--border); border-radius: 3px; padding: 5px 8px; font: inherit; }
    .entity-list { flex: 1; min-height: 0; overflow: auto; padding: 0 12px 12px; }
    .entity { border-bottom: 1px solid var(--border-sub); }
    summary { display: flex; align-items: center; gap: 12px; padding: 8px 6px; cursor: pointer; list-style: none; }
    summary::before { content: '▸'; color: var(--fg-muted); }
    details[open] > summary::before { content: '▾'; }
    summary:hover { background: var(--bg-hover, rgba(128,128,128,0.08)); }
    summary:focus-visible, button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .identity { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; overflow-wrap: anywhere; }
    .state { max-width: 40%; overflow-wrap: anywhere; color: var(--fg-text); font-family: var(--font-mono, monospace); }
    .state.unavailable { color: var(--fg-warn, #d19a66); }
    code { font-family: var(--font-mono, monospace); color: var(--accent); }
    .entity-detail { padding: 0 24px 12px; }
    dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 5px 12px; }
    dd { margin: 0; overflow-wrap: anywhere; font-family: var(--font-mono, monospace); }
    h2 { font-size: 12px; margin: 12px 0 6px; }
    pre { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; padding: 8px; background: var(--bg-input, var(--bg-app)); border: 1px solid var(--border-sub); border-radius: 3px; font-size: 11px; }
    .empty { color: var(--fg-muted); padding: 8px 0; }
</style>
