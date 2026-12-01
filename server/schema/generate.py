"""Generate the fixed native Shifts relations and their ordered import/export functions."""
from dataclasses import dataclass
from pathlib import Path

root=Path(__file__).resolve().parent

@dataclass(frozen=True)
class Collection:
    table: str
    field: str
    form: str = 'list'
    keyed: bool = False
    children: tuple = ()
    checks: tuple = ()

def named(key):
    return f"jsonb_typeof(body->'{key}')='string' AND btrim(body->>'{key}')<>''"

def optional_number(key, maximum, minimum=0, *, positive=False, integer=False):
    value = f"(body->>'{key}')::numeric"
    conditions = [f"jsonb_typeof(body->'{key}')='number'", f"{value}<={maximum}",
                  f"{value}{'>' if positive else '>='}{minimum}"]
    if integer:
        conditions.append(f"{value}=trunc({value})")
    return f"body->>'{key}' IS NULL OR " + ' AND '.join(conditions)

def interval():
    return "webos_shifts.valid_shift(body)"

employee=Collection('employee','employees',keyed=True,checks=(named('name'),
    "body->>'hourlyRate' IS NULL OR jsonb_typeof(body->'hourlyRate')='number' AND (body->>'hourlyRate')::numeric>=0",))
roster=Collection('planned_shift','shifts',keyed=True,checks=(interval(),))
attendance=Collection('attendance','attendance','map', checks=("body->>'status' IN ('present','absent','late')",
    "coalesce(body->>'clockIn','')='' OR webos_shifts.valid_time(body->>'clockIn')",
    "coalesce(body->>'clockOut','')='' OR webos_shifts.valid_time(body->>'clockOut')"))
availability=Collection('availability','availability','map',children=(
    Collection('weekday','days',checks=("ordinal<=7 AND jsonb_typeof(body->'off')='boolean'",)),
    Collection('time_off','exceptions',keyed=True,checks=("webos_shifts.valid_day(body->>'from') AND webos_shifts.valid_day(body->>'to') AND body->>'from'<=body->>'to'",))))
swap=Collection('swap_request','swaps',keyed=True,children=(Collection('swap_shift','shiftSnapshot','one',checks=(interval(),)),),
    checks=(named('shiftId'),named('fromEmployeeId'),named('toEmployeeId'),"body->>'fromEmployeeId'<>body->>'toEmployeeId'",
        "body->>'status' IN ('pending','approved','declined','cancelled')","body?'shiftSnapshot'"))
coverage=Collection('coverage','coverage',keyed=True,children=(Collection('coverage_day','days','numbers',
    checks=("body IN ('0','1','2','3','4','5','6')",)),),checks=(named('role'),
    "jsonb_typeof(body->'count')='number' AND (body->>'count')::numeric BETWEEN 1 AND 50 AND (body->>'count')::numeric=trunc((body->>'count')::numeric)",
    "coalesce(body->>'start','')='' AND coalesce(body->>'end','')='' OR webos_shifts.valid_time(body->>'start') AND webos_shifts.valid_time(body->>'end') AND body->>'start'<body->>'end'"))
publication=Collection('publication','publications',children=(Collection('published_shift','rows',keyed=True,checks=(interval(),named('employee'),
    "jsonb_typeof(body->'role')='string' AND jsonb_typeof(body->'note')='string'",
    "jsonb_typeof(body->'assigneeId') IN ('null','string')",
    "jsonb_typeof(body->'breakMinutes')='number' AND (body->>'breakMinutes')::numeric=trunc((body->>'breakMinutes')::numeric)" )),),
    checks=("webos_shifts.valid_day(body->>'week') AND extract(isodow FROM (body->>'week')::date)=1",
        "jsonb_typeof(body->'revision')='number' AND (body->>'revision')::bigint>=1 AND (body->>'revision')::numeric=(body->>'revision')::bigint",
        "pg_input_is_valid(body->>'publishedAt','timestamptz')","jsonb_typeof(body->'reason')='string' AND length(body->>'reason')<=500 AND ((body->>'revision')::bigint=1 OR btrim(body->>'reason')<>'')",
        "body?'rows'"))
settings=Collection('settings','settings','one',children=(Collection('managed_role','roles',keyed=True,checks=(named('name'),)),coverage,
    Collection('working_rules','rules','one',checks=(
        optional_number('minRestHours',24,positive=True), optional_number('maxDailyHours',24,positive=True),
        optional_number('maxConsecutiveDays',60,positive=True))),publication),checks=("NOT body?'shareSite'",
        optional_number('laborBudget',100000000), optional_number('overtimeThresholdHours',168),
        optional_number('overtimeMultiplier',5,1), optional_number('graceMinutes',120,integer=True),
        "NOT body?'currency' OR body->>'currency' ~ '^[A-Z]{3}$'"))
roots=(employee,roster,attendance,availability,swap,settings)

def keys(children,forms):
    return 'ARRAY['+','.join(repr(c.field) for c in children if c.form in forms)+']::text[]'

def shell(expr,children):
    return f"webos_shifts.shell({expr},{keys(children,('list','numbers'))},{keys(children,('map','one'))})"

parts=[(root/'header.sql').read_text()]
def relation(c,parent):
    path='webos_shifts.'+c.table
    columns=['row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY',
        f'parent bigint NOT NULL REFERENCES webos_shifts.{parent}(row_id)']
    ordered=c.form in ('numbers','list')
    if ordered: columns+=['ordinal integer NOT NULL CHECK(ordinal>0)','UNIQUE(parent,ordinal)']
    elif c.form=='map':columns+=["member text NOT NULL CHECK(member<>'')",'UNIQUE(parent,member)']
    else:columns+=['UNIQUE(parent)']
    flatten=shell('body',c.children)
    columns+=["body jsonb NOT NULL CHECK(jsonb_typeof(body)='number')" if c.form=='numbers' else f'body jsonb NOT NULL CHECK(body={flatten})']
    if c.keyed:
        columns+=["native_id text GENERATED ALWAYS AS (body->>'id') STORED NOT NULL",
            "CHECK(jsonb_typeof(body->'id')='string' AND btrim(native_id)<>'')",'UNIQUE(parent,native_id)']
    if c.table=='attendance':columns+=['FOREIGN KEY(parent,member) REFERENCES webos_shifts.planned_shift(parent,native_id)']
    if c.table=='availability':columns+=['FOREIGN KEY(parent,member) REFERENCES webos_shifts.employee(parent,native_id)']
    if c.table=='publication':
        columns+=["week text GENERATED ALWAYS AS (body->>'week') STORED","revision bigint GENERATED ALWAYS AS ((body->>'revision')::bigint) STORED",
            'UNIQUE(parent,week,revision)']
    if c.table=='planned_shift':
        columns+=["assignee text GENERATED ALWAYS AS (nullif(body->>'assigneeId','')) STORED",
            "CHECK(body->>'assigneeId' IS NULL OR jsonb_typeof(body->'assigneeId')='string')"]
    if c.table=='coverage_day':columns+=['UNIQUE(parent,body)']
    columns += [f'CHECK(({v}) IS TRUE)' for v in c.checks]
    parts.append(f'CREATE TABLE {path} (\n    '+',\n    '.join(columns)+'\n);')
    for child in c.children:relation(child,c.table)
    wire='r.body'
    for child in c.children:
        wire+=f"\n        || CASE WHEN r.body?'{child.field}' THEN jsonb_build_object('{child.field}',coalesce(webos_shifts.read_{child.table}(r.row_id),r.body->'{child.field}')) ELSE '{{}}' END"
    select=f'jsonb_agg({wire} ORDER BY r.ordinal)' if ordered else f'jsonb_object_agg(r.member,{wire})' if c.form=='map' else wire
    parts.append(f'''CREATE FUNCTION webos_shifts.read_{c.table}(owner bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT {select} FROM {path} r WHERE r.parent=owner
$$;''')
    source=("SELECT value,ordinality AS pos FROM jsonb_array_elements(source) WITH ORDINALITY" if ordered else
            "SELECT value,key AS pos FROM jsonb_each(source)" if c.form=='map' else "SELECT source AS value")
    fields='parent,body'+(',ordinal' if ordered else ',member' if c.form=='map' else '')
    val='v.value' if c.form=='numbers' else shell('v.value',c.children)
    values='owner,'+val+(',v.pos' if ordered or c.form=='map' else '')
    if c.children:
        write=f'FOR v IN {source} LOOP\n        INSERT INTO {path}({fields}) VALUES({values}) RETURNING row_id INTO stored;'
        for child in c.children:write+=f"\n        PERFORM webos_shifts.take_{child.table}(stored,v.value->'{child.field}');"
        write+='\n    END LOOP;'
    else:write=f'INSERT INTO {path}({fields}) SELECT {values} FROM ({source}) v;'
    decl='DECLARE v record; stored bigint;\n' if c.children else ''
    parts.append(f'''CREATE FUNCTION webos_shifts.take_{c.table}(owner bigint,source jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
{decl}BEGIN
    IF source IS NULL THEN RETURN; END IF;
    {write}
END;
$$;''')
for item in roots:relation(item,'site')
wire='s.header'
for item in roots:
    wire+=f"\n        || CASE WHEN s.header?'{item.field}' THEN jsonb_build_object('{item.field}',coalesce(webos_shifts.read_{item.table}(s.row_id),s.header->'{item.field}')) ELSE '{{}}' END"
doc=(root/'document.sql').read_text().replace('/* PROJECT SITE */',wire).replace('/* FIELDS */',shell('payload',roots))
doc=doc.replace('/* IMPORT COLLECTIONS */','\n'.join(f"    PERFORM webos_shifts.take_{item.table}(site_id,payload->'{item.field}');" for item in roots))
parts.append(doc)
(root.parent/'migrations/001_rosters.sql').write_text('\n\n'.join(parts))
