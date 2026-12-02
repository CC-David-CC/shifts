BEGIN;

-- A crew report pins the issued plan and the shift observed when it was
-- submitted. Approval separately pins its accepted roster via Exchange.
CREATE VIEW webos_shifts.receipt_editions AS
SELECT DISTINCT s.subject,s.item,s.ordinal
FROM webos_shifts.crew_report r
JOIN webos_shifts.crew_assignment a ON a.id=r.assignment
JOIN webos_shifts.planned_shift p ON p.row_id IN (a.issued_shift,r.observed_shift)
JOIN webos_shifts.site t ON t.row_id=p.parent
JOIN webos_shifts.snapshot s ON s.row_id=t.parent;
REVOKE ALL ON webos_shifts.receipt_editions FROM PUBLIC;

CREATE FUNCTION webos_shifts.purge_editions(editions bigint[]) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE sites bigint[]; availability_rows bigint[]; swaps bigint[];
    settings_rows bigint[]; coverage_rows bigint[]; publications bigint[];
BEGIN
    SELECT array_agg(row_id) INTO sites FROM webos_shifts.site WHERE parent=ANY(editions);
    SELECT array_agg(row_id) INTO availability_rows FROM webos_shifts.availability WHERE parent=ANY(sites);
    SELECT array_agg(row_id) INTO swaps FROM webos_shifts.swap_request WHERE parent=ANY(sites);
    SELECT array_agg(row_id) INTO settings_rows FROM webos_shifts.settings WHERE parent=ANY(sites);
    SELECT array_agg(row_id) INTO coverage_rows FROM webos_shifts.coverage WHERE parent=ANY(settings_rows);
    SELECT array_agg(row_id) INTO publications FROM webos_shifts.publication WHERE parent=ANY(settings_rows);

    DELETE FROM webos_shifts.crew_assignment a USING webos_shifts.planned_shift s
    WHERE a.issued_shift=s.row_id AND s.parent=ANY(sites)
      AND NOT EXISTS(SELECT FROM webos_shifts.crew_report r WHERE r.assignment=a.id);
    DELETE FROM webos_shifts.attendance WHERE parent=ANY(sites);
    DELETE FROM webos_shifts.planned_shift WHERE parent=ANY(sites);
    DELETE FROM webos_shifts.weekday WHERE parent=ANY(availability_rows);
    DELETE FROM webos_shifts.time_off WHERE parent=ANY(availability_rows);
    DELETE FROM webos_shifts.availability WHERE parent=ANY(sites);
    DELETE FROM webos_shifts.employee WHERE parent=ANY(sites);
    DELETE FROM webos_shifts.swap_shift WHERE parent=ANY(swaps);
    DELETE FROM webos_shifts.swap_request WHERE parent=ANY(sites);
    DELETE FROM webos_shifts.managed_role WHERE parent=ANY(settings_rows);
    DELETE FROM webos_shifts.coverage_day WHERE parent=ANY(coverage_rows);
    DELETE FROM webos_shifts.coverage WHERE parent=ANY(settings_rows);
    DELETE FROM webos_shifts.working_rules WHERE parent=ANY(settings_rows);
    DELETE FROM webos_shifts.published_shift WHERE parent=ANY(publications);
    DELETE FROM webos_shifts.publication WHERE parent=ANY(settings_rows);
    DELETE FROM webos_shifts.settings WHERE parent=ANY(sites);
    DELETE FROM webos_shifts.site WHERE parent=ANY(editions);
    DELETE FROM webos_shifts.snapshot WHERE row_id=ANY(editions);
END;
$$;

CREATE FUNCTION webos_shifts.purge_private_project(who text,file_id uuid) RETURNS text[]
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    PERFORM webos_shifts.purge_editions(ARRAY(SELECT row_id FROM webos_shifts.snapshot WHERE (subject,item)=(who,file_id)));
    RETURN NULL;
END;
$$;

CREATE FUNCTION webos_shifts.purge_unreferenced_editions(who text,file_id uuid,protected bigint[])
RETURNS TABLE(ordinals bigint[],attachments text[],pending boolean)
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE editions bigint[];
BEGIN
    -- Delete unsigned assignments even if another report keeps their roster.
    DELETE FROM webos_shifts.crew_assignment a
    USING webos_shifts.planned_shift p,webos_shifts.site t,webos_shifts.snapshot s
    WHERE (a.issued_shift,p.parent,t.parent)=(p.row_id,t.row_id,s.row_id)
      AND (s.subject,s.item)=(who,file_id)
      AND NOT EXISTS(SELECT FROM webos_shifts.crew_report r WHERE r.assignment=a.id);
    SELECT array_agg(r.ordinal),array_agg(s.row_id) FILTER (WHERE s.row_id IS NOT NULL)
    INTO ordinals,editions FROM webos_files.revision r LEFT JOIN webos_shifts.snapshot s
        ON (s.subject,s.item,s.ordinal)=(r.subject,r.id,r.ordinal)
    WHERE (r.subject,r.id)=(who,file_id) AND NOT r.ordinal=ANY(protected);
    PERFORM webos_shifts.purge_editions(editions);
    pending:=false;
    RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION webos_shifts.purge_editions(bigint[]),webos_shifts.purge_private_project(text,uuid),
    webos_shifts.purge_unreferenced_editions(text,uuid,bigint[]) FROM PUBLIC;
INSERT INTO webos_files.private_project_cleanup(app,function_schema,function_name,edition_function,receipt_editions,capture_full_project)
VALUES('shifts','webos_shifts','purge_private_project','purge_unreferenced_editions','webos_shifts.receipt_editions',false);

CREATE OR REPLACE FUNCTION webos_shifts.my_crew() RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE who text:=webos_teams.actor('read'); candidate record; selected webos_shifts.current_crew;
BEGIN
    PERFORM webos_shifts.admit(who);
    FOR candidate IN SELECT business,id FROM webos_shifts.crew_assignment WHERE worker=who AND retired_at IS NULL LOOP
        BEGIN
            selected:=webos_shifts.worker_shift(candidate.business,candidate.id,'read');
        EXCEPTION WHEN insufficient_privilege THEN CONTINUE; END;
        RETURN NEXT jsonb_build_object('business',selected.business,'assignment',selected.id,'person',selected.person,
            'site',selected.site_name,'zone',selected.zone,'role',selected.role,'day',selected.day,
            'start',selected.start_time,'end',selected.end_time,'revision',selected.item::text||'.'||selected.ordinal::text,
            'reports',webos_shifts.report_history(selected.id));
    END LOOP;

    -- The worker's submitted history follows the existing attendance grant.
    -- Once the roster owner expires no new report or decision can be made.
    RETURN QUERY
    WITH allowed AS MATERIALIZED (
        SELECT a.id,a.business,issued.subject,issued.item
        FROM webos_shifts.crew_assignment a
        JOIN webos_shifts.crew_shift issued ON issued.row_id=a.issued_shift
        JOIN webos_teams.project p ON (p.business,p.owner_subject,p.item,p.kind)=(a.business,issued.subject,issued.item,'shifts')
        JOIN webos_teams.project_grant g ON (g.business,g.project,g.subject,g.command)=(p.business,p.project,a.worker,'shifts.report-attendance')
        JOIN webos_teams.member m ON (m.business,m.subject)=(g.business,g.subject)
        JOIN webos_ledger.retired retired ON retired.subject=issued.subject
        WHERE a.worker=who AND a.retired_at IS NULL
        FOR SHARE OF a,p,g,m
    )
    SELECT jsonb_build_object('business',a.business,'assignment',a.id,'person',seen.person,
        'site',seen.site_name,'zone',seen.zone,'role',seen.role,'day',seen.day,'start',seen.start_time,'end',seen.end_time,
        'revision',seen.item::text||'.'||seen.ordinal::text,'reports',webos_shifts.report_history(a.id),'readOnly',true)
    FROM allowed a
    CROSS JOIN LATERAL (
        SELECT r.observed_shift FROM webos_shifts.crew_report r WHERE r.assignment=a.id ORDER BY r.sequence DESC LIMIT 1
    ) last_report
    JOIN webos_shifts.crew_shift seen ON (seen.row_id,seen.subject,seen.item)=(last_report.observed_shift,a.subject,a.item)
    ORDER BY seen.day,seen.start_time,a.id;
END; $$;

COMMIT;
