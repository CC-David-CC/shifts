import '../src/styles/main.css';
import { openSchedules } from '../src/core/locations.js';
import { startApp } from '../src/ui/app.js';
import { locationBar } from '../src/ui/locations.js';

window.mountJsonProject({
  app: 'shifts',
  version: 1,
  async prepare(doc, identity) {
    let portfolio;
    try {
      portfolio = await openSchedules(doc);
    } catch (error) {
      throw new Error('Invalid Shifts project. ' + error.message);
    }
    const user = {
      username: identity.displayName,
      sessionLabel: identity.kind === 'anonymous' ? 'Guest session' : 'Signed in',
    };
    let disposeView;
    let changed;
    let active;
    const subscriptions = new Map();

    function switchTo(site) {
      if (!subscriptions.has(site)) subscriptions.set(site, site.store.subscribe(changed));
      disposeView?.();
      if (active !== site) history.replaceState(null, '', location.pathname + location.search);
      active = site;
      disposeView = startApp({
        store: site.store, user,
        locationTools: locationBar(portfolio, site, { switchTo, changed }),
      });
    }

    return {
      activate(onChange) {
        changed = onChange;
        switchTo(portfolio.sites[0]);
      },
      snapshot: () => portfolio.snapshot(),
      dispose() {
        for (const unsubscribe of subscriptions.values()) unsubscribe();
        disposeView();
      },
    };
  },
});
