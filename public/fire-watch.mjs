import {node, button, field, input, select, form, article, time, installSiteLog} from './site-log-ui.mjs';

export function installFireWatch(studio, context, signal, host) {
  installSiteLog(studio, context, signal, 'Fire watch', 'fire-watch-', ({body,status,close,current,call,signed,run,projects}) => {
    function back() {
      return button('All fire watches', () => run(directory));
    }

    async function directory() {
      const data = await call('list');
      body.replaceChildren();
      if (data.boards.length) {
        const board = select(data.boards, row => row.business + ' · ' + row.site + ' · Week of ' + row.week);
        body.append(form('New fire watch', [field('Published staffing site',board)],
          () => run(() => propertyBook(data.boards[board.value]))));
      }
      if (!data.watches.length) body.append(node('p','No fire watches are available.'));
      for (const watch of data.watches) {
        body.append(article(watch.site + ' · ' + watch.location,
          node('p', watch.business + ' · ' + time(watch.opened,watch.zone)),
          node('p', watch.released ? 'Released' : 'Active watch'),
          button('Open fire watch', () => run(() => details(watch.id)))));
      }
    }

    async function propertyBook(board) {
      const books = await projects('property-management');
      body.replaceChildren(back(),node('h3',board.site));
      if (!books.length) {
        body.append(node('p','Save the Property Management project for the watch site.'));
        return;
      }
      const choice = select(books,row => row.title);
      body.append(form('Choose property project',[field('Saved Property Management project',choice)],
        () => run(() => setup(board,books[choice.value]))));
    }

    async function setup(board, book) {
      const data = await call('options',{board:board.id,watch:null,project:book.id,revision:book.acceptedRevision});
      body.replaceChildren(back(),button('Back to projects',() => run(() => propertyBook(board))),
        node('h3',data.site),node('p',data.zone));
      if (!data.properties.length) body.append(node('p','This project needs an active property matching the roster site.'));
      if (!data.visits.length) body.append(node('p','Assign the restoration visit in Field Service for this business and site.'));
      if (!data.authorities.length) body.append(node('p','Appoint the independent release reviewer for this site in Account Management.'));
      if (!data.properties.length || !data.visits.length || !data.authorities.length) return;
      const property = select(data.properties, row => row.label);
      const restoration = select(data.visits, row => row.title + ' · ' + row.date);
      const authority = select(data.authorities, row => row.name);
      const area = input('text',200), instructions = input('textarea',2000);
      body.append(form('Open active watch',[
        field('Affected property',property),field('Assigned restoration visit',restoration),
        field('Designated release authority',authority),field('Affected location',area),field('Site-specific instructions',instructions),
      ], () => run(async () => {
        const [propertyBookId, propertyId] = data.properties[property.value].id;
        const visit = data.visits[restoration.value];
        const created = await signed('start',{board:board.id,propertyProject:book.id,propertyRevision:book.acceptedRevision,
          propertyBook:propertyBookId,property:propertyId,restoration:visit.id,fieldRevision:visit.revision,
          authority:data.authorities[authority.value].id,area:area.value,instructions:instructions.value});
        await details(created.id);
        status.textContent = 'Fire watch opened.';
      })));
    }

    function mutate(data, command, fields, message, nonce = true) {
      return run(async () => {
        const args = {watch:data.id,...fields};
        await (nonce ? signed(command,args) : call(command,args));
        await details(data.id);
        status.textContent = message;
      });
    }

    function noteForm(caption, label, action) {
      const note = input('textarea',2000);
      return form(caption,[field(label,note)],() => action(note.value));
    }

    async function assign(data) {
      const options = await call('options',{board:null,watch:data.id,project:null,revision:null});
      body.replaceChildren(button('Back to fire watch',() => run(() => details(data.id))), node('h3','Assign watch duty'));
      if (!options.slots.length) {
        body.append(node('p','Publish an available shift for this site in Shifts.'));
        return;
      }
      const label = row => row.name + ' · ' + time(row.starts,data.zone) + ' – ' + time(row.ends,data.zone);
      const slot = select(options.slots,label);
      body.append(form('Assign selected duty',[field('Published watch shift',slot)],() => {
        const selected = options.slots[slot.value];
        mutate(data,'assign',{board:selected.board,version:selected.version,shift:selected.shift},'Watch duty assigned.');
      }));
    }

    function dutyCard(data, duty, at) {
      const card = article(duty.name,node('p','Scheduled ' + at(duty.plannedFrom) + ' – ' + at(duty.plannedUntil)));
      if (duty.canceled) card.append(node('p','Canceled ' + at(duty.canceled)),node('p',duty.cancelReason));
      if (duty.handoverAt) card.append(node('p','Handover signed by ' + duty.handoverBy + ' · ' + at(duty.handoverAt)),
        node('p',duty.handover));
      if (duty.arrived) card.append(node('p','Checked in ' + at(duty.arrived)));
      if (duty.ended) card.append(node('p','Coverage ended ' + at(duty.ended)),node('p',duty.departure));
      if (data.releasedAt || duty.canceled) return card;
      if (duty.canHandover) card.append(noteForm('Sign handover','Note for incoming worker', note =>
        mutate(data,'handover',{duty:duty.id,note},'Handover signed.')));
      if (duty.canArrive) card.append(button(duty.previous ? 'Accept handover and check in' : 'Check in on site', () =>
        mutate(data,'arrive',{duty:duty.id},duty.previous ? 'Relief checked in.' : 'Check-in recorded.',false)));
      else if (!duty.arrived) card.append(node('p','Awaiting check-in.'));
      if (duty.mine && data.role === 'worker' && duty.arrived && !duty.ended) {
        card.append(noteForm('Sign on-site log','On-site observation', note =>
          mutate(data,'entry',{duty:duty.id,note},'On-site observation saved.')));
      }
      if ((duty.mine || data.role === 'manager') && duty.arrived && !duty.ended) card.append(
        noteForm('Record departure','Departure note', note =>
          mutate(data,'end-duty',{duty:duty.id,action:'leave',note},'Departure recorded.',false)));
      if (data.role === 'manager' && !duty.arrived) card.append(
        noteForm('Cancel assignment','Cancellation reason', note =>
          mutate(data,'end-duty',{duty:duty.id,action:'cancel',note},'Assignment canceled.',false)));
      return card;
    }

    function releaseCard(data, at) {
      const card = article('Release authorization',node('p','Designated authority · ' + data.authority));
      if (data.requestAt) card.append(node('p','Release requested ' + at(data.requestAt)),node('p',data.requestNote));
      if (data.releasedAt) {
        card.append(node('p','Released ' + at(data.releasedAt)),node('p','Authorization ' + data.authorization),
          node('p',data.releaseNote));
      } else if (data.role === 'manager' && !data.requestAt) {
        if (data.ready && data.restorationRevision) card.append(noteForm('Request authorization','Request note', note =>
          mutate(data,'request',{note},'Release requested. Coverage continues until authorization.')));
        else card.append(node('p','Release requires a signed restoration visit, an on-site log and current coverage.'));
      } else if (data.role === 'authority' && data.requestAt && data.ready) {
        const authorization = input('text',160), note = input('textarea',2000);
        card.append(form('Authorize release',[field('Authorization reference',authorization),field('Release note',note)], () =>
          mutate(data,'release',{authorization:authorization.value,note:note.value},'Release signed and delivered.')));
      }
      if (data.report?.acceptedAt) card.append(node('p',data.report.acceptedFiles[0].name + ' · Saved to Files'),
        button('Open Files',() => { close(); host.desktop.launch('files'); }));
      else if (data.report) card.append(button('Save release record to Files',() => run(async () => {
        const folder = await host.storage.pickWorkspaceFile({foldersOnly:true,signal});
        current();
        if (folder == null) return;
        await call('receive',{watch:data.id,folder:folder.replace(/^\//,'')});
        await details(data.id);
        status.textContent = 'Release record saved to Files.';
      })));
      return card;
    }

    async function details(id) {
      const data = await call('open',{watch:id});
      const at = stamp => time(stamp,data.zone,true);
      body.replaceChildren(back(),button('Refresh fire watch',() => run(() => details(id))),
        node('h3',data.site + ' · ' + data.location),
        node('p',data.releasedAt ? 'Watch released' : 'Active watch'),node('p',data.zone),
        article('Site instructions',node('p',data.instructions)),
        article('Restoration visit',node('p',data.restorationTitle),
          node('p',data.restorationRevision ? 'Signed by ' + data.technician : 'Awaiting signed Field Service visit'),
          node('p','Affected property revision ' + data.propertyRevision),
          data.restorationRevision ? node('p','Restoration revision ' + data.restorationRevision) : node('p','')));
      const coverage = article('Coverage');
      if (!data.duties.some(duty => duty.arrived && !duty.ended) && !data.releasedAt) coverage.append(node('p','Awaiting on-site coverage.'));
      for (const gap of data.gaps) coverage.append(node('p','Uncovered ' + at(gap.starts) + ' – ' + at(gap.ends)
        + ' · ' + gap.seconds + ' seconds'));
      if (data.role === 'manager' && !data.releasedAt && !data.duties.some(duty => !duty.canceled && !duty.arrived)) {
        coverage.append(button('Assign watch duty',() => run(() => assign(data))));
      }
      body.append(coverage);
      for (const duty of data.duties) body.append(dutyCard(data,duty,at));
      const log = article('On-site log');
      for (const entry of data.entries) log.append(node('p',entry.name + ' · ' + at(entry.at)),node('p',entry.note));
      if (!data.entries.length) log.append(node('p','No observations recorded.'));
      body.append(log,releaseCard(data,at));
    }

    run(directory);
  });
}
