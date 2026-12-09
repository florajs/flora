'use strict';

const events = require('node:events');
const http = require('node:http');
const stream = require('node:stream');
const streamConsumers = require('node:stream/consumers');
const timers = require('node:timers');
const zlib = require('node:zlib');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const nullLogger = require('abstract-logging');

const Server = require('../lib/server');

describe('Server#_sendResponse with a stream as response data', () => {
    let httpServer;
    let source; // stream that is sent as response to the current request
    let serverResponse; // http.ServerResponse of the current request

    before(async () => {
        const server = new Server(__filename); // config is not loaded, only _sendResponse is used
        server.log = nullLogger;
        httpServer = http.createServer((req, res) => {
            serverResponse = res;
            source = new stream.Readable({ read() {} });
            source.push('first chunk');
            server._sendResponse({ meta: { statusCode: 200, headers: {} }, data: source }, req, res);
        });
        httpServer.listen(0);
        await events.once(httpServer, 'listening');
    });

    after(() => {
        httpServer.closeAllConnections(); // a failed test may leave a connection open
        httpServer.close();
    });

    /** Sends a request and waits until the first chunk of the response has arrived. */
    async function requestFirstChunk(acceptEncoding = 'identity') {
        const request = http.get({ port: httpServer.address().port, headers: { 'accept-encoding': acceptEncoding } });
        const [response] = await events.once(request, 'response');
        await events.once(response, 'readable');
        return { request, response };
    }

    /** Aborts the request and waits until the server has noticed it (and pipeline() has cleaned up). */
    async function abort(request) {
        request.destroy();
        await events.once(serverResponse, 'close');
        await timers.promises.setImmediate();
    }

    it('sends the complete stream', { timeout: 1000 }, async () => {
        const { response } = await requestFirstChunk();

        source.push(', second chunk');
        source.push(null);

        assert.equal(await streamConsumers.text(response), 'first chunk, second chunk');
    });

    it('sends the complete stream gzip-compressed', { timeout: 1000 }, async () => {
        const { response } = await requestFirstChunk('gzip');

        source.push(', second chunk');
        source.push(null);

        assert.equal(response.headers['content-encoding'], 'gzip');
        assert.equal(await streamConsumers.text(response.pipe(zlib.createGunzip())), 'first chunk, second chunk');
    });

    it('destroys the source stream when the client aborts', { timeout: 1000 }, async () => {
        const { request } = await requestFirstChunk();

        await abort(request);

        assert.equal(source.destroyed, true);
    });

    it('destroys the source stream when the client aborts a compressed response', { timeout: 1000 }, async () => {
        const { request } = await requestFirstChunk('gzip');

        await abort(request);

        assert.equal(source.destroyed, true);
    });

    it('resets the connection (instead of throwing) when the source stream fails', { timeout: 1000 }, async () => {
        const { response } = await requestFirstChunk();

        source.destroy(new Error('source failed'));
        const [err] = await events.once(response, 'error');

        assert.equal(err.code, 'ECONNRESET');
    });
});
