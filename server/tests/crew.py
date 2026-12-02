"""Run crew attendance acceptance as separate Files principals on a disposable PostgreSQL clone."""
from contextlib import contextmanager
from copy import deepcopy
from hashlib import sha256
import json
import secrets
import time
from uuid import uuid4

import psycopg


def verify_crew(database, document, *, generated=False, catalog=False, registered=False, retirement=False, migrations=()):
    prefix='webos_qa_shifts_generated' if generated else 'webos_qa_shifts_team_'
    if retirement:
        expected_database, count = (
            ('webos_qa_retired_field_service_package01',230) if migrations else ('webos_qa_retired_shifts_package01',231)
        )
        if (database,generated,registered)!=(expected_database,True,True):
            raise ValueError('Use the isolated Shifts retirement restore')
    elif not database.startswith(prefix) and not (registered and database=='webos_qa_lantern_financing_verified01'):
        raise ValueError('A disposable Shifts team database is required')
    checks = []
    path = ['Crew.shifts']
    with psycopg.connect(dbname=database) as db:
        sql = db.execute
        epochs = sql('SELECT t.epoch::text,a.epoch::text FROM webos_files.tree_authority t CROSS JOIN webos_files.admission_authority a').fetchone()
        if retirement:
            assert sql('SELECT count(*) FROM webos_release.migration').fetchone()==(count,)
            if migrations:
                sql('SET LOCAL ROLE webos_live_migrator')
                for migration in migrations:
                    sql(migration)
                sql('RESET ROLE')
        elif registered:
            sql("INSERT INTO webos_files.released_app VALUES('shifts')")
            sql('INSERT INTO webos_teams.registered_access VALUES(true)')

        def account(*, command_only=False):
            who, sid = 'user:'+str(uuid4()), str(uuid4())
            x,y = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
            sql('INSERT INTO webos_identity.account(subject,username,password_hash,created) VALUES(%s,%s,%s,1)',
                (who, 'qashifts'+uuid4().hex[:12], 'unusable'))
            sql('INSERT INTO webos_identity.registered_session VALUES(%s,%s,%s,0,%s,%s,%s)',
                (secrets.token_urlsafe(32),sid,who,int(time.time())+600,x,y))
            if not registered:
                sql('INSERT INTO webos_teams.enrolled VALUES(%s)',(who,))
                sql("INSERT INTO webos_files.app_preview VALUES('shifts',%s)",(who,))
            if command_only:
                sql('INSERT INTO webos_files.command_only_account VALUES(%s)',(who,))
            return who,sid,x,y,*epochs

        @contextmanager
        def session(creds, ready=True):
            with db.transaction():
                sql('SET LOCAL ROLE webos_live_files')
                assert sql('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user').fetchone()==(False,False)
                for k,v in zip(('subject','session','key_x','key_y','tree_epoch','admission_epoch'),creds,strict=True):
                    sql('SELECT set_config(%s,%s,true)',('webos_files.'+k,v))
                if ready and sql('SELECT webos_files.open_home()').fetchone()==('pending',):
                    sql("SELECT webos_files.finish_tree_home(ARRAY['Documents'])")
                yield
                sql('RESET ROLE')

        def one(stmt,*args):
            return sql(stmt,args).fetchone()[0]

        def deny(label,code,perform):
            try:
                with db.transaction():
                    perform()
            except psycopg.Error as err:
                if err.sqlstate!=code:
                    raise
            else:
                raise AssertionError(label)
            checks.append(label)

        def check(label,condition):
            assert condition, label
            checks.append(label)

        def token(rev):
            return f'{rev[0]}.{rev[1]}'

        def catalog_row(row):
            item,_,revision,digest,*rest=row
            return (item,int(revision.split('.')[1]),digest,*rest)

        def save(doc,rev=None,item=None):
            raw=json.dumps(doc,ensure_ascii=False).encode()
            if catalog:
                return catalog_row(sql('SELECT * FROM webos_shifts.save_project(%s,%s,%s,%s)',
                    (item or (rev[0] if rev else uuid4()),'Crew calendar',token(rev) if rev else None,raw)).fetchone())
            return sql('SELECT * FROM webos_files.accept_file(%s,%s,%s,%s,%s)',
                (path,rev[2] if rev else None,raw,sha256(raw).hexdigest(),token(rev) if rev else None)).fetchone()

        def options(base):
            if catalog:
                return one('SELECT webos_shifts.catalog_crew_options(%s,%s,%s)',team,base[0],token(base))
            return one('SELECT webos_shifts.crew_options(%s,%s,%s)',team,path,token(base))

        def assign(base,row,who,prior=None):
            if catalog:
                return one('SELECT webos_shifts.catalog_assign_crew(%s,%s,%s,%s,%s,%s)',team,base[0],token(base),int(row),who[0] if who else None,prior)
            return one('SELECT webos_shifts.assign_crew(%s,%s,%s,%s,%s,%s)',team,path,token(base),int(row),who[0] if who else None,prior)

        def mine():
            return [r[0] for r in sql('SELECT * FROM webos_shifts.my_crew()')]

        def submit(assignment,base,previous,request,end='11:00',start='08:00',status='present',note='Ground crew'):
            return one('SELECT webos_shifts.submit_report(%s,%s,%s,%s,%s,%s,%s,%s,%s)',
                       team,assignment,token(base),previous,request,status,start,end,note)

        def review(report,base,decision='approved',reason='Reviewed against the crew slip'):
            if catalog:
                return one('SELECT webos_shifts.catalog_review_report(%s,%s,%s,%s,%s,%s)',team,base[0],token(base),report,decision,reason)
            return one('SELECT webos_shifts.review_report(%s,%s,%s,%s,%s,%s)',team,path,token(base),report,decision,reason)

        def current():
            if catalog:
                return catalog_row(sql('SELECT * FROM webos_shifts.open_project(%s,NULL)',(base[0],)).fetchone())[:3]
            return sql('SELECT id,ordinal,digest FROM webos_files.file_info(%s)',(path,)).fetchone()

        def reopen(base):
            if catalog:
                b=sql('SELECT body FROM webos_shifts.open_project(%s,%s)',(base[0],token(base))).fetchone()[0]
                assert sha256(b).hexdigest()==base[2]
                return json.loads(b)
            return json.loads(one('SELECT webos_shifts.open_native(%s,%s,%s)',path,*base[:2]))

        def withdraw(assignment,report):
            return one('SELECT webos_shifts.withdraw_report(%s,%s,%s,%s)',team,assignment,report,'Incorrect clock')

        owner,worker,relief,outsider=[account() for _ in range(4)]
        limited=account(command_only=True) if registered else None
        team,other=uuid4(),uuid4()
        primary='shift004'
        expected=deepcopy(document)
        del expected['attendance'][primary]
        with session(owner):
            one('SELECT webos_teams.create_business(%s,%s)',team,'Branch and Bough')
            for person in (worker,relief):
                one('SELECT webos_teams.set_worker(%s,%s,true)',team,person[0])
            if registered:
                one('SELECT webos_teams.set_worker(%s,%s,true)',team,limited[0])
            base=save(expected)
            if catalog:
                check('Owner lists the canonical roster ID, revision and digest',
                    catalog_row(sql('SELECT * FROM webos_shifts.list_projects(NULL)').fetchone())[:3]==base[:3])
                check('A lost create reply returns the original project revision',save(expected,item=base[0])==base)
                deny('Wrong app is refused','22023',lambda:save(dict(expected,app='hiring'),base))
            settings=options(base)
            check('Only two eligible crew members offered',set(w['id'] for w in settings['workers'])=={worker[0],relief[0]})
            us,jp=[next(s for s in settings['shifts'] if s['site']==n) for n in ('Yard','Depot')]
            check('Local IDs collide safely across sites',us['row']!=jp['row'] and us['person']=='Pip Lane' and jp['person']=='Ren Aoki')
            if registered:
                deny('A command-only Team member without Shifts eligibility cannot receive a crew assignment',
                     '42501',lambda:assign(base,us['row'],limited))
            a=assign(base,us['row'],worker)
            check('Repeated assignment returns its original ID',assign(base,us['row'],worker)==a)
            b=assign(base,jp['row'],relief)
            deny('Stale reassignment expected identifier','WF409',lambda:assign(base,us['row'],relief))
            deny('Unrelated user unavailable for a grant','42501',lambda:assign(base,us['row'],outsider,a))
        with session(outsider):
            one('SELECT webos_teams.create_business(%s,%s)',other,'Independent yard')
            separate=save(expected)
            check('Colliding file, people and schedules remain separate',separate[0]!=base[0] and mine()==[])
            deny('Another business cannot report this attendance','42501',lambda:submit(a,base,None,uuid4()))
            if catalog:
                deny('A known roster UUID does not grant open','WF404',lambda:reopen(base))
                deny('Manager cannot bind a roster from another workspace','WF404',lambda:one(
                    'SELECT webos_shifts.catalog_crew_options(%s,%s,%s)',other,base[0],token(base)))
        with session(worker):
            [shift]=mine()
            check('Worker projection limited to assigned shift and own reports',
                  set(shift)=={'business','assignment','person','site','zone','role','day','start','end','revision','reports'}
                  and shift['person']=='Pip Lane' and shift['site']=='Yard' and shift['reports']==[])
            deny('Cannot select unrelated worker shift','42501',lambda:submit(b,base,None,uuid4()))
            deny('Read of underlying roster hours and pay denied','42501',lambda:sql('TABLE webos_shifts.employee'))
            deny('Direct query of all reports denied','42501',lambda:sql('TABLE webos_shifts.crew_report'))
            if catalog:
                deny('Assigned worker cannot open the manager roster','WF404',lambda:reopen(base))
                check('Assigned roster remains out of the worker catalog',not sql('SELECT * FROM webos_shifts.list_projects(NULL)').fetchall())
            deny('Manager approval command denied','42501',lambda:review(uuid4(),base))
            deny('Missing clock out refused','23514',lambda:submit(a,base,None,uuid4(),end=''))
            deny('Equal clock times refused','23514',lambda:submit(a,base,None,uuid4(),end='08:00'))
            deny('Clock times on absent report refused','23514',lambda:submit(a,base,None,uuid4(),status='absent'))
            deny('Mistyped clock refused','23514',lambda:submit(a,base,None,uuid4(),end='25:00'))
            first=uuid4()
            check('Worker submits first clock report',submit(a,base,None,first,end='11:30')==first)
            check('Exact worker retry yields same report',submit(a,base,None,first,end='11:30')==first)
            deny('Same request ID with changed clock is refused','WF409',lambda:submit(a,base,None,first,end='11:20'))
            deny('Second pending report refused','WF409',lambda:submit(a,base,first,uuid4()))
        with session(owner):
            check('Pending report leaves entire native roster unchanged',reopen(base)==expected and current()==base[:3])
            deny('Manager cannot withdraw as worker','42501',lambda:withdraw(a,first))
        with session(relief):
            deny('Another crew member cannot withdraw','42501',lambda:withdraw(a,first))
        with session(worker):
            withdraw(a,first);withdraw(a,first)
            second=uuid4()
            submit(a,base,first,second,end='11:15')
        with session(owner):
            deny('Cannot approve withdrawn report','WF409',lambda:review(first,base))
            review(second,base,'returned','Please check the end time')
            check('Returned report leaves roster revision unchanged',current()==base[:3])
            updated=deepcopy(expected);updated['employees'][0]['hourlyRate']=26
            fresh=save(updated,base)
            if catalog:
                deny('Stale roster open is refused','WF409',lambda:reopen(base))
                deny('Stale roster save is refused','WF409',lambda:save(expected,base))
                draft=save(expected)
                check('Save As preserves both the recovered edition and newer roster',reopen(draft)==expected and reopen(fresh)==updated)
        with session(worker):
            [shift]=mine()
            check('Worker can read return reason without personnel data',
                  shift['reports'][1]['reason']=='Please check the end time' and 'hourlyRate' not in str(shift))
            deny('Worker stale source refused','WF409',lambda:submit(a,base,second,uuid4()))
            report=uuid4()
            submit(a,fresh,second,report)
        with session(owner):
            deny('Manager stale source refused','WF409',lambda:review(report,base))
            accepted=review(report,fresh)
            final=current()
            final_doc=deepcopy(updated)
            final_doc['attendance'][primary]={'status':'present','clockIn':'08:00','clockOut':'11:00'}
            check('Approval changes exactly one attendance record',token(final)==accepted and reopen(final)==final_doc)
            check('Exact approval replay returns one accepted revision',review(report,fresh)==accepted and current()==final)
            details=options(final)
            us=next(s for s in details['shifts'] if s['site']=='Yard')
            check('Manager sees three ordered reports and decisions',
                  [r['outcome'] for r in us['reports']]==['withdrawn','returned','approved'] and us['reports'][-1]['revision']==accepted)
        with session(relief):
            night=uuid4()
            submit(b,final,None,night,start='22:00',end='05:30',note='Depot clock')
        with session(owner):
            manual=deepcopy(final_doc)
            local=manual['locations'][0]['backup']['attendance'][primary]
            local.update(clockOut='05:40',note='Manager note')
            changed=save(manual,final)
            deny('Concurrent manual attendance preserved','WF409',lambda:review(night,changed))
            review(night,changed,'returned','Review the manual correction')
        with session(relief):
            corrected=uuid4()
            submit(b,changed,night,corrected,start='22:00',end='05:45',status='late')
        with session(owner):
            review(corrected,changed)
            edition=current()
            local.update(clockIn='22:00',clockOut='05:45',status='late')
            check('Secondary site overnight approval preserves primary attendance and manager note',reopen(edition)==manual)
            one('SELECT webos_teams.set_worker(%s,%s,false)',team,worker[0])
        with session(worker):
            check('Membership withdrawal removes worker listing',not mine())
            deny('Revoked worker cannot repeat a prior successful report','42501',lambda:submit(a,fresh,second,report))
        with session(owner):
            one('SELECT webos_teams.set_worker(%s,%s,true)',team,worker[0])
            details=options(edition)
            check('Manager can still see retired worker decisions',len(details['retired'])==1 and
                details['retired'][0]['reports'][-1]['revision']==accepted)
        with session(worker):
            check('Restored membership cannot reopen old assignment',not mine())
        with session(owner):
            row=next(s['row'] for s in options(edition)['shifts'] if s['site']=='Yard')
            a2=assign(edition,row,worker)
            moved=deepcopy(manual)
            moved['shifts'][0]['start']='09:00'
            after_move=save(moved,edition)
            restored=save(manual,after_move)
        with session(worker):
            check('Changed then restored shift requires fresh assignment',not mine())
        with session(owner):
            row=next(s['row'] for s in options(restored)['shifts'] if s['site']=='Yard')
            a3=assign(restored,row,worker)
            check('Reassigned duty has a new identifier',len({a,a2,a3})==3)
        expected_authorship=sql("""SELECT d.outcome,d.actor,r.worker FROM webos_shifts.crew_decision d
            JOIN webos_shifts.crew_report p ON p.id=d.report JOIN webos_shifts.crew_assignment r ON r.id=p.assignment
            WHERE r.business=%s ORDER BY d.decided_at""",(team,)).fetchall()
        check('Original authors and manager approvals retained after withdrawal',len(expected_authorship)==5 and
              all(actor==(person if result=='withdrawn' else owner[0]) for result,actor,person in expected_authorship))
        if generated:
            revision=sql("""SELECT r.codec,r.opaque_digest,r.digest=encode(sha256(c.bytes),'hex'),
                     NOT EXISTS(SELECT FROM webos_files.content b WHERE b.digest=r.digest),convert_from(c.bytes,'UTF8')
                FROM webos_files.revision r CROSS JOIN LATERAL (
                    SELECT webos_files.revision_bytes(r.subject,r.id,r.ordinal) AS bytes) c
                WHERE (r.subject,r.id,r.ordinal)=(%s,%s,%s)""",(owner[0],*final[:2])).fetchone()
            check('Manager approval generates the exact roster with one changed clock and no serialized copy',
                  revision[:4]==('shifts/1-json-1',None,True,True) and json.loads(revision[4])==final_doc)
            if catalog:
                check('App catalog has no Files location',not one('SELECT EXISTS(SELECT FROM webos_files.location WHERE (subject,id)=(%s,%s))',owner[0],base[0]))
        if retirement:
            def purge():
                with db.transaction():
                    sql('SET LOCAL ROLE webos_live_renewal')
                    assert sql('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user').fetchone()==(False,False)
                    stats=one('SELECT webos_credit.purge_retired_files(%s)',owner[0])
                    sql('RESET ROLE')
                    return stats

            def revisions(row):
                return [r[0] for r in sql('SELECT ordinal FROM webos_files.revision '
                    'WHERE (subject,id)=(%s,%s) ORDER BY ordinal',(owner[0],row[0]))]

            with session(relief):
                pending=uuid4()
                assert submit(b,restored,corrected,pending, start='22:05',end='05:45',status='late')==pending
                [active]=mine()
            normal_path=path
            with session(owner):
                draft_only=deepcopy(manual)
                draft_only['employees'][0]['hourlyRate']=961
                late=save(draft_only,restored)
                assert late[1]==restored[1]+1
                deny('Files cannot invoke the private roster deleter','42501',lambda:one(
                    'SELECT webos_shifts.purge_private_project(%s,%s)',owner[0],base[0]))
                path=['Unreported duty.shifts']
                unreported=save(expected)
                unsigned=assign(unreported,next(s['row'] for s in options(unreported)['shifts'] if s['site']=='Yard'),worker)
                path=['Private proposed roster.shifts']
                personal=save(draft_only)
            path=normal_path
            deny('Renewal cannot purge an active roster owner','42501',purge)
            one('SELECT webos_credit.finish_signup(%s)',owner[0])
            charge=str(uuid4())
            one("SELECT webos_ledger.reserve_charge(%s,%s,9801,'Synthetic prior charge')",charge,owner[0])
            one("SELECT webos_ledger.finish_charge(%s,%s,'posted')",charge,owner[0])
            due=one('UPDATE webos_credit.account_lifetime SET paid_through='
                    'floor(extract(epoch FROM clock_timestamp()))-60 WHERE subject=%s RETURNING paid_through',owner[0])
            with db.transaction():
                sql('SET LOCAL ROLE webos_live_renewal')
                assert one('SELECT webos_credit.process_due(%s,%s)',owner[0],due)=='retiring'
                assert one('SELECT webos_credit.process_due(%s,%s)',owner[0],due)=='skipped'
                sql('RESET ROLE')
            check('Attendance grants never capture the latest roster and pay rates',not one(
                'SELECT EXISTS(SELECT FROM webos_teams.retired_project_entry WHERE subject=%s)',owner[0]))
            result=purge()
            assert (result['removed'],result['preserved'],result['deferred'])==(3 if catalog else 2,1,0),result
            sql('SET CONSTRAINTS ALL IMMEDIATE')
            history=(base,fresh,final,changed,edition,restored)
            check('All and only issued, observed and accepted report editions survive',
                  revisions(base)==[row[1] for row in history])
            for row in history:
                binary=one('SELECT webos_files.revision_bytes(%s,%s,%s)',owner[0],*row[:2])
                assert sha256(binary).hexdigest()==row[2],row
            checks.append('Every protected roster edition reconstructs its exact accepted digest')
            check('Private rosters and unreported assignments are removed, including an assignment on a retained edition',
                  not revisions(personal) and not revisions(unreported) and not one(
                    'SELECT EXISTS(SELECT FROM webos_shifts.crew_assignment WHERE id=ANY(%s))',[unsigned,a2,a3]))
            check('Cleanup retries preserve the same receipts and report zero further deletions',purge()==dict(
                removed=0,content=0,directories=0,preserved=result['preserved'],deferred=0))
            with session(relief):
                [archived]=mine()
                check('Granted worker sees their own submitted and accepted history with the original overnight plan',
                      archived==dict(active,readOnly=True) and archived['start']=='22:00' and archived['end']=='06:00'
                      and [r['id'] for r in archived['reports']]==list(map(str,(night,corrected,pending)))
                      and [r['outcome'] for r in archived['reports']]==['returned','approved','pending']
                      and archived['reports'][1]['revision']==token(edition) and archived['reports'][1]['clockOut']=='05:45')
                deny('The attendance grant still cannot open the roster','WF404',lambda:reopen(edition))
                deny('New submissions are forbidden after the owner retires','42501',lambda:submit(b,restored,pending,uuid4()))
                deny('Archived pending reports cannot be edited or withdrawn','42501',lambda:withdraw(b,pending))
                deny('The raw retirement projection remains private','42501',lambda:sql('TABLE webos_shifts.receipt_editions'))
            with session(worker):
                check('Rejoined membership cannot reveal an earlier withdrawn assignment',mine()==[])
            with session(outsider):
                check('The unrelated business still has no crew reports from this roster',mine()==[] and reopen(separate)==expected)
            with session(owner,ready=False):
                deny('Retired owner’s prior signed session cannot reopen Files','42501',lambda:one('SELECT webos_files.open_home()'))
            sql('DELETE FROM webos_teams.member WHERE (business,subject)=(%s,%s)',(team,relief[0]))
            with session(relief):
                check('Revoking membership immediately removes the archived view',mine()==[])
            check('Both approvals and all six independently submitted reports retain their original actors',
                  expected_authorship==sql("""SELECT d.outcome,d.actor,a.worker FROM webos_shifts.crew_decision d
                    JOIN webos_shifts.crew_report r ON r.id=d.report JOIN webos_shifts.crew_assignment a ON a.id=r.assignment
                    WHERE a.business=%s ORDER BY d.decided_at""",(team,)).fetchall()
                  and one('SELECT count(*) FROM webos_shifts.crew_report WHERE assignment IN (%s,%s)',a,b)==6)
        db.rollback()
    return dict(checks=checks, uiFixture=dict(active=active,archived=archived)) if retirement else dict(checks=checks)
