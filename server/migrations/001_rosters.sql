BEGIN;
CREATE SCHEMA webos_shifts;
CREATE FUNCTION webos_shifts.shell(v jsonb,arrays text[],objects text[]) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
DECLARE result jsonb:=v; k text; field jsonb;
BEGIN
    IF jsonb_typeof(v)<>'object' THEN RAISE EXCEPTION 'Expected a roster record' USING ERRCODE='22023'; END IF;
    FOR k,field IN SELECT * FROM jsonb_each(v) LOOP
        IF k=ANY(arrays) AND jsonb_typeof(field)='array' THEN result:=jsonb_set(result,ARRAY[k],'[]');
        ELSIF k=ANY(objects) AND jsonb_typeof(field)='object' THEN result:=jsonb_set(result,ARRAY[k],'{}');
        ELSIF k=ANY(arrays) OR k=ANY(objects) OR jsonb_typeof(field) IN ('object','array') THEN
            RAISE EXCEPTION 'Invalid roster field %',k USING ERRCODE='22023';
        END IF;
    END LOOP;
    RETURN result;
END;
$$;
CREATE FUNCTION webos_shifts.valid_day(v text) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
    SELECT v ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND pg_input_is_valid(v,'date')
$$;
CREATE FUNCTION webos_shifts.valid_time(v text) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
    SELECT v ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
$$;
CREATE FUNCTION webos_shifts.valid_shift(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
    SELECT CASE WHEN webos_shifts.valid_day(v->>'date') AND webos_shifts.valid_time(v->>'start')
        AND webos_shifts.valid_time(v->>'end') AND v->>'start'<>v->>'end' THEN
        coalesce(nullif(v->>'breakMinutes',''),'0')::numeric>=0 AND
        coalesce(nullif(v->>'breakMinutes',''),'0')::numeric < mod(1440+(extract(epoch FROM ((v->>'end')::time-(v->>'start')::time))/60)::integer,1440)
        ELSE false END
$$;
CREATE TABLE webos_shifts.snapshot (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, subject text NOT NULL, item uuid NOT NULL, ordinal bigint NOT NULL,
    included_locations boolean NOT NULL, UNIQUE(subject,item,ordinal), FOREIGN KEY(subject,item,ordinal) REFERENCES webos_files.revision
);
CREATE TABLE webos_shifts.site (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, parent bigint NOT NULL REFERENCES webos_shifts.snapshot,
    pos integer NOT NULL CHECK(pos>=0), header jsonb NOT NULL, profile jsonb,
    site_id text GENERATED ALWAYS AS (profile->>'id') STORED,
    UNIQUE(parent,pos),UNIQUE(parent,site_id),CHECK(pos=0 OR profile IS NOT NULL),
    CHECK(profile IS NULL OR (jsonb_typeof(profile)='object' AND profile-ARRAY['id','name','zone']='{}' AND
        jsonb_typeof(profile->'id')='string' AND btrim(site_id)<>'' AND jsonb_typeof(profile->'name')='string'
        AND length(btrim(profile->>'name')) BETWEEN 1 AND 80 AND jsonb_typeof(profile->'zone')='string') IS TRUE)
);
CREATE UNIQUE INDEX shifts_location_names ON webos_shifts.site(parent,lower(btrim(profile->>'name')));


CREATE TABLE webos_shifts.employee (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent bigint NOT NULL REFERENCES webos_shifts.site(row_id),
    ordinal integer NOT NULL CHECK(ordinal>0),
    UNIQUE(parent,ordinal),
    body jsonb NOT NULL CHECK(body=webos_shifts.shell(body,ARRAY[]::text[],ARRAY[]::text[])),
    native_id text GENERATED ALWAYS AS (body->>'id') STORED NOT NULL,
    CHECK(jsonb_typeof(body->'id')='string' AND btrim(native_id)<>''),
    UNIQUE(parent,native_id),
    CHECK((jsonb_typeof(body->'name')='string' AND btrim(body->>'name')<>'') IS TRUE),
    CHECK((body->>'hourlyRate' IS NULL OR jsonb_typeof(body->'hourlyRate')='number' AND (body->>'hourlyRate')::numeric>=0) IS TRUE)
);

CREATE FUNCTION webos_shifts.read_employee(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT jsonb_agg(r.body ORDER BY r.ordinal) FROM webos_shifts.employee r WHERE r.parent=owner
$$;

CREATE FUNCTION webos_shifts.take_employee(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF source IS NULL THEN RETURN; END IF;
    INSERT INTO webos_shifts.employee(parent,body,ordinal) SELECT owner,webos_shifts.shell(v.value,ARRAY[]::text[],ARRAY[]::text[]),v.pos FROM (SELECT value,ordinality AS pos FROM jsonb_array_elements(source) WITH ORDINALITY) v;
END;
$$;

CREATE TABLE webos_shifts.planned_shift (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent bigint NOT NULL REFERENCES webos_shifts.site(row_id),
    ordinal integer NOT NULL CHECK(ordinal>0),
    UNIQUE(parent,ordinal),
    body jsonb NOT NULL CHECK(body=webos_shifts.shell(body,ARRAY[]::text[],ARRAY[]::text[])),
    native_id text GENERATED ALWAYS AS (body->>'id') STORED NOT NULL,
    CHECK(jsonb_typeof(body->'id')='string' AND btrim(native_id)<>''),
    UNIQUE(parent,native_id),
    assignee text GENERATED ALWAYS AS (nullif(body->>'assigneeId','')) STORED,
    CHECK(body->>'assigneeId' IS NULL OR jsonb_typeof(body->'assigneeId')='string'),
    CHECK((webos_shifts.valid_shift(body)) IS TRUE)
);

CREATE FUNCTION webos_shifts.read_planned_shift(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT jsonb_agg(r.body ORDER BY r.ordinal) FROM webos_shifts.planned_shift r WHERE r.parent=owner
$$;

CREATE FUNCTION webos_shifts.take_planned_shift(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF source IS NULL THEN RETURN; END IF;
    INSERT INTO webos_shifts.planned_shift(parent,body,ordinal) SELECT owner,webos_shifts.shell(v.value,ARRAY[]::text[],ARRAY[]::text[]),v.pos FROM (SELECT value,ordinality AS pos FROM jsonb_array_elements(source) WITH ORDINALITY) v;
END;
$$;

CREATE TABLE webos_shifts.attendance (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent bigint NOT NULL REFERENCES webos_shifts.site(row_id),
    member text NOT NULL CHECK(member<>''),
    UNIQUE(parent,member),
    body jsonb NOT NULL CHECK(body=webos_shifts.shell(body,ARRAY[]::text[],ARRAY[]::text[])),
    FOREIGN KEY(parent,member) REFERENCES webos_shifts.planned_shift(parent,native_id),
    CHECK((body->>'status' IN ('present','absent','late')) IS TRUE),
    CHECK((coalesce(body->>'clockIn','')='' OR webos_shifts.valid_time(body->>'clockIn')) IS TRUE),
    CHECK((coalesce(body->>'clockOut','')='' OR webos_shifts.valid_time(body->>'clockOut')) IS TRUE)
);

CREATE FUNCTION webos_shifts.read_attendance(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT jsonb_object_agg(r.member,r.body) FROM webos_shifts.attendance r WHERE r.parent=owner
$$;

CREATE FUNCTION webos_shifts.take_attendance(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF source IS NULL THEN RETURN; END IF;
    INSERT INTO webos_shifts.attendance(parent,body,member) SELECT owner,webos_shifts.shell(v.value,ARRAY[]::text[],ARRAY[]::text[]),v.pos FROM (SELECT value,key AS pos FROM jsonb_each(source)) v;
END;
$$;

CREATE TABLE webos_shifts.availability (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent bigint NOT NULL REFERENCES webos_shifts.site(row_id),
    member text NOT NULL CHECK(member<>''),
    UNIQUE(parent,member),
    body jsonb NOT NULL CHECK(body=webos_shifts.shell(body,ARRAY['days','exceptions']::text[],ARRAY[]::text[])),
    FOREIGN KEY(parent,member) REFERENCES webos_shifts.employee(parent,native_id)
);

CREATE TABLE webos_shifts.weekday (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent bigint NOT NULL REFERENCES webos_shifts.availability(row_id),
    ordinal integer NOT NULL CHECK(ordinal>0),
    UNIQUE(parent,ordinal),
    body jsonb NOT NULL CHECK(body=webos_shifts.shell(body,ARRAY[]::text[],ARRAY[]::text[])),
    CHECK((ordinal<=7 AND jsonb_typeof(body->'off')='boolean') IS TRUE)
);

CREATE FUNCTION webos_shifts.read_weekday(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT jsonb_agg(r.body ORDER BY r.ordinal) FROM webos_shifts.weekday r WHERE r.parent=owner
$$;

CREATE FUNCTION webos_shifts.take_weekday(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF source IS NULL THEN RETURN; END IF;
    INSERT INTO webos_shifts.weekday(parent,body,ordinal) SELECT owner,webos_shifts.shell(v.value,ARRAY[]::text[],ARRAY[]::text[]),v.pos FROM (SELECT value,ordinality AS pos FROM jsonb_array_elements(source) WITH ORDINALITY) v;
END;
$$;

CREATE TABLE webos_shifts.time_off (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent bigint NOT NULL REFERENCES webos_shifts.availability(row_id),
    ordinal integer NOT NULL CHECK(ordinal>0),
    UNIQUE(parent,ordinal),
    body jsonb NOT NULL CHECK(body=webos_shifts.shell(body,ARRAY[]::text[],ARRAY[]::text[])),
    native_id text GENERATED ALWAYS AS (body->>'id') STORED NOT NULL,
    CHECK(jsonb_typeof(body->'id')='string' AND btrim(native_id)<>''),
    UNIQUE(parent,native_id),
    CHECK((webos_shifts.valid_day(body->>'from') AND webos_shifts.valid_day(body->>'to') AND body->>'from'<=body->>'to') IS TRUE)
);

CREATE FUNCTION webos_shifts.read_time_off(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT jsonb_agg(r.body ORDER BY r.ordinal) FROM webos_shifts.time_off r WHERE r.parent=owner
$$;

CREATE FUNCTION webos_shifts.take_time_off(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF source IS NULL THEN RETURN; END IF;
    INSERT INTO webos_shifts.time_off(parent,body,ordinal) SELECT owner,webos_shifts.shell(v.value,ARRAY[]::text[],ARRAY[]::text[]),v.pos FROM (SELECT value,ordinality AS pos FROM jsonb_array_elements(source) WITH ORDINALITY) v;
END;
$$;

CREATE FUNCTION webos_shifts.read_availability(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT jsonb_object_agg(r.member,r.body
        || CASE WHEN r.body?'days' THEN jsonb_build_object('days',coalesce(webos_shifts.read_weekday(r.row_id),r.body->'days')) ELSE '{}' END
        || CASE WHEN r.body?'exceptions' THEN jsonb_build_object('exceptions',coalesce(webos_shifts.read_time_off(r.row_id),r.body->'exceptions')) ELSE '{}' END) FROM webos_shifts.availability r WHERE r.parent=owner
$$;

CREATE FUNCTION webos_shifts.take_availability(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE v record; stored bigint;
BEGIN
    IF source IS NULL THEN RETURN; END IF;
    FOR v IN SELECT value,key AS pos FROM jsonb_each(source) LOOP
        INSERT INTO webos_shifts.availability(parent,body,member) VALUES(owner,webos_shifts.shell(v.value,ARRAY['days','exceptions']::text[],ARRAY[]::text[]),v.pos) RETURNING row_id INTO stored;
        PERFORM webos_shifts.take_weekday(stored,v.value->'days');
        PERFORM webos_shifts.take_time_off(stored,v.value->'exceptions');
    END LOOP;
END;
$$;

CREATE TABLE webos_shifts.swap_request (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent bigint NOT NULL REFERENCES webos_shifts.site(row_id),
    ordinal integer NOT NULL CHECK(ordinal>0),
    UNIQUE(parent,ordinal),
    body jsonb NOT NULL CHECK(body=webos_shifts.shell(body,ARRAY[]::text[],ARRAY['shiftSnapshot']::text[])),
    native_id text GENERATED ALWAYS AS (body->>'id') STORED NOT NULL,
    CHECK(jsonb_typeof(body->'id')='string' AND btrim(native_id)<>''),
    UNIQUE(parent,native_id),
    CHECK((jsonb_typeof(body->'shiftId')='string' AND btrim(body->>'shiftId')<>'') IS TRUE),
    CHECK((jsonb_typeof(body->'fromEmployeeId')='string' AND btrim(body->>'fromEmployeeId')<>'') IS TRUE),
    CHECK((jsonb_typeof(body->'toEmployeeId')='string' AND btrim(body->>'toEmployeeId')<>'') IS TRUE),
    CHECK((body->>'fromEmployeeId'<>body->>'toEmployeeId') IS TRUE),
    CHECK((body->>'status' IN ('pending','approved','declined','cancelled')) IS TRUE),
    CHECK((body?'shiftSnapshot') IS TRUE)
);

CREATE TABLE webos_shifts.swap_shift (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent bigint NOT NULL REFERENCES webos_shifts.swap_request(row_id),
    UNIQUE(parent),
    body jsonb NOT NULL CHECK(body=webos_shifts.shell(body,ARRAY[]::text[],ARRAY[]::text[])),
    CHECK((webos_shifts.valid_shift(body)) IS TRUE)
);

CREATE FUNCTION webos_shifts.read_swap_shift(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT r.body FROM webos_shifts.swap_shift r WHERE r.parent=owner
$$;

CREATE FUNCTION webos_shifts.take_swap_shift(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF source IS NULL THEN RETURN; END IF;
    INSERT INTO webos_shifts.swap_shift(parent,body) SELECT owner,webos_shifts.shell(v.value,ARRAY[]::text[],ARRAY[]::text[]) FROM (SELECT source AS value) v;
END;
$$;

CREATE FUNCTION webos_shifts.read_swap_request(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT jsonb_agg(r.body
        || CASE WHEN r.body?'shiftSnapshot' THEN jsonb_build_object('shiftSnapshot',coalesce(webos_shifts.read_swap_shift(r.row_id),r.body->'shiftSnapshot')) ELSE '{}' END ORDER BY r.ordinal) FROM webos_shifts.swap_request r WHERE r.parent=owner
$$;

CREATE FUNCTION webos_shifts.take_swap_request(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE v record; stored bigint;
BEGIN
    IF source IS NULL THEN RETURN; END IF;
    FOR v IN SELECT value,ordinality AS pos FROM jsonb_array_elements(source) WITH ORDINALITY LOOP
        INSERT INTO webos_shifts.swap_request(parent,body,ordinal) VALUES(owner,webos_shifts.shell(v.value,ARRAY[]::text[],ARRAY['shiftSnapshot']::text[]),v.pos) RETURNING row_id INTO stored;
        PERFORM webos_shifts.take_swap_shift(stored,v.value->'shiftSnapshot');
    END LOOP;
END;
$$;

CREATE TABLE webos_shifts.settings (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent bigint NOT NULL REFERENCES webos_shifts.site(row_id),
    UNIQUE(parent),
    body jsonb NOT NULL CHECK(body=webos_shifts.shell(body,ARRAY['roles','coverage','publications']::text[],ARRAY['rules']::text[])),
    CHECK((NOT body?'shareSite') IS TRUE),
    CHECK((body->>'laborBudget' IS NULL OR jsonb_typeof(body->'laborBudget')='number' AND (body->>'laborBudget')::numeric<=100000000 AND (body->>'laborBudget')::numeric>=0) IS TRUE),
    CHECK((body->>'overtimeThresholdHours' IS NULL OR jsonb_typeof(body->'overtimeThresholdHours')='number' AND (body->>'overtimeThresholdHours')::numeric<=168 AND (body->>'overtimeThresholdHours')::numeric>=0) IS TRUE),
    CHECK((body->>'overtimeMultiplier' IS NULL OR jsonb_typeof(body->'overtimeMultiplier')='number' AND (body->>'overtimeMultiplier')::numeric<=5 AND (body->>'overtimeMultiplier')::numeric>=1) IS TRUE),
    CHECK((body->>'graceMinutes' IS NULL OR jsonb_typeof(body->'graceMinutes')='number' AND (body->>'graceMinutes')::numeric<=120 AND (body->>'graceMinutes')::numeric>=0 AND (body->>'graceMinutes')::numeric=trunc((body->>'graceMinutes')::numeric)) IS TRUE),
    CHECK((NOT body?'currency' OR body->>'currency' ~ '^[A-Z]{3}$') IS TRUE)
);

CREATE TABLE webos_shifts.managed_role (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent bigint NOT NULL REFERENCES webos_shifts.settings(row_id),
    ordinal integer NOT NULL CHECK(ordinal>0),
    UNIQUE(parent,ordinal),
    body jsonb NOT NULL CHECK(body=webos_shifts.shell(body,ARRAY[]::text[],ARRAY[]::text[])),
    native_id text GENERATED ALWAYS AS (body->>'id') STORED NOT NULL,
    CHECK(jsonb_typeof(body->'id')='string' AND btrim(native_id)<>''),
    UNIQUE(parent,native_id),
    CHECK((jsonb_typeof(body->'name')='string' AND btrim(body->>'name')<>'') IS TRUE)
);

CREATE FUNCTION webos_shifts.read_managed_role(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT jsonb_agg(r.body ORDER BY r.ordinal) FROM webos_shifts.managed_role r WHERE r.parent=owner
$$;

CREATE FUNCTION webos_shifts.take_managed_role(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF source IS NULL THEN RETURN; END IF;
    INSERT INTO webos_shifts.managed_role(parent,body,ordinal) SELECT owner,webos_shifts.shell(v.value,ARRAY[]::text[],ARRAY[]::text[]),v.pos FROM (SELECT value,ordinality AS pos FROM jsonb_array_elements(source) WITH ORDINALITY) v;
END;
$$;

CREATE TABLE webos_shifts.coverage (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent bigint NOT NULL REFERENCES webos_shifts.settings(row_id),
    ordinal integer NOT NULL CHECK(ordinal>0),
    UNIQUE(parent,ordinal),
    body jsonb NOT NULL CHECK(body=webos_shifts.shell(body,ARRAY['days']::text[],ARRAY[]::text[])),
    native_id text GENERATED ALWAYS AS (body->>'id') STORED NOT NULL,
    CHECK(jsonb_typeof(body->'id')='string' AND btrim(native_id)<>''),
    UNIQUE(parent,native_id),
    CHECK((jsonb_typeof(body->'role')='string' AND btrim(body->>'role')<>'') IS TRUE),
    CHECK((jsonb_typeof(body->'count')='number' AND (body->>'count')::numeric BETWEEN 1 AND 50 AND (body->>'count')::numeric=trunc((body->>'count')::numeric)) IS TRUE),
    CHECK((coalesce(body->>'start','')='' AND coalesce(body->>'end','')='' OR webos_shifts.valid_time(body->>'start') AND webos_shifts.valid_time(body->>'end') AND body->>'start'<body->>'end') IS TRUE)
);

CREATE TABLE webos_shifts.coverage_day (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent bigint NOT NULL REFERENCES webos_shifts.coverage(row_id),
    ordinal integer NOT NULL CHECK(ordinal>0),
    UNIQUE(parent,ordinal),
    body jsonb NOT NULL CHECK(jsonb_typeof(body)='number'),
    UNIQUE(parent,body),
    CHECK((body IN ('0','1','2','3','4','5','6')) IS TRUE)
);

CREATE FUNCTION webos_shifts.read_coverage_day(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT jsonb_agg(r.body ORDER BY r.ordinal) FROM webos_shifts.coverage_day r WHERE r.parent=owner
$$;

CREATE FUNCTION webos_shifts.take_coverage_day(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF source IS NULL THEN RETURN; END IF;
    INSERT INTO webos_shifts.coverage_day(parent,body,ordinal) SELECT owner,v.value,v.pos FROM (SELECT value,ordinality AS pos FROM jsonb_array_elements(source) WITH ORDINALITY) v;
END;
$$;

CREATE FUNCTION webos_shifts.read_coverage(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT jsonb_agg(r.body
        || CASE WHEN r.body?'days' THEN jsonb_build_object('days',coalesce(webos_shifts.read_coverage_day(r.row_id),r.body->'days')) ELSE '{}' END ORDER BY r.ordinal) FROM webos_shifts.coverage r WHERE r.parent=owner
$$;

CREATE FUNCTION webos_shifts.take_coverage(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE v record; stored bigint;
BEGIN
    IF source IS NULL THEN RETURN; END IF;
    FOR v IN SELECT value,ordinality AS pos FROM jsonb_array_elements(source) WITH ORDINALITY LOOP
        INSERT INTO webos_shifts.coverage(parent,body,ordinal) VALUES(owner,webos_shifts.shell(v.value,ARRAY['days']::text[],ARRAY[]::text[]),v.pos) RETURNING row_id INTO stored;
        PERFORM webos_shifts.take_coverage_day(stored,v.value->'days');
    END LOOP;
END;
$$;

CREATE TABLE webos_shifts.working_rules (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent bigint NOT NULL REFERENCES webos_shifts.settings(row_id),
    UNIQUE(parent),
    body jsonb NOT NULL CHECK(body=webos_shifts.shell(body,ARRAY[]::text[],ARRAY[]::text[])),
    CHECK((body->>'minRestHours' IS NULL OR jsonb_typeof(body->'minRestHours')='number' AND (body->>'minRestHours')::numeric<=24 AND (body->>'minRestHours')::numeric>0) IS TRUE),
    CHECK((body->>'maxDailyHours' IS NULL OR jsonb_typeof(body->'maxDailyHours')='number' AND (body->>'maxDailyHours')::numeric<=24 AND (body->>'maxDailyHours')::numeric>0) IS TRUE),
    CHECK((body->>'maxConsecutiveDays' IS NULL OR jsonb_typeof(body->'maxConsecutiveDays')='number' AND (body->>'maxConsecutiveDays')::numeric<=60 AND (body->>'maxConsecutiveDays')::numeric>0) IS TRUE)
);

CREATE FUNCTION webos_shifts.read_working_rules(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT r.body FROM webos_shifts.working_rules r WHERE r.parent=owner
$$;

CREATE FUNCTION webos_shifts.take_working_rules(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF source IS NULL THEN RETURN; END IF;
    INSERT INTO webos_shifts.working_rules(parent,body) SELECT owner,webos_shifts.shell(v.value,ARRAY[]::text[],ARRAY[]::text[]) FROM (SELECT source AS value) v;
END;
$$;

CREATE TABLE webos_shifts.publication (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent bigint NOT NULL REFERENCES webos_shifts.settings(row_id),
    ordinal integer NOT NULL CHECK(ordinal>0),
    UNIQUE(parent,ordinal),
    body jsonb NOT NULL CHECK(body=webos_shifts.shell(body,ARRAY['rows']::text[],ARRAY[]::text[])),
    week text GENERATED ALWAYS AS (body->>'week') STORED,
    revision bigint GENERATED ALWAYS AS ((body->>'revision')::bigint) STORED,
    UNIQUE(parent,week,revision),
    CHECK((webos_shifts.valid_day(body->>'week') AND extract(isodow FROM (body->>'week')::date)=1) IS TRUE),
    CHECK((jsonb_typeof(body->'revision')='number' AND (body->>'revision')::bigint>=1 AND (body->>'revision')::numeric=(body->>'revision')::bigint) IS TRUE),
    CHECK((pg_input_is_valid(body->>'publishedAt','timestamptz')) IS TRUE),
    CHECK((jsonb_typeof(body->'reason')='string' AND length(body->>'reason')<=500 AND ((body->>'revision')::bigint=1 OR btrim(body->>'reason')<>'')) IS TRUE),
    CHECK((body?'rows') IS TRUE)
);

CREATE TABLE webos_shifts.published_shift (
    row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent bigint NOT NULL REFERENCES webos_shifts.publication(row_id),
    ordinal integer NOT NULL CHECK(ordinal>0),
    UNIQUE(parent,ordinal),
    body jsonb NOT NULL CHECK(body=webos_shifts.shell(body,ARRAY[]::text[],ARRAY[]::text[])),
    native_id text GENERATED ALWAYS AS (body->>'id') STORED NOT NULL,
    CHECK(jsonb_typeof(body->'id')='string' AND btrim(native_id)<>''),
    UNIQUE(parent,native_id),
    CHECK((webos_shifts.valid_shift(body)) IS TRUE),
    CHECK((jsonb_typeof(body->'employee')='string' AND btrim(body->>'employee')<>'') IS TRUE),
    CHECK((jsonb_typeof(body->'role')='string' AND jsonb_typeof(body->'note')='string') IS TRUE),
    CHECK((jsonb_typeof(body->'assigneeId') IN ('null','string')) IS TRUE),
    CHECK((jsonb_typeof(body->'breakMinutes')='number' AND (body->>'breakMinutes')::numeric=trunc((body->>'breakMinutes')::numeric)) IS TRUE)
);

CREATE FUNCTION webos_shifts.read_published_shift(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT jsonb_agg(r.body ORDER BY r.ordinal) FROM webos_shifts.published_shift r WHERE r.parent=owner
$$;

CREATE FUNCTION webos_shifts.take_published_shift(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF source IS NULL THEN RETURN; END IF;
    INSERT INTO webos_shifts.published_shift(parent,body,ordinal) SELECT owner,webos_shifts.shell(v.value,ARRAY[]::text[],ARRAY[]::text[]),v.pos FROM (SELECT value,ordinality AS pos FROM jsonb_array_elements(source) WITH ORDINALITY) v;
END;
$$;

CREATE FUNCTION webos_shifts.read_publication(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT jsonb_agg(r.body
        || CASE WHEN r.body?'rows' THEN jsonb_build_object('rows',coalesce(webos_shifts.read_published_shift(r.row_id),r.body->'rows')) ELSE '{}' END ORDER BY r.ordinal) FROM webos_shifts.publication r WHERE r.parent=owner
$$;

CREATE FUNCTION webos_shifts.take_publication(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE v record; stored bigint;
BEGIN
    IF source IS NULL THEN RETURN; END IF;
    FOR v IN SELECT value,ordinality AS pos FROM jsonb_array_elements(source) WITH ORDINALITY LOOP
        INSERT INTO webos_shifts.publication(parent,body,ordinal) VALUES(owner,webos_shifts.shell(v.value,ARRAY['rows']::text[],ARRAY[]::text[]),v.pos) RETURNING row_id INTO stored;
        PERFORM webos_shifts.take_published_shift(stored,v.value->'rows');
    END LOOP;
END;
$$;

CREATE FUNCTION webos_shifts.read_settings(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT r.body
        || CASE WHEN r.body?'roles' THEN jsonb_build_object('roles',coalesce(webos_shifts.read_managed_role(r.row_id),r.body->'roles')) ELSE '{}' END
        || CASE WHEN r.body?'coverage' THEN jsonb_build_object('coverage',coalesce(webos_shifts.read_coverage(r.row_id),r.body->'coverage')) ELSE '{}' END
        || CASE WHEN r.body?'rules' THEN jsonb_build_object('rules',coalesce(webos_shifts.read_working_rules(r.row_id),r.body->'rules')) ELSE '{}' END
        || CASE WHEN r.body?'publications' THEN jsonb_build_object('publications',coalesce(webos_shifts.read_publication(r.row_id),r.body->'publications')) ELSE '{}' END FROM webos_shifts.settings r WHERE r.parent=owner
$$;

CREATE FUNCTION webos_shifts.take_settings(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE v record; stored bigint;
BEGIN
    IF source IS NULL THEN RETURN; END IF;
    FOR v IN SELECT source AS value LOOP
        INSERT INTO webos_shifts.settings(parent,body) VALUES(owner,webos_shifts.shell(v.value,ARRAY['roles','coverage','publications']::text[],ARRAY['rules']::text[])) RETURNING row_id INTO stored;
        PERFORM webos_shifts.take_managed_role(stored,v.value->'roles');
        PERFORM webos_shifts.take_coverage(stored,v.value->'coverage');
        PERFORM webos_shifts.take_working_rules(stored,v.value->'rules');
        PERFORM webos_shifts.take_publication(stored,v.value->'publications');
    END LOOP;
END;
$$;

CREATE FUNCTION webos_shifts.export_site(wanted_site bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT s.header
        || CASE WHEN s.header?'employees' THEN jsonb_build_object('employees',coalesce(webos_shifts.read_employee(s.row_id),s.header->'employees')) ELSE '{}' END
        || CASE WHEN s.header?'shifts' THEN jsonb_build_object('shifts',coalesce(webos_shifts.read_planned_shift(s.row_id),s.header->'shifts')) ELSE '{}' END
        || CASE WHEN s.header?'attendance' THEN jsonb_build_object('attendance',coalesce(webos_shifts.read_attendance(s.row_id),s.header->'attendance')) ELSE '{}' END
        || CASE WHEN s.header?'availability' THEN jsonb_build_object('availability',coalesce(webos_shifts.read_availability(s.row_id),s.header->'availability')) ELSE '{}' END
        || CASE WHEN s.header?'swaps' THEN jsonb_build_object('swaps',coalesce(webos_shifts.read_swap_request(s.row_id),s.header->'swaps')) ELSE '{}' END
        || CASE WHEN s.header?'settings' THEN jsonb_build_object('settings',coalesce(webos_shifts.read_settings(s.row_id),s.header->'settings')) ELSE '{}' END FROM webos_shifts.site s WHERE s.row_id=wanted_site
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
    INSERT INTO webos_shifts.site(parent,pos,profile,header) VALUES(snap,site_pos,location_info,webos_shifts.shell(payload,ARRAY['employees','shifts','swaps']::text[],ARRAY['attendance','availability','settings']::text[])) RETURNING row_id INTO site_id;
    PERFORM webos_shifts.take_employee(site_id,payload->'employees');
    PERFORM webos_shifts.take_planned_shift(site_id,payload->'shifts');
    PERFORM webos_shifts.take_attendance(site_id,payload->'attendance');
    PERFORM webos_shifts.take_availability(site_id,payload->'availability');
    PERFORM webos_shifts.take_swap_request(site_id,payload->'swaps');
    PERFORM webos_shifts.take_settings(site_id,payload->'settings');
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
