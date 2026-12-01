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
