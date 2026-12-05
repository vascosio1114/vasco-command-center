import express from 'express';

import type { createOpsService } from './ops.service.js';
/** Used by server/index behind authenticateToken; tests inject an isolated service. */
export function createOpsRouter(service: ReturnType<typeof createOpsService>) {
    const router = express.Router();
    router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
    router.get('/projects', async (_req, res) => { try {
        res.json(await service.projects());
    }
    catch {
        res.status(503).json({ error: 'Ops store unavailable' });
    } });
    router.put('/projects/order', async (req, res) => {
        if (!Array.isArray(req.body?.ids) || req.body.ids.length > 1000 || req.body.ids.some((id: unknown) => typeof id !== 'string')) {
            res.status(400).json({ error: 'Invalid project order' });
            return;
        }
        try {
            res.json(await service.reorder(req.body.ids));
        }
        catch {
            res.status(400).json({ error: 'Invalid project order' });
        }
    });
    router.get('/projects/:id/widgets/:view', async (req, res) => {
        if (req.params.view !== 'dashboard' && req.params.view !== 'today') {
            res.status(400).json({ error: 'Invalid view' });
            return;
        }
        try {
            res.json(await service.widgets(req.params.id, req.params.view));
        }
        catch {
            res.status(404).json({ error: 'Project unavailable' });
        }
    });
    router.get('/approvals', async (req, res) => { try {
        res.json(await service.approvals(typeof req.query.project === 'string' ? req.query.project : undefined));
    }
    catch {
        res.status(503).json({ error: 'Approvals unavailable' });
    } });
    router.get('/projects/:id/automations/:automation/runs', async (req, res) => { try {
        res.json(await service.runs(req.params.id, req.params.automation));
    }
    catch {
        res.status(404).json({ error: 'Project unavailable' });
    } });
    router.get('/projects/:id/runs/:run', async (req, res) => { try {
        res.json(await service.run(req.params.id, req.params.run));
    }
    catch {
        res.status(404).json({ error: 'Project unavailable' });
    } });
    return router;
}
