function node(tag, text) {
  const result = document.createElement(tag);
  if (text != null) result.textContent = text;
  return result;
}

function field(label, control) {
  const result = node('label', label+' ');
  result.style.display = 'block';
  result.append(control);
  return result;
}

function input(type='text', value='') {
  const control = node('input');
  control.type = type;
  control.value = value;
  return control;
}

function select(pairs, value) {
  const control = node('select');
  pairs.forEach(([key, text]) => control.append(new Option(text, key)));
  if (value && pairs.some(([key]) => key === value)) control.value = value;
  return control;
}

function minutes(start, end) {
  if (!start || !end || start === end) return null;
  const time = text => Number(text.slice(0,2))*60+Number(text.slice(3));
  return (time(end)-time(start)+1440)%1440;
}

function describe(shift) {
  return [shift.person, shift.site, shift.day, shift.start+'–'+shift.end, shift.zone, shift.role].filter(Boolean).join(' · ');
}

function history(records) {
  const list = node('ol');
  for (const report of records) {
    const span = report.status === 'absent' ? 'Absent' : report.clockIn+'–'+report.clockOut+' ('+minutes(report.clockIn,report.clockOut)+' min)';
    list.append(node('li',[span,report.outcome,report.note,report.reason,report.revision].filter(Boolean).join(' · ')));
  }
  return list;
}

export function installCrewAttendance(studio, context, signal) {
  const launch = node('button','Crew attendance');
  studio.element.querySelector('.binary-studio-tools').append(launch);
  const drafts = new Map();
  signal.addEventListener('abort',() => drafts.clear(),{once:true});
  launch.addEventListener('click',open,{signal});

  function open() {
    if (studio.element.querySelector('.crew-attendance')) return;
    const dialog=node('dialog'), content=node('section'), status=node('p'), refresh=node('button','Refresh'), close=node('button','Close');
    dialog.className='crew-attendance';
    dialog.setAttribute('aria-label','Crew attendance');
    dialog.style.cssText='width:min(40rem,92vw);max-height:86dvh;overflow:auto;overflow-wrap:anywhere';
    status.setAttribute('role','status');
    dialog.append(node('h2','Crew attendance'),content,status,refresh,close);
    studio.element.append(dialog); dialog.showModal();
    const end=() => dialog.close();
    close.onclick=end;
    signal.addEventListener('abort',end,{once:true});
    dialog.addEventListener('close',()=>{signal.removeEventListener('abort',end);dialog.remove();launch.focus();},{once:true});

    let busy=false, business='', chosen='', pendingBusiness;
    const active=()=>{
      if (!dialog.open || signal.aborted || !context.valid()) throw new DOMException('Session ended','AbortError');
    };
    async function command(op,fields={}) {
      active();
      const response=await context.files.request(op,{resource:'shifts',...fields});
      active(); return response;
    }
    async function run(work) {
      if (busy) return;
      busy=true; content.inert=true; refresh.disabled=true; status.textContent='';
      try {await work();}
      catch(error) {
        if (dialog.open && error.name!=='AbortError') status.textContent=error.status===409
          ? 'The shift, report or roster changed. Reopen the saved roster and refresh to review it.'
          : error.status===403 ? 'This account does not have access to that action.' : error.message;
      } finally {busy=false;content.inert=false;refresh.disabled=false;}
    }
    function button(label,action) {
      const result=node('button',label);
      result.type='button'; result.onclick=()=>run(action); return result;
    }
    function saved() {
      const info=studio.inspect();
      if (info.dirty || !info.acceptedRevision) return null;
      if (info.project) return {project:info.project,revision:info.acceptedRevision};
      return info.path ? {path:info.path,revision:info.acceptedRevision} : null;
    }
    function checkBinding(file) {
      const now=saved();
      if (!now || now.project!==file.project || now.path!==file.path || now.revision!==file.revision)
        throw Error('Reopen the saved roster and refresh.');
    }
    function assigned(shift, businessName) {
      const card=node('section');
      card.dataset.assignment=shift.assignment;
      card.dataset.business=shift.business;
      card.append(node('h3',businessName ? businessName+' · '+describe(shift) : describe(shift)),history(shift.reports));
      if (shift.readOnly) {
        drafts.delete(shift.assignment);
        card.append(node('p','This roster is closed. Submitted reports are read-only.'));
        return card;
      }
      const last=shift.reports.at(-1);
      const scope={business:shift.business,assignment:shift.assignment};
      if (last?.outcome==='pending') {
        const reason=input();
        card.append(field('Withdrawal reason',reason),button('Withdraw report',async()=>{
          if (!reason.value.trim()) throw Error('Enter a withdrawal reason.');
          await command('crew-withdraw',{...scope,report:last.id,reason:reason.value.trim()});
          await render();status.textContent='Report withdrawn.';
        }));
        return card;
      }
      const draft=drafts.get(shift.assignment) ?? {status:last?.status ?? 'present',start:last?.clockIn ?? shift.start,
        end:last?.clockOut ?? shift.end,note:'',requestId:crypto.randomUUID()};
      drafts.set(shift.assignment,draft);
      const state=select([['present','Present'],['late','Late'],['absent','Absent']],draft.status);
      const start=input('time',draft.start), end=input('time',draft.end), note=input('text',draft.note), summary=node('p');
      note.maxLength=500;
      function update() {
        if ([draft.status,draft.start,draft.end,draft.note].some((v,i)=>v!==[state.value,start.value,end.value,note.value][i]))
          draft.requestId=crypto.randomUUID();
        Object.assign(draft,{status:state.value,start:start.value,end:end.value,note:note.value});
        start.disabled=end.disabled=state.value==='absent';
        const worked=minutes(start.value,end.value);
        summary.textContent=state.value==='absent'?'Absent':worked==null?'Enter both clock times.':'Reported work: '+worked+' min';
      }
      for (const el of [state,start,end,note]) el.addEventListener('input',update);
      state.onchange=update; update();
      card.append(field('Attendance status',state),field('Clock in',start),field('Clock out',end),summary,field('Worker note',note),
        button('Submit attendance',async()=>{
          update();
          const absent=state.value==='absent';
          if (!absent && minutes(start.value,end.value)==null) throw Error('Choose distinct clock-in and clock-out times.');
          await command('crew-report',{...scope,revision:shift.revision,previous:last?.id ?? null,requestId:draft.requestId,
            status:state.value,clockIn:absent?'':start.value,clockOut:absent?'':end.value,note:note.value});
          drafts.delete(shift.assignment);await render();status.textContent='Report submitted for manager review.';
        }));
      return card;
    }

    async function management(file) {
      if (!file) {content.append(node('p','Open or save a Shifts roster to assign or review hours.'));return;}
      const scope={business,...file};
      const options=await command('crew-options',scope);
      if (options.shifts.length) {
        const picker=select(options.shifts.map(s=>[s.row,describe(s)]),chosen);
        const box=node('section');
        function paint() {
          box.replaceChildren();
          chosen=picker.value;
          const shift=options.shifts.find(s=>s.row===chosen);
          if (options.workers.length) {
            const worker=select(options.workers.map(w=>[w.id,w.name]),shift.worker);
            box.append(field('Worker',worker),button('Assign reporting',async()=>{
              checkBinding(file);
              await command('crew-assign',{...scope,row:shift.row,worker:worker.value,previous:shift.assignment});
              await render();status.textContent='Crew assignment saved.';
            }));
          }
          if (shift.assignment) {
            box.append(button('Remove assignment',async()=>{
              checkBinding(file);
              await command('crew-assign',{...scope,row:shift.row,worker:null,previous:shift.assignment});
              await render();status.textContent='Assignment removed.';
            }),history(shift.reports));
          }
          const report=shift.reports.at(-1);
          if (report?.outcome==='pending') {
            const reason=input();
            reason.maxLength=500;
            box.append(field('Review note',reason));
            for (const [label,outcome] of [['Approve attendance','approved'],['Return for correction','returned']]) {
              box.append(button(label,async()=>{
                checkBinding(file);
                if (outcome==='returned' && !reason.value.trim()) throw Error('Enter the correction needed.');
                const receipt=await command('crew-review',{...scope,report:report.id,outcome,reason:reason.value.trim()});
                if (outcome==='approved') {
                  box.replaceChildren(node('p','Approved at '+receipt.acceptedRevision+'. Reopen the roster to see the accepted hours.'));
                  status.textContent='Attendance approved.';
                } else {await render();status.textContent='Report returned for correction.';}
              }));
            }
          }
        }
        picker.onchange=paint;
        content.append(field('Scheduled shift',picker),box);paint();
      } else content.append(node('p','No shifts with a current employee in this roster.'));
      if (options.retired.length) {
        const details=node('details');details.append(node('summary','Reports from former assignments'));
        for(const entry of options.retired) details.append(node('p',[entry.person,entry.site,entry.day].join(' · ')),history(entry.reports));
        content.append(details);
      }
    }

    async function render() {
      const data=await command('crew-list');
      content.replaceChildren(node('p','Your WebOS account ID is '+context.owner));
      const names=new Map(data.businesses.map(entry=>[entry.id,entry.name]));
      for (const shift of data.shifts) content.append(assigned(shift,names.get(shift.business)));
      if (!data.shifts.length) content.append(node('p','No attendance assignments.'));
      const managed=data.businesses.filter(b=>b.role==='manager');
      if (managed.length) {
        const teams=select(managed.map(b=>[b.id,b.name]),business);
        business=teams.value; teams.onchange=()=>run(async()=>{business=teams.value;chosen='';await render();});
        const member=input();member.autocomplete='off';
        content.append(node('h3','Manage crew'),field('Business',teams),field('Worker account ID',member),
          button('Add worker',async()=>{
            const membership=await command('business-member',{business,worker:member.value.trim(),active:true});
            await render();status.textContent=membership.invited?'Invitation sent. The worker can accept in My businesses.':'Worker membership confirmed.';
          }),button('Remove worker from business',async()=>{
            const worker=member.value.trim();
            if (!worker) throw Error('Enter the worker’s account ID.');
            content.replaceChildren(node('p','Remove this worker and their project permissions for this business?'),
              button('Cancel',render),button('Confirm removal',async()=>{
                await command('business-member',{business,worker,active:false});
                await render();status.textContent='Worker membership removed.';
              }));
          }));
        await management(saved());
      }
      const name=input();
      name.maxLength=120;
      const details=node('details');
      details.append(node('summary','Create a business'),field('New business name',name),button('Create business',async()=>{
        const label=name.value.trim();
        if (!label) throw Error('Enter the business name.');
        if (pendingBusiness?.label!==label) pendingBusiness={label,id:crypto.randomUUID()};
        await command('business-create',{business:pendingBusiness.id,name:label});
        business=pendingBusiness.id; pendingBusiness=null;
        await render();status.textContent='Business created.';
      }));
      content.append(details);
    }
    refresh.onclick=()=>run(render);
    void run(render);
  }
}
