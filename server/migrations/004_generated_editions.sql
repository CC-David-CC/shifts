BEGIN;

-- Files accepts the generated edition after its normalized roster is written.
ALTER TABLE webos_shifts.snapshot ALTER CONSTRAINT snapshot_subject_item_ordinal_fkey
    DEFERRABLE INITIALLY DEFERRED;

CREATE FUNCTION webos_shifts.load_native(who text,file_id uuid,edition bigint,document jsonb) RETURNS bigint
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE snap bigint; entry jsonb; n integer;
BEGIN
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
    RETURN snap;
END;
$$;

CREATE OR REPLACE FUNCTION webos_shifts.import_native(who text,file_id uuid,edition bigint) RETURNS bigint
LANGUAGE plpgsql SET search_path=pg_catalog SET jit=off AS $$
DECLARE snap bigint; document jsonb;
BEGIN
    SELECT row_id INTO snap FROM webos_shifts.snapshot WHERE (subject,item,ordinal)=(who,file_id,edition);
    IF FOUND THEN RETURN snap; END IF;
    document:=convert_from(webos_files.revision_bytes(who,file_id,edition),'UTF8')::jsonb;
    snap:=webos_shifts.load_native(who,file_id,edition,document);
    IF webos_shifts.export_native(snap) IS DISTINCT FROM document THEN
        RAISE EXCEPTION 'Incomplete roster capture' USING ERRCODE='22023';
    END IF;
    RETURN snap;
END;
$$;

-- Shifts manager edits and crew approvals both use Files accept_file.
-- Storage checks the exact reconstructed roster before accepting either.
CREATE FUNCTION webos_shifts.write_edition(who text,file_id uuid,edition bigint,document jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog SET jit=off AS $$
BEGIN
    PERFORM webos_shifts.load_native(who,file_id,edition,document);
EXCEPTION WHEN data_exception OR integrity_constraint_violation OR no_data_found OR too_many_rows THEN
    RAISE EXCEPTION 'Invalid Shifts project' USING ERRCODE='22023';
END;
$$;

CREATE FUNCTION webos_shifts.read_edition(who text,file_id uuid,edition bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog SET jit=off AS $$
    SELECT webos_shifts.export_native(s.row_id) FROM webos_shifts.snapshot s
    WHERE (s.subject,s.item,s.ordinal)=(who,file_id,edition)
$$;

CREATE OR REPLACE FUNCTION webos_shifts.accept_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE edition bigint;
BEGIN
    IF TG_TABLE_NAME='revision' THEN
        IF NEW.codec IS DISTINCT FROM 'shifts/1-json-1'
           AND NOT EXISTS(SELECT FROM webos_files.location WHERE (subject,id)=(NEW.subject,NEW.id) AND lower(name) LIKE '%.shifts')
           AND NOT EXISTS(SELECT FROM webos_files.preview_item WHERE (subject,id,app)=(NEW.subject,NEW.id,'shifts'))
           THEN RETURN NEW; END IF;
        edition:=NEW.ordinal;
    ELSE
        IF (lower(NEW.name) NOT LIKE '%.shifts' AND NOT EXISTS(SELECT FROM webos_files.preview_item
               WHERE (subject,id,app)=(NEW.subject,NEW.id,'shifts')))
           OR EXISTS(SELECT FROM webos_files.item WHERE (subject,id)=(NEW.subject,NEW.id) AND directory) THEN RETURN NEW; END IF;
        SELECT max(ordinal) INTO edition FROM webos_files.revision WHERE (subject,id)=(NEW.subject,NEW.id);
    END IF;
    PERFORM webos_shifts.admit(NEW.subject);
    IF edition IS NULL THEN RETURN NEW; END IF;
    IF EXISTS(SELECT FROM webos_files.revision r WHERE (r.subject,r.id,r.ordinal)=(NEW.subject,NEW.id,edition)
               AND r.codec IS NOT NULL AND r.codec<>'shifts/1-json-1') THEN
        RAISE EXCEPTION 'File belongs to another application' USING ERRCODE='22023';
    END IF;
    PERFORM webos_shifts.import_native(NEW.subject,NEW.id,edition);
    INSERT INTO webos_files.versioned_item VALUES(NEW.subject,NEW.id) ON CONFLICT DO NOTHING;
    INSERT INTO webos_files.preview_item VALUES(NEW.subject,NEW.id,'shifts') ON CONFLICT DO NOTHING;
    IF NOT EXISTS(SELECT FROM webos_files.preview_item WHERE (subject,id,app)=(NEW.subject,NEW.id,'shifts')) THEN
        RAISE EXCEPTION 'File belongs to another application' USING ERRCODE='22023';
    END IF;
    RETURN NEW;
EXCEPTION WHEN data_exception OR integrity_constraint_violation OR no_data_found OR too_many_rows THEN
    RAISE EXCEPTION 'Invalid Shifts project' USING ERRCODE='22023';
END;
$$;

INSERT INTO webos_files.project_codec(codec,app,function_schema,writer,reader)
    VALUES('shifts/1-json-1','shifts','webos_shifts','write_edition','read_edition');
INSERT INTO webos_files.project_extension VALUES('.shifts','shifts/1-json-1');
REVOKE ALL ON FUNCTION webos_shifts.load_native(text,uuid,bigint,jsonb),
    webos_shifts.write_edition(text,uuid,bigint,jsonb),webos_shifts.read_edition(text,uuid,bigint) FROM PUBLIC;
COMMIT;
