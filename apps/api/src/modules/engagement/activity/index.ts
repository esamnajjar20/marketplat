export { activityRouter } from './activity.routes';
// Exported so domain services can call `activityService.record(...)`
// directly and use the matching activity payload templates.
export { activityService } from './activity.service';
export { activityTemplates } from './activity.templates';
