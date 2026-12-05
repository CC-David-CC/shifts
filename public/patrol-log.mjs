import {node, button, field, input, select, form, article, time, installSiteLog} from './site-log-ui.mjs';

function localInput(value, zone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone:zone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23',
  }).formatToParts(new Date(value));
  const date = Object.fromEntries(parts.map(({type,value}) => [type,value]));
  return date.year + '-' + date.month + '-' + date.day + 'T' + date.hour + ':' + date.minute;
}

export function installPatrolLog(studio, context, signal, host) {
  installSiteLog(studio, context, signal, 'Patrol log', 'patrol-', ({body,status,close,current,call,signed,run,projects}) => {
    function back() {
      return button('All patrol logs', () => run(directory));
    }

    async function directory() {
      const data = await call('list');
      body.replaceChildren();
      if (data.boards.length) {
        const board = select(data.boards, row => row.business + ' · ' + row.site + ' · Week of ' + row.week);
        body.append(form('New patrol', [field('Published staffing week', board)],
          () => run(() => chooseProjects(data.boards[board.value]))));
      }
      if (!data.patrols.length) body.append(node('p', 'No patrol logs are available.'));
      for (const patrol of data.patrols) {
        body.append(article(patrol.site + ' · ' + patrol.location,
          node('p', patrol.business + ' · ' + time(patrol.starts,patrol.zone) + ' · ' + patrol.zone),
          button('Open patrol', () => run(() => details(patrol.id)))));
      }
    }

    async function chooseProjects(board) {
      const [propertyProjects, fieldProjects] = await Promise.all([
        projects('property-management'), projects('field-service'),
      ]);
      body.replaceChildren(back(), node('h3', board.site));
      if (!propertyProjects.length || !fieldProjects.length) {
        body.append(node('p', 'Save a Property Management project and a Field Service project for this site first.'));
        return;
      }
      const property = select(propertyProjects, row => row.title);
      const fieldService = select(fieldProjects, row => row.title);
      body.append(form('Choose patrol site', [
        field('Saved Property Management project', property), field('Saved Field Service project', fieldService),
      ], () => run(() => configure(board, propertyProjects[property.value], fieldProjects[fieldService.value]))));
    }

    async function configure(board, propertyProject, fieldProject) {
      const options = (source, project) => call('options', {
        board:board.id, source, project:project?.id ?? null, revision:project?.acceptedRevision ?? null,
      });
      const [shifts, properties, fieldSites] = await Promise.all([
        options('shifts'), options('property-management', propertyProject), options('field-service', fieldProject),
      ]);
      const shiftLabel = row => [row.date, row.start + '–' + row.end, row.worker].join(' · ');
      const sameWeek = shifts.filter(row => row.board === board.id);
      const guard = select(sameWeek, shiftLabel), relief = select(shifts, shiftLabel);
      const property = select(properties, row => row.label), site = select(fieldSites, row => row.label);
      const area = input('text', 200), instructions = input('textarea', 2000);
      const rounds = node('div');
      const roundInputs = [];
      const add = button('Add round', () => addRound());
      function addRound() {
        const minutes = input('number'), checkpoint = input('text', 160);
        minutes.min = 1;
        minutes.max = 1500;
        const row = node('fieldset');
        const remove = button('Remove round', () => {
          roundInputs.splice(roundInputs.findIndex(entry => entry.row === row), 1);
          row.remove();
          add.disabled = false;
          roundInputs[0].remove.disabled = roundInputs.length === 1;
        });
        row.append(field('Checkpoint', checkpoint), field('Minutes from shift start', minutes), remove);
        if (roundInputs.length) roundInputs[0].remove.disabled = false;
        roundInputs.push({row, minutes, checkpoint, remove});
        remove.disabled = roundInputs.length === 1;
        add.disabled = roundInputs.length === 40;
        rounds.append(row);
      }
      body.replaceChildren(button('Back to projects', () => run(() => chooseProjects(board))),
        node('h3', board.site), node('p', board.zone));
      if (!sameWeek.length || shifts.length < 2 || !properties.length || !fieldSites.length) {
        body.append(node('p', 'Choose a published guard and relief shift, and saved project locations that match this roster site.'));
        return;
      }
      addRound();
      body.append(form('Create patrol', [
        field('Outgoing guard shift', guard), field('Relief guard shift', relief),
        field('Property Management property', property), field('Field Service client location', site),
        field('Patrol area', area), field('Site instructions', instructions),
        node('h4', 'Round deadlines'), rounds, add,
      ], () => run(async () => {
        const first = sameWeek[guard.value], next = shifts[relief.value];
        const [propertyBook, propertyId] = properties[property.value].id;
        const [fieldBranch, client, fieldProperty] = fieldSites[site.value].id;
        const result = await signed('start', {
          board:board.id, version:first.version, shift:first.shift, nextBoard:next.board,
          nextVersion:next.version, nextShift:next.shift,
          propertyProject:propertyProject.id, propertyRevision:propertyProject.acceptedRevision, propertyBook, property:propertyId,
          fieldProject:fieldProject.id, fieldRevision:fieldProject.acceptedRevision, fieldBranch, client, fieldProperty,
          area:area.value, instructions:instructions.value,
          plan:roundInputs.map(row => ({minutes:row.minutes.valueAsNumber,checkpoint:row.checkpoint.value})),
        });
        await details(result.id);
        status.textContent = 'Patrol created.';
      })));
    }

    function mutation(data, command, fields, message, useSignature = true) {
      return run(async () => {
        const args = {patrol:data.id, ...fields};
        await (useSignature ? signed(command,args) : call(command,args));
        await details(data.id);
        status.textContent = message;
      });
    }

    async function details(id) {
      const data = await call('open', {patrol:id});
      const at = value => time(value,data.zone);
      body.replaceChildren(back(), button('Refresh patrol', () => run(() => details(id))),
        node('h3', data.site + ' · ' + data.location), node('p', data.zone), node('p', data.instructions),
        node('p', data.guard + ' · ' + at(data.starts) + ' – ' + at(data.ends)),
        node('p', data.relief + ' · Relief from ' + at(data.reliefStarts)));
      if (data.role === 'relief' && !data.handoverAt) {
        body.append(node('p', 'Waiting for the outgoing guard to sign the handover.'));
        return;
      }
      const editable = data.role === 'guard' && !data.handoverAt;
      body.append(node('h3', 'Rounds'));
      for (const round of data.rounds) {
        const card = article(round.checkpoint,
          node('p', round.state + ' · Due ' + at(round.due)));
        if (round.observed) card.append(node('p', 'Observed ' + at(round.observed)),
          node('p', 'Filed ' + at(round.filedAt)), node('p', round.note));
        if (!round.observed && editable && Date.now() >= Date.parse(data.starts)) {
          const observedAt = input('datetime-local'), note = input('textarea', 2000);
          observedAt.min = localInput(data.starts,data.zone);
          observedAt.max = localInput(Math.min(Date.now(),Date.parse(data.ends)),data.zone);
          card.append(form('Sign round', [field('Observed local date and time', observedAt), field('Observation', note)], () =>
            mutation(data,'observe',{round:round.number,observedAt:observedAt.value,note:note.value},'Round signed.')));
        }
        body.append(card);
      }

      const issues = article('Defects');
      if (!data.defects.length) issues.append(node('p', 'No defects reported.'));
      for (const defect of data.defects) issues.append(node('h5', defect.title), node('p', defect.detail),
        node('p', 'Open when reported · Work order #' + defect.number));
      const completed = data.rounds.filter(round => round.observed);
      if (editable && completed.length) {
        const round = select(completed, item => item.checkpoint);
        const title = input('text',120), detail = input('textarea',2000);
        issues.append(form('Report defect and create repair order', [
          field('Observed on round',round), field('Defect title',title), field('Defect details',detail),
        ], () => mutation(data,'defect',{round:completed[round.value].number,title:title.value,detail:detail.value},'Defect and repair order saved.')));
      }
      body.append(issues);

      const handover = article('Handover');
      if (data.handoverAt) handover.append(node('p', 'Signed by ' + data.guard + ' · ' + at(data.handoverAt)), node('p', data.note));
      if (data.acceptedAt) handover.append(node('p','Accepted by ' + data.relief + ' · ' + at(data.acceptedAt)));
      if (!data.handoverAt && !data.canSign) handover.append(node('p', 'Handover opens when the outgoing shift ends.'));
      if (editable && data.canSign) {
        const note = input('textarea',2000);
        handover.append(form('Sign handover', [field('Note for relief guard',note)], () =>
          mutation(data,'sign',{note:note.value},'Handover signed.')));
      }
      if (data.role === 'relief' && data.canAccept) handover.append(button('Accept handover', () =>
        mutation(data,'accept',{},'Handover accepted.',false)));
      body.append(handover);

      const report = article('Patrol report');
      if (data.approvedAt) report.append(node('p', 'Approved · ' + at(data.approvedAt)), node('p', data.approvalNote));
      else if (data.role === 'supervisor' && data.acceptedAt) {
        const note = input('textarea',2000);
        report.append(form('Approve report', [field('Approval note',note)], () =>
          mutation(data,'approve',{note:note.value},'Approved report sent to the property owner.')));
      } else report.append(node('p', 'Awaiting supervisor approval.'));

      if (data.report?.acceptedAt) {
        report.append(node('p', data.report.acceptedFiles[0].name + ' · Saved to Files'),
          button('Open Files', () => { close(); host.desktop.launch('files'); }));
      } else if (data.report) report.append(button('Save approved report to Files', () => run(async () => {
        const folder = await host.storage.pickWorkspaceFile({foldersOnly:true,signal});
        current();
        if (folder == null) return;
        await call('receive',{patrol:id,folder:folder.replace(/^\//,'')});
        await details(id);
        status.textContent = 'Approved report saved to Files.';
      })));
      body.append(report);
    }
    run(directory);
  });
}
