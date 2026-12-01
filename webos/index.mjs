import {mountBinaryStudio} from './binary-studio.mjs';
import manifest from './app.json' with {type:'json'};

export function mount(host) {
  const studio = mountBinaryStudio(host, {
    name:manifest.name, extension:manifest.extension, openExtensions:[manifest.extension],
    browserSession:true, scopedStorage:true,
  });
  if (host.session().public.kind === 'registered') {
    const controller = new AbortController();
    const dispose = studio.dispose;
    studio.dispose = () => { controller.abort(); dispose(); };
    studio.ready.then(async () => {
      const context = await host.storage.workspaceFileContext();
      if (controller.signal.aborted || !context.valid()) return;
      const {installCrewAttendance} = await import('./native/crew-attendance.mjs');
      await installCrewAttendance(studio, context, controller.signal);
    }).catch(error => {
      if (!controller.signal.aborted && ![403,404].includes(error.status)) console.warn('Crew attendance unavailable.',error.message);
    });
  }
  return studio;
}
