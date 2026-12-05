"""Signed Shifts rosters and scoped crew attendance."""


import base64
from datetime import date, datetime
import re
from uuid import UUID

from psycopg.types.json import Jsonb

from webos_storage.policy import Denied, exact, parts
from webos_storage.team_projects import set_worker_membership


def read_native_project(db, names, item, ordinal):
    row = db.execute(
        'SELECT webos_shifts.open_native(%s, %s, %s)', (names, item, ordinal)
    ).fetchone()
    return row[0]


FIELDS = {
    'project-list': ('after',),
    'project-open': ('project', 'expectedRevision'),
    'project-save': ('project', 'title', 'expectedRevision', 'data'),
    'crew-list': (),
    'business-create': ('business', 'name'),
    'business-member': ('business', 'worker', 'active'),
    'crew-options': ('business', 'path', 'revision'),
    'crew-assign': ('business', 'path', 'revision', 'row', 'worker', 'previous'),
    'crew-report': ('business', 'assignment', 'revision', 'previous', 'requestId', 'status', 'clockIn', 'clockOut', 'note'),
    'crew-withdraw': ('business', 'assignment', 'report', 'reason'),
    'crew-review': ('business', 'path', 'revision', 'report', 'outcome', 'reason'),
}

SCHEDULE_COMMANDS = {
    'staffing-list': ('staffing_list', ()),
    'staffing-catalog': ('staffing_catalog', ()),
    'staffing-options': ('staffing_options', ('project', 'revision')),
    'staffing-open': ('staffing_open', ('board', 'version')),
    'staffing-publish': ('staffing_publish', ('target', 'business', 'scope', 'project', 'revision', 'site', 'week', 'bindings', 'note')),
    'staffing-request': ('staffing_file', ('target', 'board', 'version', 'kind', 'shift', 'replacement', 'note')),
    'staffing-answer': ('staffing_answer', ('request', 'accept')),
    'staffing-decide': ('staffing_decide', ('request', 'target', 'revision', 'accept', 'replacement', 'note')),
    'shift-relief-list': ('relief_list', ()),
    'shift-relief-open': ('relief_open', ('incident',)),
    'shift-relief-options': ('relief_options', ('board', 'shift')),
    'shift-relief-dispatch': ('relief_dispatch', (
        'target', 'board', 'version', 'shift', 'replacement', 'visitAssignment', 'instructions', 'issues')),
    'shift-relief-reoffer': ('relief_reoffer', ('incident', 'target', 'previousOffer', 'replacement', 'note')),
    'shift-relief-answer': ('relief_answer', ('offer', 'accept')),
    'shift-relief-arrive': ('relief_arrive', ('offer', 'target')),
    'patrol-list': ('patrol_list', ()),
    'patrol-open': ('patrol_open', ('patrol',)),
    'patrol-options': ('patrol_options', ('board', 'source', 'project', 'revision')),
    'patrol-start': ('patrol_start', (
        'target', 'board', 'version', 'shift', 'nextBoard', 'nextVersion', 'nextShift',
        'propertyProject', 'propertyRevision', 'propertyBook', 'property',
        'fieldProject', 'fieldRevision', 'fieldBranch', 'client', 'fieldProperty', 'area', 'instructions', 'plan')),
    'patrol-observe': ('patrol_observe', ('patrol', 'round', 'target', 'observedAt', 'note')),
    'patrol-defect': ('patrol_add_defect', ('patrol', 'round', 'target', 'title', 'detail')),
    'patrol-sign': ('patrol_sign_handover', ('patrol', 'target', 'note')),
    'patrol-accept': ('patrol_accept_handover', ('patrol',)),
    'patrol-approve': ('patrol_approve', ('patrol', 'target', 'note')),
    'patrol-receive': ('patrol_receive', ('patrol', 'folder')),
    'fire-watch-list': ('watch_list', ()),
    'fire-watch-open': ('watch_open', ('watch',)),
    'fire-watch-options': ('watch_options', ('board', 'watch', 'project', 'revision')),
    'fire-watch-start': ('watch_start', ('target', 'board', 'propertyProject', 'propertyRevision',
                                        'propertyBook', 'property', 'restoration', 'fieldRevision', 'authority', 'area', 'instructions')),
    'fire-watch-assign': ('watch_assign', ('watch', 'target', 'board', 'version', 'shift')),
    'fire-watch-handover': ('watch_handover', ('watch', 'duty', 'target', 'note')),
    'fire-watch-arrive': ('watch_arrive', ('watch', 'duty')),
    'fire-watch-end-duty': ('watch_end_duty', ('watch', 'duty', 'action', 'note')),
    'fire-watch-entry': ('watch_entry', ('watch', 'duty', 'target', 'note')),
    'fire-watch-request': ('watch_request', ('watch', 'target', 'note')),
    'fire-watch-release': ('watch_release', ('watch', 'target', 'authorization', 'note')),
    'fire-watch-receive': ('watch_receive', ('watch', 'folder')),
}
SCHEDULE_READS = {'staffing-list', 'staffing-catalog', 'staffing-options', 'staffing-open',
                  'shift-relief-list', 'shift-relief-open', 'shift-relief-options',
                  'patrol-list', 'patrol-open', 'patrol-options',
                  'fire-watch-list', 'fire-watch-open', 'fire-watch-options'}


def site_log_argument(key, value):
    if key == 'round':
        if type(value) is not int or not 1 <= value <= 40:
            raise Denied('Choose a patrol round')
    elif key == 'observedAt':
        if not isinstance(value, str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}', value):
            raise Denied('Enter the date and time at the site')
        try:
            return datetime.fromisoformat(value)
        except ValueError:
            raise Denied('Enter a valid date and time') from None
    elif key == 'plan':
        if not isinstance(value, list) or not 1 <= len(value) <= 40:
            raise Denied('Schedule between one and 40 rounds')
        for entry in value:
            if not isinstance(entry, dict) or entry.keys() != {'minutes', 'checkpoint'}:
                raise Denied('Enter a time and checkpoint for each round')
            minutes, checkpoint = entry['minutes'], entry['checkpoint']
            if type(minutes) is not int or not 1 <= minutes <= 1500 or not isinstance(checkpoint, str) \
                    or not 1 <= len(checkpoint.strip()) <= 160 or '\x00' in checkpoint:
                raise Denied('Enter a valid time and checkpoint for each round')
        return Jsonb(value)
    elif key == 'folder':
        return list(parts(value))
    elif key == 'authority':
        if not isinstance(value, str) or not value.startswith('user:'):
            raise Denied('Select a designated account')
        identifier(value[5:])
    elif key == 'action':
        if value not in ('cancel', 'leave'):
            raise Denied('Choose a coverage action')
    else:
        limit = {'area': 200, 'title': 120, 'note': 2000, 'detail': 2000, 'instructions': 2000,
                 'authorization': 160}.get(key, 500)
        if not isinstance(value, str) or not 1 <= len(value.strip()) <= limit or '\x00' in value:
            raise Denied('Complete the highlighted site log details')
    return value


def schedule_request(store, principal, request):
    operation = request['operation']
    function, fields = SCHEDULE_COMMANDS[operation]
    exact(request, ('resource', 'operation', *fields))
    arguments = []
    for key in fields:
        value = request[key]
        if value is None and ((operation == 'patrol-options' and request['source'] == 'shifts' and key in {'project', 'revision'})
                              or operation == 'fire-watch-options'):
            arguments.append(None)
            continue
        if key in {'target', 'business', 'scope', 'project', 'board', 'request', 'incident', 'offer',
                   'previousOffer', 'visitAssignment', 'patrol', 'nextBoard', 'propertyProject', 'fieldProject',
                   'watch', 'duty', 'restoration'}:
            value = identifier(value)
        elif key in {'version', 'nextVersion'}:
            if (value is not None or operation != 'staffing-open') and (type(value) is not int or not 0 < value < 2**63):
                raise Denied('Choose a published edition')
        elif key == 'accept':
            if type(value) is not bool:
                raise Denied('Choose a decision')
        elif key in {'revision', 'propertyRevision', 'fieldRevision'}:
            value = accepted_revision(value)
        elif key == 'week':
            if not isinstance(value, str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value):
                raise Denied('Choose a week starting on Monday')
            try:
                value = date.fromisoformat(value)
            except ValueError:
                raise Denied('Choose a valid date') from None
        elif key == 'bindings':
            if not isinstance(value, dict) or not 1 <= len(value) <= 200:
                raise Denied('Choose the enrolled accounts for this roster')
            for employee, worker in value.items():
                if not 1 <= len(employee) <= 256 or '\x00' in employee or not isinstance(worker, str) or not worker.startswith('user:'):
                    raise Denied('Choose the enrolled account for each named worker')
                identifier(worker[5:])
            value = Jsonb(value)
        elif operation.startswith(('patrol-', 'fire-watch-')):
            value = site_log_argument(key, value)
        elif not (value is None and (key == 'replacement' or (operation == 'shift-relief-options' and key == 'shift'))):
            limit = 2000 if key in ('instructions', 'issues') else 500
            if not isinstance(value, str) or not 1 <= len(value.strip()) <= limit or '\x00' in value:
                raise Denied('Complete the highlighted roster details')
        arguments.append(value)
    placeholders = ','.join('%s' for _ in fields)
    connection = store.tree if operation in SCHEDULE_READS else store.mutation
    with connection(principal) as db:
        return db.execute(f'SELECT webos_shifts.{function}({placeholders})', arguments).fetchone()[0]
MAX_PROJECT_BYTES = 128 * 1024 * 1024


def identifier(value):
    if isinstance(value, str):
        try:
            if str(UUID(value)) == value:
                return value
        except ValueError:
            pass
    raise Denied('Expected an immutable identifier')


def accepted_revision(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9a-f-]{36}\.[1-9][0-9]{0,18}', value):
        raise Denied('Expected an accepted revision')
    identifier(value.split('.')[0])
    return value


def receipt(row):
    item, title, revision, digest, size = row[:5]
    return {'id': str(item), 'title': title, 'acceptedRevision': revision, 'sha256': digest, 'bytes': size}


def project_request(store, principal, op, request):
    if op == 'project-list':
        after = request['after']
        with store.tree(principal) as db:
            rows = db.execute('SELECT * FROM webos_shifts.list_projects(%s)',
                              (None if after is None else identifier(after),)).fetchall()
        return {'projects': [receipt(row) for row in rows[:64]], 'next': str(rows[63][0]) if len(rows) > 64 else None}

    item = identifier(request['project'])
    expected = request['expectedRevision']
    if expected is not None and not accepted_revision(expected).startswith(item+'.'):
        raise Denied('Expected the selected roster revision')
    if op == 'project-open':
        with store.tree(principal) as db:
            row = db.execute('SELECT * FROM webos_shifts.open_project(%s,%s)', (item, expected)).fetchone()
        return {**receipt(row), 'data': base64.b64encode(row[5]).decode('ascii')}

    title, encoded = request['title'], request['data']
    if not isinstance(title, str) or title != title.strip() or not 1 <= len(title) <= 120:
        raise Denied('Expected a Shifts roster name')
    if not isinstance(encoded, str) or not 0 < len(encoded) <= 4*((MAX_PROJECT_BYTES+2)//3):
        raise Denied('Expected a bounded Shifts roster')
    try:
        body = base64.b64decode(encoded, validate=True)
    except ValueError:
        raise Denied('Invalid Shifts roster encoding') from None
    with store.mutation(principal) as db:
        row = db.execute('SELECT * FROM webos_shifts.save_project(%s,%s,%s,%s)', (item, title, expected, body)).fetchone()
    return receipt(row)


def dispatch(store, principal, request):
    op = request.get('operation')
    if request.get('resource') != 'shifts' or not isinstance(op, str):
        raise Denied('Unknown crew command')
    if op in SCHEDULE_COMMANDS:
        return schedule_request(store, principal, request)
    if op not in FIELDS:
        raise Denied('Unknown crew command')
    catalog = 'path' in FIELDS[op] and 'project' in request
    fields = ('project' if catalog and field == 'path' else field for field in FIELDS[op])
    exact(request, ['resource', 'operation', *fields])
    if op in ('project-list', 'project-open', 'project-save'):
        return project_request(store, principal, op, request)
    ids = {key: identifier(request[key]) for key in ('business', 'assignment', 'report', 'requestId') if key in request}
    team = ids.get('business')
    target = identifier(request['project']) if catalog else list(parts(request['path'])) if 'path' in request else None
    revision = accepted_revision(request['revision']) if 'revision' in request else None
    if catalog and not revision.startswith(target+'.'):
        raise Denied('Expected the selected roster revision')
    previous = request.get('previous')
    if previous is not None:
        identifier(previous)
    worker = request.get('worker')
    if worker is not None or op == 'business-member':
        if not isinstance(worker, str) or not worker.startswith('user:'):
            raise Denied('Expected a WebOS account ID')
        identifier(worker[5:])
    for key, maximum in [('name', 120), ('note', 500), ('reason', 500), ('clockIn', 5), ('clockOut', 5)]:
        if key in request and (not isinstance(request[key], str) or len(request[key]) > maximum):
            raise Denied('Invalid '+key)
    with store.tree(principal) as db:
        if op == 'crew-list':
            shifts = db.execute('SELECT * FROM webos_shifts.my_crew()').fetchall()
            teams = db.execute('SELECT * FROM webos_teams.my_businesses()').fetchall()
            return {'shifts': [row[0] for row in shifts], 'businesses': [
                {'id': str(b), 'name': name, 'role': role} for b, name, role in teams]}
        if op in ('business-create', 'business-member'):
            if not db.execute("SELECT webos_files.preview_available('shifts')").fetchone()[0]:
                raise Denied('Shifts preview unavailable')
            if op == 'business-create':
                db.execute('SELECT webos_teams.create_business(%s,%s)', (team, request['name'].strip()))
            else:
                if not isinstance(request['active'], bool):
                    raise Denied('Expected membership state')
                return {'business': team, **set_worker_membership(db, team, worker, request['active'])}
            return {'business': team}
        if op == 'crew-options':
            query = ('SELECT webos_shifts.catalog_crew_options(%s,%s,%s)' if catalog else
                     'SELECT webos_shifts.crew_options(%s,%s,%s)')
            return db.execute(query, (team, target, revision)).fetchone()[0]
        if op == 'crew-assign':
            row = request['row']
            if not isinstance(row, str) or not re.fullmatch('[1-9][0-9]{0,18}', row) or int(row) > 9223372036854775807:
                raise Denied('Choose a saved shift')
            query = ('SELECT webos_shifts.catalog_assign_crew(%s,%s,%s,%s,%s,%s)' if catalog else
                     'SELECT webos_shifts.assign_crew(%s,%s,%s,%s,%s,%s)')
            assigned, = db.execute(query, (team, target, revision, int(row), worker, previous)).fetchone()
            return {'assignment': str(assigned) if assigned else None}
        if op == 'crew-report':
            if request['status'] not in ('present', 'late', 'absent'):
                raise Denied('Expected an attendance status')
            report, = db.execute('SELECT webos_shifts.submit_report(%s,%s,%s,%s,%s,%s,%s,%s,%s)',
                                 (team, ids['assignment'], revision, previous, ids['requestId'], request['status'],
                                  request['clockIn'], request['clockOut'], request['note'])).fetchone()
            return {'report': str(report)}
        if op == 'crew-withdraw':
            db.execute('SELECT webos_shifts.withdraw_report(%s,%s,%s,%s)',
                       (team, ids['assignment'], ids['report'], request['reason']))
            return {'withdrawn': True}
        if request['outcome'] not in ('approved', 'returned'):
            raise Denied('Expected a review decision')
        query = ('SELECT webos_shifts.catalog_review_report(%s,%s,%s,%s,%s,%s)' if catalog else
                 'SELECT webos_shifts.review_report(%s,%s,%s,%s,%s,%s)')
        accepted, = db.execute(query, (team, target, revision, ids['report'], request['outcome'], request['reason'])).fetchone()
        return {'acceptedRevision': accepted}
