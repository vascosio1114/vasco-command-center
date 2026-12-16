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
    router.post('/approvals/:id/decision', async (req, res) => {
        const username = (req as typeof req & { user?: { username?: unknown } }).user?.username;
        if (typeof username !== 'string' || !username.trim()) {
            res.status(401).json({ error: 'Authenticated username required' }); return;
        }
        const body = req.body;
        if (!body || typeof body !== 'object' || Array.isArray(body)
            || Object.keys(body).some(key => !['decision', 'note'].includes(key))
            || !['approve', 'reject'].includes(body.decision)
            || (Object.hasOwn(body, 'note') && (typeof body.note !== 'string' || body.note.length > 500))) {
            res.status(400).json({ error: 'Invalid approval decision' }); return;
        }
        try {
            const result = await service.decideApproval(req.params.id, body.decision, username, body.note);
            res.status(result.status).json(result.body);
        } catch { res.status(503).json({ error: 'Approval decision unavailable' }); }
    });
    router.get('/routing-proposals/unapplied', async (_req, res) => {
        try { res.json(await service.unappliedRoutingProposals()); }
        catch { res.status(503).json({ error: 'Routing proposals unavailable' }); }
    });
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
