import express from 'express';

import { createHealthService } from '@/modules/command-center/health.service.js';
import { createClaudeStatusService } from '@/modules/command-center/claude-status.service.js';
import { createUsageService } from '@/modules/command-center/usage.service.js';
import { createSchedulesService } from '@/modules/command-center/schedules.service.js';

/** Mounted by the system module behind its existing authentication middleware. */
export function createCommandCenterRouter({
  usageService = createUsageService(), schedulesService = createSchedulesService(),
}: {
  usageService?: ReturnType<typeof createUsageService>;
  schedulesService?: ReturnType<typeof createSchedulesService>;
} = {}) {
  const router = express.Router();
  const healthService = createHealthService();
  const claudeStatusService = createClaudeStatusService();
  router.get('/usage', async (_request, response, next) => {
    try {
      response.set('Cache-Control', 'no-store');
      response.json(await usageService.getUsage());
    } catch (error) { next(error); }
  });
  router.get('/schedules', async (_request, response, next) => {
    try {
      response.set('Cache-Control', 'no-store');
      response.json(await schedulesService.getSchedules());
    } catch (error) { next(error); }
  });
  router.get('/claude-status', async (_request, response, next) => {
    try {
      response.set('Cache-Control', 'no-store');
      response.json(await claudeStatusService.getStatus());
    } catch (error) {
      next(error);
    }
  });
  router.get('/gx10-health', async (_request, response, next) => {
    try {
      response.set('Cache-Control', 'no-store');
      response.json(await healthService.getHealth());
    } catch (error) {
      next(error);
    }
  });
  return router;
}
