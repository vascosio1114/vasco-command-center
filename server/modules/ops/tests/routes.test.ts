import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';

import express from 'express';
import type { Request, Response } from 'express';

import { createOpsRouter } from '../ops.routes.js';
import { createOpsService } from '../ops.service.js';
test('every ops route rejects unauthenticated requests before service calls, without a listening server', async () => {
    // A test-only signing value prevents auth import from opening an installation database.
    process.env.JWT_SECRET = 'ops-route-test-only';
    process.env.VITE_IS_PLATFORM = 'false';
    const { authenticateToken } = await import('../../auth/index.js');
    const app = express();
    let called = false;
    app.use('/api/ops', authenticateToken, createOpsRouter(createOpsService(async () => { called = true; return []; })));
    for (const [method, url] of [['GET', '/projects'], ['PUT', '/projects/order'], ['GET', '/projects/aa/widgets/dashboard'], ['GET', '/projects/aa/widgets/today'], ['GET', '/approvals'], ['GET', '/projects/aa/automations/check/runs'], ['GET', '/projects/aa/runs/run']]) {
        const req = new IncomingMessage(new Socket());
        req.url = '/api/ops' + url;
        req.method = method;
        const res = new ServerResponse(req);
        await new Promise<void>((resolve, reject) => { res.end = (() => { resolve(); return res; }) as typeof res.end; app(req as Request, res as Response, error => error ? reject(error) : resolve()); });
        assert.equal(res.statusCode, 401);
    }
    assert.equal(called, false);
    const entry = await readFile('server/index.ts', 'utf8');
    assert.match(entry, /app\.use\('\/api\/ops', authenticateToken, parseAuthenticatedBody, createOpsRouter/);
});
