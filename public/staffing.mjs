const title = 'Published staffing';
const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function node(tag, text) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  return el;
}

function button(text, action) {
  const el = node('button', text);
  el.type = 'button';
  el.onclick = action;
  return el;
}

function field(name, control) {
  const label = node('label', name);
  label.className = 'staff-field';
  label.append(control);
  return label;
}

function choices(rows, placeholder = 'Choose an option') {
  const el = node('select');
  el.required = true;
  setChoices(el, rows, placeholder);
  return el;
}

function setChoices(select, rows, placeholder = 'Choose an option') {
  select.replaceChildren(new Option(placeholder, ''));
  for (const row of rows) select.add(new Option(row.label, row.id));
}

function reason() {
  const text = node('textarea');
  text.maxLength = 500;
  text.required = true;
  return text;
}

function form(action, fields, submit) {
  const el = node('form');
  el.append(...fields, node('button', action));
  el.onsubmit = event => {
    event.preventDefault();
    submit();
  };
  return el;
}

function card(label, ...contents) {
  const el = node('article');
  el.append(node('h3', label), ...contents);
  return el;
}

function describeShift(row) {
  const end = row.end + (row.end <= row.start ? ' next day' : '');
  return [row.date, row.start + '–' + end, row.role].filter(Boolean).join(' · ');
}

export function installStaffing(studio, context, signal) {
  const launch = button(title, open);
  studio.element.querySelector('.binary-studio-tools').append(launch);

  function open() {
    if (signal.aborted || !context.valid() || studio.element.querySelector('dialog[open]')) return;
    const dialog = node('dialog');
    dialog.className = 'binary-studio-staff';
    dialog.setAttribute('aria-label', title);
    const header = node('header'), top = node('div'), body = node('section'), message = node('p');
    const close = () => { if (dialog.open) dialog.close(); };
    top.append(node('h2', title), button('Close', close));
    message.setAttribute('role', 'status');
    header.append(top, message);
    dialog.append(header, body);
    studio.element.append(dialog);
    dialog.showModal();
    signal.addEventListener('abort', close, {once:true});
    dialog.addEventListener('close', () => {
      signal.removeEventListener('abort', close);
      dialog.remove();
      if (!signal.aborted) launch.focus();
    }, {once:true});

    const operations = new Map();
    function check() {
      if (!dialog.open || signal.aborted || !context.valid()) throw new DOMException('Staffing panel closed.', 'AbortError');
    }
    async function ask(operation, fields = {}) {
      check();
      const result = await context.files.request(operation, {resource:'shifts', ...fields});
      check();
      return result;
    }
    const get = (action, fields) => ask('staffing-' + action, fields);
    function sign(action, fields) {
      const key = JSON.stringify([action, fields]);
      if (!operations.has(key)) operations.set(key, crypto.randomUUID());
      return get(action, {...fields, target:operations.get(key)});
    }
    function showError(error) {
      if (error.name !== 'AbortError') message.textContent = error.message;
    }
    async function run(task) {
      if (!dialog.open || body.inert) return;
      body.inert = true;
      message.textContent = '';
      try { await task(); }
      catch (error) { showError(error); }
      finally { body.inert = false; }
    }

    async function list() {
      const [boards, companies] = await Promise.all([get('list'), get('catalog')]);
      body.replaceChildren();
      if (companies.length) body.append(button('Publish a roster to staff', () => run(() => setup(companies))));
      if (!boards.length) body.append(node('p', 'No published staffing weeks are available.'));
      for (const board of boards) {
        body.append(card(board.site, node('p', [board.business, 'Week of ' + board.week, board.zone].join(' · ')),
          button('Open ' + board.site + ' week of ' + board.week, () => run(() => detail(board.id)))));
      }
    }

    async function setup(companies) {
      const business = choices(companies), scope = choices([]), roster = choices([]), site = choices([]);
      const week = node('input'), note = reason(), assignments = node('section'), entry = [];
      week.type = 'date';
      week.required = true;
      let after = null, options = [];
      do {
        const result = await ask('project-list', {after});
        entry.push(...result.projects);
        after = result.next;
      } while (after);
      setChoices(roster, entry.map(project => ({id:project.id, label:project.title})));
      const current = studio.inspect();
      if (current.project && entry.some(project => project.id === current.project)) roster.value = current.project;
      let inputs = new Map();
      function accounts() {
        const org = companies.find(row => row.id === business.value);
        const local = options.find(row => row.id === site.value);
        assignments.replaceChildren();
        inputs = new Map();
        if (!org || !local) return;
        for (const person of local.people) {
          const work = choices(org.workers, 'No account assigned');
          work.required = false;
          inputs.set(person.id, work);
          assignments.append(field('Account for ' + person.label, work));
        }
      }
      business.onchange = () => {
        const org = companies.find(row => row.id === business.value);
        setChoices(scope, org?.scopes ?? []);
        accounts();
      };
      site.onchange = accounts;
      async function loadSites() {
        const selected = entry.find(row => row.id === roster.value);
        options = [];
        setChoices(site, options);
        accounts();
        if (!selected) return;
        const result = await get('options', {project:selected.id, revision:selected.acceptedRevision});
        if (roster.value !== selected.id) return;
        options = result;
        setChoices(site, options);
      }
      roster.onchange = () => loadSites().catch(showError);
      if (roster.value) await loadSites();
      body.replaceChildren(button('Back', () => run(list)),
        form('Publish staffing week', [
          field('Business', business), field('Business site', scope), field('Saved roster', roster),
          field('Roster site', site), field('Week starting Monday', week), assignments, field('Publication note', note),
        ], () => run(async () => {
          const selected = entry.find(row => row.id === roster.value);
          if (!selected) throw Error('Choose a saved roster.');
          const bindings = Object.fromEntries(Array.from(inputs, ([employee, account]) => [employee, account.value])
            .filter(([, account]) => account));
          const result = await sign('publish', {business:business.value,scope:scope.value,project:selected.id,
            revision:selected.acceptedRevision,site:site.value,week:week.value,bindings,note:note.value});
          await detail(result.id);
          message.textContent = 'Staffing week published.';
        })));
    }

    async function detail(id, version = null) {
      const board = await get('open', {board:id, version});
      body.replaceChildren(button('All staffing weeks', () => run(list)), node('h3', board.site),
        node('p', 'Week of ' + board.week + ' · ' + board.zone));
      const versions = choices(board.versions.map(n => ({id:n,label:'Revision ' + n})));
      versions.value = String(board.version);
      versions.onchange = () => run(() => detail(id, Number(versions.value)));
      body.append(field('Published revision', versions), node('p', board.note));
      if (!board.current) body.append(node('p', 'This roster is closed.'));
      const list = node('ul'), coverage = node('ul');
      for (const row of board.coverage) {
        const window = row.start && row.end ? row.start + '–' + row.end : 'All day';
        coverage.append(node('li', [row.role, (row.days ?? []).map(day => days[day]).join(', '), window,
          'Required headcount ' + row.count].filter(Boolean).join(' · ')));
      }
      for (const row of board.roster) {
        const shift = node('li', describeShift(row));
        if (board.manage) shift.append(node('p', row.employee));
        if (row.note) shift.append(node('p', row.note));
        list.append(shift);
      }
      body.append(card('Required coverage', coverage.children.length ? coverage : node('p', 'No coverage requirements are recorded.')),
        card(board.manage ? 'Published roster' : 'My published shifts',
          list.children.length ? list : node('p', 'No shifts are assigned in this revision.')));
      if (board.me && board.version === board.latest && board.current && board.roster.length) {
        body.append(workerRequest(board));
      }
      if (board.requests.length) {
        const changes = card('Leave and swaps');
        for (const request of board.requests) changes.append(requestCard(board, request));
        body.append(changes);
      }
    }

    function workerRequest(board) {
      const modes = choices([{id:'leave',label:'Leave for a shift day'}, {id:'swap',label:'Shift swap'}]);
      const shift = choices(board.roster.map(row => ({id:row.id,label:describeShift(row)})));
      const replacement = choices(board.people.filter(row => row.id !== board.me));
      const to = field('Proposed receiving worker', replacement);
      replacement.disabled = true;
      to.hidden = true;
      const detailNote = reason();
      modes.onchange = () => {
        replacement.disabled = modes.value !== 'swap';
        to.hidden = replacement.disabled;
      };
      return card('Request a change', form('Send staffing request', [field('Request type',modes),
        field('My scheduled shift',shift),to,field('Request note',detailNote)], () => run(async () => {
        await sign('request', {board:board.id,version:board.latest,kind:modes.value,shift:shift.value,
          replacement:modes.value === 'swap' ? replacement.value : null,note:detailNote.value});
        await detail(board.id);
        message.textContent = 'Staffing request saved.';
      })));
    }

    function requestCard(board, row) {
      const name = id => board.people.find(p => p.id === id)?.label ?? id;
      const state = row.decision === true ? 'Approved' : row.decision === false || row.consent === false ? 'Declined'
        : row.stale ? 'Shift changed after the request'
        : row.kind === 'swap' && row.consent !== true ? 'Awaiting worker consent' : 'Awaiting supervisor decision';
      const block = card(row.kind === 'leave' ? 'Leave request' : 'Shift swap',
        node('p', [name(row.requester), describeShift(row.shift), state].join(' · ')),
        node('p', row.reason));
      block.dataset.request = row.id;
      if (row.replacement) block.append(node('p', 'Replacement · ' + name(row.replacement)));
      else if (row.recipient) block.append(node('p', 'Proposed replacement · ' + name(row.recipient)));
      if (row.decisionNote) block.append(node('p', row.decisionNote));
      if (!board.current || row.stale || row.decision !== null || row.consent === false) return block;
      if (row.kind === 'swap' && board.me === row.recipient && row.consent === null) {
        for (const [label, accept] of [['Accept swap', true], ['Decline swap', false]]) {
          block.append(button(label, () => run(async () => {
            await get('answer', {request:row.id,accept});
            await detail(board.id);
            message.textContent = 'Swap response saved.';
          })));
        }
      }
      if (board.manage && board.version === board.latest) {
        const note = reason();
        const replacement = choices(board.people.filter(p => p.id !== row.requester));
        const inputs = [field('Decision note', note)];
        if (row.kind === 'leave') inputs.unshift(field('Coverage replacement', replacement));
        const review = form('Approve and publish revision', inputs, () => run(async () => {
          await sign('decide', {request:row.id,revision:board.currentToken,accept:true,
            replacement:row.kind === 'swap' ? row.recipient : replacement.value,note:note.value});
          await detail(board.id);
          message.textContent = 'Approved revision published.';
        }));
        review.querySelector('button').disabled = row.kind === 'swap' && row.consent !== true;
        review.append(button('Decline request', () => run(async () => {
          if (!note.reportValidity()) return;
          await sign('decide', {request:row.id,revision:board.currentToken,accept:false,replacement:null,note:note.value});
          await detail(board.id);
          message.textContent = 'Decline saved.';
        })));
        block.append(review);
      }
      return block;
    }

    void run(list);
  }
}
