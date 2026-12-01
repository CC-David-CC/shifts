"""Open an accepted roster in its owner's authenticated WebOS Files session."""


import re
from uuid import UUID

from webos_storage.policy import Denied, exact, parts


def read_native_project(db, names, item, ordinal):
    row = db.execute(
        'SELECT webos_shifts.open_native(%s, %s, %s)', (names, item, ordinal)
    ).fetchone()
    return row[0]


FIELDS = {
    'crew-list': (),
    'business-create': ('business', 'name'),
    'business-member': ('business', 'worker', 'active'),
    'crew-options': ('business', 'path', 'revision'),
    'crew-assign': ('business', 'path', 'revision', 'row', 'worker', 'previous'),
    'crew-report': ('business', 'assignment', 'revision', 'previous', 'requestId', 'status', 'clockIn', 'clockOut', 'note'),
    'crew-withdraw': ('business', 'assignment', 'report', 'reason'),
    'crew-review': ('business', 'path', 'revision', 'report', 'outcome', 'reason'),
}


def identifier(value):
    if isinstance(value, str):
        try:
            if str(UUID(value)) == value:
                return value
        except ValueError:
            pass
    raise Denied('Expected an immutable identifier')


def dispatch(store, principal, request):
    op = request.get('operation')
    if request.get('resource') != 'shifts' or not isinstance(op, str) or op not in FIELDS:
        raise Denied('Unknown crew command')
    exact(request, ['resource', 'operation', *FIELDS[op]])
    ids = {key: identifier(request[key]) for key in ('business', 'assignment', 'report', 'requestId') if key in request}
    team = ids.get('business')
    path = list(parts(request['path'])) if 'path' in request else None
    revision = request.get('revision')
    if 'revision' in request and (not isinstance(revision, str) or not re.fullmatch(r'[0-9a-f-]{36}\.[1-9][0-9]{0,18}', revision)):
        raise Denied('Expected an accepted revision')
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
                db.execute('SELECT webos_teams.set_worker(%s,%s,%s)', (team, worker, request['active']))
            return {'business': team}
        if op == 'crew-options':
            return db.execute('SELECT webos_shifts.crew_options(%s,%s,%s)', (team, path, revision)).fetchone()[0]
        if op == 'crew-assign':
            row = request['row']
            if not isinstance(row, str) or not re.fullmatch('[1-9][0-9]{0,18}', row) or int(row) > 9223372036854775807:
                raise Denied('Choose a saved shift')
            assigned, = db.execute('SELECT webos_shifts.assign_crew(%s,%s,%s,%s,%s,%s)',
                                   (team, path, revision, int(row), worker, previous)).fetchone()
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
        receipt, = db.execute('SELECT webos_shifts.review_report(%s,%s,%s,%s,%s,%s)',
                              (team, path, revision, ids['report'], request['outcome'], request['reason'])).fetchone()
        return {'acceptedRevision': receipt}
