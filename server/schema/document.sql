CREATE FUNCTION webos_shifts.export_site(wanted_site bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT /* PROJECT SITE */ FROM webos_shifts.site s WHERE s.row_id=wanted_site
$$;
CREATE FUNCTION webos_shifts.export_native(wanted bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT webos_shifts.export_site(first.row_id)
        || CASE WHEN first.profile IS NULL THEN '{}' ELSE jsonb_build_object('location',first.profile) END
        || CASE WHEN snap.included_locations THEN jsonb_build_object('locations',coalesce((
            SELECT jsonb_agg(jsonb_build_object('location',s.profile,'backup',webos_shifts.export_site(s.row_id)) ORDER BY s.pos)
            FROM webos_shifts.site s WHERE s.parent=wanted AND s.pos>0),'[]')) ELSE '{}' END
    FROM webos_shifts.snapshot snap JOIN webos_shifts.site first ON (first.parent,first.pos)=(snap.row_id,0) WHERE snap.row_id=wanted
$$;
CREATE FUNCTION webos_shifts.import_site(snap bigint,site_pos integer,location_info jsonb,payload jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE site_id bigint;
BEGIN
    IF jsonb_typeof(payload) IS DISTINCT FROM 'object' OR (payload->'app',payload->'schemaVersion') IS DISTINCT FROM ('"shifts"'::jsonb,'1'::jsonb)
       OR payload-ARRAY['app','schemaVersion','version','projectId','exportedAt','employees','shifts','swaps','attendance','availability','settings']<>'{}'
       OR EXISTS(SELECT FROM unnest(ARRAY['employees','shifts','swaps']) k WHERE jsonb_typeof(payload->k) IS DISTINCT FROM 'array')
       OR EXISTS(SELECT FROM unnest(ARRAY['availability','attendance']) k WHERE jsonb_typeof(payload->k) IS DISTINCT FROM 'object')
       OR (payload?'version' AND payload->'version'<>'1'::jsonb)
       OR (payload?'projectId' AND (jsonb_typeof(payload->'projectId')<>'string' OR btrim(payload->>'projectId')=''))
       OR (payload?'exportedAt' AND (jsonb_typeof(payload->'exportedAt')<>'string' OR NOT pg_input_is_valid(payload->>'exportedAt','timestamptz')))
       OR (location_info IS NOT NULL AND NOT EXISTS(SELECT FROM pg_timezone_names WHERE lower(name)=lower(location_info->>'zone')
               AND (name='UTC' OR name LIKE '%/%'))) THEN
        RAISE EXCEPTION 'Invalid schedule or location' USING ERRCODE='22023';
    END IF;
    INSERT INTO webos_shifts.site(parent,pos,profile,header) VALUES(snap,site_pos,location_info,/* FIELDS */) RETURNING row_id INTO site_id;
/* IMPORT COLLECTIONS */
    IF EXISTS(SELECT FROM webos_shifts.availability a WHERE a.parent=site_id AND
        a.body?'days' AND (SELECT count(*) FROM webos_shifts.weekday d WHERE d.parent=a.row_id)<>7)
      OR EXISTS(SELECT FROM webos_shifts.coverage c JOIN webos_shifts.settings st ON st.row_id=c.parent
          WHERE st.parent=site_id AND NOT EXISTS(SELECT FROM webos_shifts.coverage_day d WHERE d.parent=c.row_id))
      OR EXISTS(SELECT FROM (SELECT p.revision,row_number() OVER(PARTITION BY p.week ORDER BY p.ordinal) expected
          FROM webos_shifts.publication p JOIN webos_shifts.settings st ON st.row_id=p.parent WHERE st.parent=site_id) v WHERE revision<>expected)
      OR EXISTS(SELECT FROM webos_shifts.published_shift r JOIN webos_shifts.publication p ON p.row_id=r.parent
          JOIN webos_shifts.settings st ON st.row_id=p.parent WHERE st.parent=site_id AND
             (r.body->>'date')::date NOT BETWEEN p.week::date AND p.week::date+6)
      OR EXISTS(SELECT FROM webos_shifts.swap_request w WHERE w.parent=site_id AND w.body->>'status'='pending' AND
         (NOT EXISTS(SELECT FROM webos_shifts.planned_shift ps WHERE (ps.parent,ps.native_id)=(w.parent,w.body->>'shiftId')) OR
          EXISTS(SELECT FROM unnest(ARRAY[w.body->>'fromEmployeeId',w.body->>'toEmployeeId']) id
              WHERE NOT EXISTS(SELECT FROM webos_shifts.employee e WHERE (e.parent,e.native_id)=(w.parent,id)))))
      THEN RAISE EXCEPTION 'Inconsistent schedule associations' USING ERRCODE='22023';
    END IF;
END;
$$;
CREATE FUNCTION webos_shifts.import_native(who text,file_id uuid,edition bigint) RETURNS bigint
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE snap bigint; document jsonb; entry jsonb; n integer;
BEGIN
    SELECT row_id INTO snap FROM webos_shifts.snapshot WHERE (subject,item,ordinal)=(who,file_id,edition);
    IF FOUND THEN RETURN snap; END IF;
    SELECT convert_from(b.bytes,'UTF8')::jsonb INTO STRICT document FROM webos_files.revision r JOIN webos_files.content b USING(digest)
      WHERE (r.subject,r.id,r.ordinal)=(who,file_id,edition);
    IF document->'version' IS DISTINCT FROM '1'::jsonb OR (document?'locations' AND jsonb_typeof(document->'locations')<>'array')
       THEN RAISE EXCEPTION 'Invalid WebOS Shifts version or locations' USING ERRCODE='22023'; END IF;
    INSERT INTO webos_shifts.snapshot(subject,item,ordinal,included_locations) VALUES(who,file_id,edition,document?'locations')
      RETURNING row_id INTO snap;
    PERFORM webos_shifts.import_site(snap,0,document->'location',document-ARRAY['location','locations']);
    FOR entry,n IN SELECT value,ordinality FROM jsonb_array_elements(document->'locations') WITH ORDINALITY LOOP
        IF NOT document?'location' OR entry-ARRAY['location','backup']<>'{}' OR NOT entry?'location' THEN
            RAISE EXCEPTION 'Invalid secondary location' USING ERRCODE='22023';
        END IF;
        PERFORM webos_shifts.import_site(snap,n,entry->'location',entry->'backup');
    END LOOP;
    IF webos_shifts.export_native(snap) IS DISTINCT FROM document THEN RAISE EXCEPTION 'Incomplete roster capture' USING ERRCODE='22023'; END IF;
    RETURN snap;
END;
$$;
DO $$
DECLARE rel regclass;
BEGIN
  FOR rel IN SELECT oid::regclass FROM pg_class WHERE relnamespace='webos_shifts'::regnamespace AND relkind='r' LOOP
      EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',rel);
  END LOOP;
END;
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA webos_shifts FROM PUBLIC;
COMMIT;
