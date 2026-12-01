"""Check registered Files access to rosters in a transaction on a disposable PostgreSQL clone."""
from contextlib import contextmanager
from copy import deepcopy
from hashlib import sha256
import json
import secrets
import time
from uuid import uuid4

import psycopg


def portfolio(base):
    project=deepcopy(base)
    employee=project['employees'][0]
    key=employee['id']
    project['location']={'id':'us','name':'Yard','zone':'America/Los_Angeles'}
    shift=project['shifts'][0]
    day={'off':False,'start':'08:00','end':'17:00'}
    project['availability'][key]={'days':[dict(day,off=i>=5) for i in range(7)],
        'exceptions':[dict(id='leave1',**{'from':'2026-11-05','to':'2026-11-06'},note='Family appointment'),
                      dict(id='leave2',**{'from':'2026-11-12','to':'2026-11-12'},note='Training')]}
    row={k:shift[k] for k in ('id','date','start','end','role','assigneeId','note','breakMinutes')}
    row['employee']=employee['name']
    project['settings'].update(currency='USD',roles=[{'id':'crew','name':'Ground helper'}],
        rules={'minRestHours':10,'maxDailyHours':None,'maxConsecutiveDays':5},
        coverage=[{'id':'cover','role':'Ground helper','days':[1,3,5],'count':2,'start':'08:00','end':'12:00'}],
        publications=[{'week':'2026-11-02','revision':1,'publishedAt':'2026-10-30T18:00:00Z','reason':'','rows':[dict(row)]},
                      {'week':'2026-11-02','revision':2,'publishedAt':'2026-11-01T18:00:00Z','reason':'Rain delay',
                       'rows':[dict(row,start='09:00')]}])
    project['employees'].append(dict(employee,id='floater',name='Lane Flood'))
    project['swaps']=[{'id':'active','shiftId':shift['id'],'fromEmployeeId':key,'toEmployeeId':'floater',
        'status':'pending','reason':'Cover requested','createdAt':base['exportedAt'],'resolvedAt':None,
        'shiftSnapshot':{k:shift[k] for k in ('date','start','end','role')}},
        {'id':'retired','shiftId':'retired-shift','fromEmployeeId':'former','toEmployeeId':key,'status':'cancelled',
        'createdAt':base['exportedAt'],'resolvedAt':base['exportedAt'],
        'shiftSnapshot':{'date':'2026-10-29','start':'23:00','end':'06:00','role':'Overnight'}}]
    secondary=deepcopy(base)
    secondary.pop('version');secondary.pop('projectId')
    secondary['employees'][0].update(name='Ren Aoki',hourlyRate=3000)
    secondary['shifts'][0].update(start='22:00',end='06:00',breakMinutes=40)
    secondary['attendance'][shift['id']].update(clockIn='22:05',clockOut='05:55')
    secondary['settings']={'currency':'JPY'}
    project['locations']=[{'location':{'id':'jp','name':'Depot','zone':'Asia/Tokyo'},'backup':secondary}]
    return project


def verify(database,documents,*,generated=False):
    if not database.startswith('webos_qa_shifts_'):
        raise ValueError('Disposable Shifts database required')
    checks=[]
    with psycopg.connect(dbname=database) as db:
        execute=db.execute
        epochs=execute('SELECT t.epoch::text,a.epoch::text FROM webos_files.tree_authority t CROSS JOIN webos_files.admission_authority a').fetchone()
        def check(label,predicate):
            assert predicate,label
            checks.append(label)

        def principal(enrolled):
            who,sid='user:'+str(uuid4()),str(uuid4())
            x,y=secrets.token_urlsafe(32),secrets.token_urlsafe(32)
            execute('INSERT INTO webos_identity.account(subject,username,password_hash,created) VALUES(%s,%s,%s,1)',
                    (who,'qashifts'+uuid4().hex[:12],'unusable'))
            execute('INSERT INTO webos_identity.registered_session VALUES(%s,%s,%s,0,%s,%s,%s)',
                    (secrets.token_urlsafe(32),sid,who,int(time.time())+600,x,y))
            if enrolled:execute("INSERT INTO webos_files.app_preview VALUES('shifts',%s)",(who,))
            return who,sid,x,y,*epochs

        @contextmanager
        def session(credentials):
            with db.transaction():
                execute('SET LOCAL ROLE webos_live_files')
                assert execute('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user').fetchone()==(False,False)
                for k,v in zip(('subject','session','key_x','key_y','tree_epoch','admission_epoch'),credentials,strict=True):
                    execute('SELECT set_config(%s,%s,true)',('webos_files.'+k,v))
                if execute('SELECT webos_files.open_home()').fetchone()==('pending',):
                    execute("SELECT webos_files.finish_tree_home(ARRAY['Documents'])")
                yield
                execute('RESET ROLE')

        def reject(label,code,work):
            try:
                with db.transaction():work()
            except psycopg.Error as e:
                if e.sqlstate!=code:raise
            else:raise AssertionError(label)
            checks.append(label)

        filename='Branch rota.shifts'
        def save(project,before=None,name=filename):
            raw=json.dumps(project,ensure_ascii=False).encode()
            accepted=f'{before[0]}.{before[1]}' if before else None
            return execute('SELECT * FROM webos_files.accept_file(%s,%s,%s,%s,%s)',
                ([name],before[2] if before else None,raw,sha256(raw).hexdigest(),accepted)).fetchone()

        def open_file(ref,name=filename):
            return json.loads(execute('SELECT webos_shifts.open_native(%s,%s,%s)',([name],*ref[:2])).fetchone()[0])

        owner,worker,control=(principal(v) for v in (True,True,False))
        with session(owner):
            current=None
            for key in ('Crew - Start','Crew - Reference','Crew','Shifts - Start','Shifts - Reference'):
                current=save(documents[key],current)
                check(key+' ZIP file reconstructs from normalized rows',open_file(current)==documents[key])
            first=documents['Crew - Reference']
            rich=portfolio(first)
            prev=current
            current=save(rich,prev)
            check('Two sites retain distinct people, pay, shifts and clocks with the same native IDs',open_file(current)==rich)
            check('Identical retry reuses the exact accepted token',save(rich,current)==current)
            reject('Concurrent stale roster refused','WF409',lambda:save(first,prev))
            copy=save(first,name='Recovered rota.shifts')
            check('Newer portfolio and independent unsaved draft both reopen',open_file(current)==rich and open_file(copy,'Recovered rota.shifts')==first)
            reject('Direct runtime roster table read refused','42501',lambda:execute('TABLE webos_shifts.employee'))
            reject('Unscoped runtime export refused','42501',lambda:execute('SELECT webos_shifts.export_native(1)'))
            def invalid(label,change):
                altered=deepcopy(rich)
                change(altered)
                reject(label,'22023',lambda:save(altered,current))
            invalid('Other app',lambda d:d.update(app='hiring'))
            invalid('Unsupported version',lambda d:d.update(schemaVersion=2))
            invalid('Duplicate employee in one site',lambda d:d['employees'].append(d['employees'][0]))
            invalid('Cross-site current availability',lambda d:d['locations'][0]['backup']['availability'].update(floater={'exceptions':[]}))
            invalid('Attendance without corresponding local shift',lambda d:d['attendance'].update(missing={'status':'present'}))
            invalid('Duplicated site ID',lambda d:d['locations'][0]['location'].update(id='us'))
            invalid('Duplicated site name',lambda d:d['locations'][0]['location'].update(name='YARD'))
            invalid('Unknown site zone',lambda d:d['location'].update(zone='Yard/Local'))
            invalid('Nested site',lambda d:d['locations'][0]['backup'].update(locations=[]))
            invalid('Impossible calendar day',lambda d:d['shifts'][0].update(date='2026-02-30'))
            invalid('Break equals shift duration',lambda d:d['shifts'][0].update(breakMinutes=240))
            invalid('Invalid clock time',lambda d:d['attendance']['shift004'].update(clockOut='29:00'))
            invalid('Invalid present state',lambda d:d['attendance']['shift004'].update(status='unknown'))
            invalid('Reversed leave interval',lambda d:d['availability']['pip']['exceptions'][0].update(to='2026-11-04'))
            invalid('Duplicate coverage day',lambda d:d['settings']['coverage'][0]['days'].append(1))
            invalid('Missing substitute for pending swap',lambda d:d['swaps'][0].update(toEmployeeId='missing'))
            invalid('Changed publication chronology',lambda d:d['settings']['publications'][1].update(revision=3))
            invalid('Published shift outside its week',lambda d:d['settings']['publications'][0]['rows'][0].update(date='2026-11-10'))
            invalid('Fractional publication revision',lambda d:d['settings']['publications'][1].update(revision=2.2))
            invalid('Incomplete publication row',lambda d:d['settings']['publications'][0]['rows'][0].pop('note'))
            invalid('Fractional published break',lambda d:d['settings']['publications'][0]['rows'][0].update(breakMinutes=2.5))
            invalid('Excessive minimum rest',lambda d:d['settings']['rules'].update(minRestHours=25))
            invalid('Invalid overtime multiplier',lambda d:d['settings'].update(overtimeMultiplier=0.5))
            invalid('Fractional grace period',lambda d:d['settings'].update(graceMinutes=2.25))
            invalid('Puter share-site pointer refused',lambda d:d['settings'].update(shareSite='external'))
            check('Rejected changes leave current project intact',open_file(current)==rich)
        with session(worker):
            personal=save(first)
            check('A second Files principal gets an independent roster with colliding project and employee IDs',personal[0]!=current[0] and open_file(personal)==first)
            reject('Another enrolled user cannot reopen owner edition using a known token','WF409',lambda:open_file(current))
        with session(control):
            reject('Ordinary account cannot import a staged roster','42501',lambda:save(first))
        execute("DELETE FROM webos_files.app_preview WHERE (app,subject)=('shifts',%s)",(owner[0],))
        with session(owner):
            reject('Withdrawing enrollment blocks opening the existing roster','42501',lambda:open_file(current))
        key=(owner[0],*current[:2])
        rows=execute("""SELECT s.profile->>'name',e.body->>'name',e.body->>'hourlyRate',j.body->>'start',j.body->>'end',a.body->>'clockIn',a.body->>'clockOut'
        FROM webos_shifts.snapshot b JOIN webos_shifts.site s ON s.parent=b.row_id JOIN webos_shifts.planned_shift j ON j.parent=s.row_id
        JOIN webos_shifts.employee e ON (e.parent,e.native_id)=(s.row_id,j.assignee)
        JOIN webos_shifts.attendance a ON (a.parent,a.member)=(s.row_id,j.native_id) WHERE (b.subject,b.item,b.ordinal)=(%s,%s,%s) ORDER BY s.pos""",key).fetchall()
        check('Independent query gives Pip four planned and three actual hours and a separate Tokyo overnight shift',
              rows==[('Yard','Pip Lane','25','08:00','12:00','08:00','11:00'),('Depot','Ren Aoki','3000','22:00','06:00','22:05','05:55')])
        if generated:
            revision=execute("""SELECT r.codec,r.opaque_digest,r.digest=encode(sha256(c.bytes),'hex'),
                     NOT EXISTS(SELECT FROM webos_files.content b WHERE b.digest=r.digest),convert_from(c.bytes,'UTF8')
                FROM webos_files.revision r CROSS JOIN LATERAL (
                    SELECT webos_files.revision_bytes(r.subject,r.id,r.ordinal) AS bytes) c
                WHERE (r.subject,r.id,r.ordinal)=(%s,%s,%s)""",key).fetchone()
            check('Generated roster matches the accepted checksum without a serialized copy',
                  revision[:4]==('shifts/1-json-1',None,True,True) and json.loads(revision[4])==rich)
        db.rollback()
    return dict(checks=checks,siteResults=rows)
