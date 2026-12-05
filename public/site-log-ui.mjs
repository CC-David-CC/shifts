export function node(tag, value) {
  const element = document.createElement(tag);
  if (value != null) element.textContent = value;
  return element;
}

export function button(label, action) {
  const element = node('button', label);
  element.type = 'button';
  element.onclick = action;
  return element;
}

export function field(label, control) {
  const element = node('label', label);
  element.className = 'staff-field';
  element.append(control);
  return element;
}

export function input(type, limit) {
  const element = node(type === 'textarea' ? 'textarea' : 'input');
  if (type !== 'textarea') element.type = type;
  if (limit) element.maxLength = limit;
  element.required = true;
  return element;
}

export function select(rows, label) {
  const element = node('select');
  element.required = true;
  element.add(new Option('Choose an option', ''));
  rows.forEach((row, index) => element.add(new Option(label(row), String(index))));
  return element;
}

export function form(label, children, action) {
  const element = node('form');
  element.append(...children, node('button', label));
  element.onsubmit = event => {
    event.preventDefault();
    action();
  };
  return element;
}

export function article(label, ...children) {
  const element = node('article');
  element.append(node('h4', label), ...children);
  return element;
}

export function time(value, zone, seconds = false) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone:zone, year:'numeric', month:'short', day:'numeric', hour:'2-digit', minute:'2-digit', second:seconds ? '2-digit' : undefined, hourCycle:'h23',
  }).format(new Date(value));
}

export function installSiteLog(studio, context, signal, title, prefix, setup) {
  const launch = button(title, open);
  studio.element.querySelector('.binary-studio-tools').append(launch);

  function open() {
    if (!context.valid() || signal.aborted || studio.element.querySelector('dialog[open]')) return;
    const dialog = node('dialog'), header = node('header'), top = node('div');
    const status = node('p'), body = node('section');
    dialog.className = 'binary-studio-staff';
    dialog.setAttribute('aria-label', title);
    status.setAttribute('role', 'status');
    const close = () => { if (dialog.open) dialog.close(); };
    top.append(node('h2', title), button('Close', close));
    header.append(top, status);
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
    function current() {
      if (!dialog.open || signal.aborted || !context.valid()) {
        throw new DOMException(title + ' closed.', 'AbortError');
      }
    }
    async function call(command, fields = {}) {
      current();
      const result = await context.files.request(prefix + command, {resource:'shifts', ...fields});
      current();
      return result;
    }
    function signed(command, fields) {
      const key = JSON.stringify([command, fields]);
      if (!targets.has(key)) targets.set(key, crypto.randomUUID());
      return call(command, {...fields,target:targets.get(key)});
    }
    async function run(task) {
      if (body.inert || !dialog.open) return;
      body.inert = true;
      status.textContent = '';
      try { await task(); }
      catch (error) {
        if (dialog.open && error.name !== 'AbortError') status.textContent = error.message;
      } finally { body.inert = false; }
    }
    async function projects(resource) {
      const rows = [];
      let after = null;
      do {
        const page = await context.files.request('project-list', {resource,after});
        current();
        rows.push(...page.projects);
        after = page.next;
      } while (after);
      return rows;
    }

    setup({body,status,close,current,call,signed,run,projects});
  }
}
