'use strict';

const express = require('express');
const { broadcast, setWelcomeProvider } = require('./log-ws');

const router = express.Router();
let _client = null;
let _configured = false;
let _observer;

function metadata() {
    return {
        configured: _configured,
        ...(_client?.metadata() ?? { status: _configured ? 'stale' : 'disabled', eventStatus: _configured ? 'stale' : 'disabled', eventError: null }),
    };
}

function snapshot() {
    return { ...(_client?.snapshot() ?? { revision: 0, entities: [] }), ...metadata() };
}

function init(client, configured) {
    _observer?.cancel();
    _client = client;
    _configured = configured;
    _observer = client?.observe((message) => broadcast({ ...message, configured: _configured }));
}

setWelcomeProvider(() => ({ type: 'ha:snapshot', ...snapshot() }));
router.get('/status', (_req, res) => res.json(metadata()));
router.get('/state', (_req, res) => res.json(snapshot()));

module.exports = { router, init, metadata };
