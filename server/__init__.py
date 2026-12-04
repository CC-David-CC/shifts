"""Signed Shifts rosters and scoped crew attendance."""


import base64
import re
from uuid import UUID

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
    if request.get('resource') != 'shifts' or not isinstance(op, str) or op not in FIELDS:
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
