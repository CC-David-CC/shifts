import '../src/styles/main.css';
import {startApp} from '../src/ui/app.js';
import {createStore} from '../src/core/store.js';
import {createMemoryBackend} from '../src/core/backend.js';
import {buildBackup} from '../src/core/backup.js';

window.mountJsonProject({app:'shifts',version:1,async prepare(doc,identity) {
  const store=createStore(createMemoryBackend());
  await store.init();
  if(doc) {
    try { await store.importData(doc); }
    catch(error){throw Error('Invalid Shifts project. '+error.message);}
  }
  let disposeView,unsubscribe;
  return {
    activate(changed) {
      history.replaceState(null,'',location.pathname+location.search);
      disposeView=startApp({store,user:{username:identity.displayName,sessionLabel:identity.kind==='anonymous'?'Guest session':'Signed in'}});
      unsubscribe=store.subscribe(changed);
    },
    snapshot:()=>buildBackup(store.state),
    dispose(){unsubscribe();disposeView();},
  };
}});
