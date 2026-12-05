const title = 'No-show and relief';

function node(tag, text) {
  const element = document.createElement(tag);
  if (text !== undefined && text !== null) element.textContent = text;
  return element;
}

function button(text, action) {
  const element = node('button', text);
  element.type = 'button';
  element.onclick = action;
  return element;
}

function field(label, control) {
  const element = node('label', label);
  element.className = 'staff-field';
  element.append(control);
  return element;
}

function select(rows = []) {
  const element = node('select');
  element.required = true;
  options(element, rows);
  return element;
}

function options(element, rows) {
  element.replaceChildren(new Option('Choose an option', ''));
  for (const row of rows) element.add(new Option(row.label, row.id));
}

function text(limit) {
  const element = node('textarea');
  element.maxLength = limit;
  element.required = true;
  return element;
}

function article(title, ...children) {
  const element = node('article');
  element.append(node('h3', title), ...children);
  return element;
}

function form(submitText, children, action) {
  const element = node('form');
  element.append(...children, node('button', submitText));
  element.onsubmit = event => {
    event.preventDefault();
    action();
  };
  return element;
}

function time(value, zone) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone:zone, month:'short', day:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
  }).format(new Date(value));
}

function span(row) {
  return [row.date, row.start + '–' + row.end, row.role, row.employee].filter(Boolean).join(' · ');
}

function duration(seconds) {
  const minutes = Math.floor(seconds / 60);
  return minutes + ' min ' + seconds % 60 + ' sec';
}

export function installShiftRelief(studio, context, signal, host) {
  const launch = button(title, openDialog);
  studio.element.querySelector('.binary-studio-tools').append(launch);

  function openDialog() {
    if (!context.valid() || signal.aborted || studio.element.querySelector('dialog[open]')) return;
    const dialog = node('dialog');
    dialog.className = 'binary-studio-staff';
    dialog.setAttribute('aria-label', title);
    const header = node('header'), row = node('div'), status = node('p'), body = node('section');
    const close = () => { if (dialog.open) dialog.close(); };
    row.append(node('h2', title), button('Close', close));
    status.setAttribute('role', 'status');
    header.append(row, status);
    dialog.append(header, body);
    studio.element.append(dialog);
    dialog.showModal();
    signal.addEventListener('abort', close, {once:true});
    dialog.addEventListener('close', () => {
      signal.removeEventListener('abort', close);
      dialog.remove();
      if (!signal.aborted) launch.focus();
    }, {once:true});

    const targets = new Map();
    function check() {
      if (!dialog.open || signal.aborted || !context.valid()) throw new DOMException('Handover panel closed.', 'AbortError');
    }
    async function request(command, fields = {}) {
      check();
      const result = await context.files.request('shift-relief-' + command, {resource:'shifts', ...fields});
      check();
      return result;
    }
    function signed(command, fields) {
      const key = JSON.stringify([command, fields]);
      if (!targets.has(key)) targets.set(key, crypto.randomUUID());
      return request(command, {...fields,target:targets.get(key)});
    }
    function explain(error) {
      if (dialog.open && error.name !== 'AbortError') status.textContent = error.message;
    }
    async function run(task) {
      if (body.inert || !dialog.open) return;
      body.inert = true;
      status.textContent = '';
      try { await task(); }
      catch (error) { explain(error); }
      finally { body.inert = false; }
    }

    async function list() {
      const result = await request('list');
      body.replaceChildren();
      if (result.boards.length) {
        const board = select(result.boards.map(b => ({id:b.id,label:b.site + ' · ' + b.business + ' · Week of ' + b.week})));
        body.append(form('Start no-show handover', [field('Published staffing week', board)],
          () => run(() => setup(board.value))));
      }
      if (!result.cases.length) body.append(node('p', 'No shift handovers are available.'));
      for (const item of result.cases) {
        body.append(article(item.site, node('p', item.business + ' · Scheduled from ' + time(item.from,item.zone) + ' · ' + item.zone),
          button('Open shift handover', () => run(() => details(item.id)))));
      }
    }

    async function setup(board) {
      const initial = await request('options', {board,shift:null});
      const shift = select(initial.shifts.map(s => ({id:s.id,label:span(s)})));
      const replacement = select(), visit = select(), instructions = text(2000), issues = text(2000);
      const live = node('p');
      replacement.disabled = true;
      visit.disabled = true;
      shift.onchange = async () => {
        const current = shift.value;
        options(replacement, []);
        options(visit, []);
        replacement.disabled = true;
        visit.disabled = true;
        live.textContent = '';
        if (!current) return;
        try {
          const data = await request('options', {board,shift:current});
          if (shift.value !== current) return;
          options(replacement,data.workers);
          options(visit,data.visits.map(v => ({id:v.id,label:v.title})));
          replacement.disabled = false;
          visit.disabled = false;
          if (!data.visits.length) live.textContent = 'No open Field Service visit is assigned to this worker at this site.';
        } catch (error) { explain(error); }
      };
      const start = form('Report no-show and assign relief', [
        field('Scheduled shift', shift), field('Relief worker', replacement), field('Linked open Field Service visit', visit),
        live, field('Site instructions', instructions), field('Open issues', issues),
      ], () => run(async () => {
        if (!replacement.value || !visit.value) throw Error('Select a relief worker and the assigned visit.');
        const result = await signed('dispatch', {board,version:initial.version,shift:shift.value,
          replacement:replacement.value,visitAssignment:visit.value,instructions:instructions.value,issues:issues.value});
        await details(result.id);
        status.textContent = 'No-show recorded. The site is awaiting relief.';
      }));
      body.replaceChildren(button('Back', () => run(list)), node('h3',initial.site), node('p',initial.zone));
      if (initial.shifts.length) body.append(start);
      else body.append(node('p', 'No assigned shift is currently in progress.'));
    }

    async function details(id) {
      const data = await request('open', {incident:id});
      body.replaceChildren(button('All shift handovers', () => run(list)), node('h3', data.site),
        node('p', data.business + ' · ' + data.zone), node('p', data.status));
      const gap = article('Coverage gap', node('p', 'Uncovered from ' + time(data.from,data.zone)),
        node('p', (data.arrived ? 'Relief arrived ' : 'Measured through ') + time(data.through,data.zone)),
        node('p', 'Uncovered duration ' + duration(data.gapSeconds)));
      if (data.actionable) gap.append(button('Refresh coverage status', () => run(() => details(id))));
      body.append(gap, article('Original scheduled shift', node('p', span(data.scheduled)),
        node('p', 'Published revision ' + data.originalVersion)));
      if (data.role === 'outgoing') return;
      const visit = article(data.visitTitle, node('p',data.visitNotes));
      if (data.visit && data.role === 'relief') visit.append(button('Open Field Service', () => {
        dialog.close();
        host.desktop.launch('field-service');
      }));
      body.append(article('Site instructions', node('p', data.instructions)), article('Open issues', node('p', data.issues)), visit);
      const assignment = article('Relief assignment', node('p', data.replacement), node('p', data.status));
      if (data.actionable && data.role === 'relief' && data.accepted === null) {
        for (const [text, accept] of [['Accept relief assignment', true], ['Decline relief assignment', false]]) {
          assignment.append(button(text, () => run(async () => {
            await request('answer',{offer:data.offer,accept});
            await details(id);
            status.textContent = 'Relief response saved.';
          })));
        }
      }
      if (data.actionable && data.role === 'relief' && data.accepted === true) {
        assignment.append(button('Record actual arrival', () => run(async () => {
          await signed('arrive',{offer:data.offer});
          await details(id);
          status.textContent = 'Arrival recorded and coverage resumed.';
        })));
      }
      if (data.role === 'dispatcher') {
        const history = node('ul');
        for (const entry of data.offerHistory ?? []) {
          history.append(node('li', [entry.name, entry.reason, time(entry.at,data.zone),
            entry.accepted === null ? 'Pending' : entry.accepted ? 'Accepted' : 'Declined'].join(' · ')));
        }
        assignment.append(history);
        if (data.actionable && data.workers?.length) {
          const replacement = select(data.workers), reason = text(500);
          assignment.append(form('Send a new relief assignment', [field('New relief worker',replacement),field('Reassignment note',reason)],
            () => run(async () => {
              await signed('reoffer',{incident:id,previousOffer:data.offer,replacement:replacement.value,note:reason.value});
              await details(id);
              status.textContent = 'Relief reassigned.';
            })));
        }
      }
      body.append(assignment);
    }

    void run(list);
  }
}
