import {createAppProjectStore, mountBinaryStudio} from './binary-studio.mjs';
import manifest from './app.json' with {type:'json'};

const projectStore = createAppProjectStore({resource:manifest.id, name:manifest.name, maxBytes:128 * 1024 * 1024});

export function mount(host) {
  const studio = mountBinaryStudio(host, {
    name:manifest.name, extension:manifest.extension, openExtensions:[manifest.extension],
    browserSession:true, scopedStorage:true, projectStore,
  });
  if (host.session().public.kind === 'registered') {
    const controller = new AbortController();
    const dispose = studio.dispose;
    studio.dispose = () => { controller.abort(); dispose(); };
    studio.ready.then(async () => {
      const context = await host.storage.workspaceFileContext();
      if (controller.signal.aborted || !context.valid()) return;
      const {installFireWatch} = await import('./native/fire-watch.mjs');
      installFireWatch(studio,context,controller.signal,host);
      const {installPatrolLog} = await import('./native/patrol-log.mjs');
      installPatrolLog(studio,context,controller.signal,host);
      const {installShiftRelief} = await import('./native/shift-relief.mjs');
      installShiftRelief(studio,context,controller.signal,host);
      const {installStaffing} = await import('./native/staffing.mjs');
      installStaffing(studio,context,controller.signal);
      const {installStaffPlacement} = await import('./staff-placement.mjs');
      installStaffPlacement(studio,context,controller.signal,'shifts');
      const {installCrewAttendance} = await import('./native/crew-attendance.mjs');
      await installCrewAttendance(studio, context, controller.signal);
      const {installEmergencyRelief} = await import('./emergency-relief.mjs');
      installEmergencyRelief(studio,context,controller.signal,host,'shelter');
    }).catch(error => {
      if (!controller.signal.aborted && ![403,404].includes(error.status)) console.warn('Crew attendance unavailable.',error.message);
    });
  }
  return studio;
}
