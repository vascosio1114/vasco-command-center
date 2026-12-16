// Scope exception: the ops barrel does not expose these existing APIs, and this
// task explicitly forbids changing it. Keep the exception at this one boundary.
export { openOpsStore } from '../modules/ops/store.js';
export { readOpsYaml, parseProjectConfig, parseAutomationConfig } from '../modules/ops/config.service.js';
export { nextOpsRun } from '../modules/ops/schedule.service.js';
