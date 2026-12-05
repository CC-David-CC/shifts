# Shifts projects in PostgreSQL

WebOS Files authenticates the existing account and commits the normalized Shifts facts and accepted revision together. Opening a personal schedule requires the current owner, path, file ID, accepted revision and Shifts enrollment. The Files runtime can call the scoped reader. The underlying tables and full export function are private to the migration owner.

## Keys and independent facts

| Relationship | Candidate keys and reconstruction |
| --- | --- |
| Edition and site | Owner, Files ID and revision identify one accepted edition. Site position identifies one site within that edition. A named site also has a unique native ID and case-insensitive name within that edition. Slot zero holds the primary site, including schedules created before sites were named. |
| Personnel, roster and attendance | An employee ID and a shift ID are each unique within a site edition. Their array positions are alternate keys. The clock entry is keyed by its local shift. Scheduled start and end belong to the shift, while reported clock times and attendance status belong to the clock entry. Payroll estimates use the site's own rates and currency. |
| Availability | The site and employee determine the availability record. Its seven weekday positions and individually identified periods of leave vary independently. Adding a period of leave creates no additional weekday records. |
| Coverage and roles | Each coverage requirement has its own ID, ordered days and required headcount. A managed role is an independent site record. Its name is distinct from a historical shift's role label. |
| Shift swaps | Each request has its own ID, persons, resolution and snapshot of the shift as requested. An active request references local staff and a current shift. The resolved request preserves its original snapshot even after a worker or shift is removed. |
| Published weeks | Site, week and publication revision identify a published edition. Its rows have unique shift IDs and positions within that publication. The rows retain the names, times and notes originally published. Later assignments and payroll settings cannot change an archived row by joining it to a current employee. |

Ordered collections store their positions. Map entries store their native keys. Record headers preserve optional scalar fields and the presence of empty collections. Rebuilding a saved edition verifies equality with the full imported JSON before Files accepts it. The original archived bytes and digest remain available through Files.

Migration 004 registers the existing `.shifts` format with the generated Files codec. The manager's own save and approval of an assigned worker's report both use the same native validation and revision check. My files generates new editable editions from the roster facts when opened or downloaded. The separate report and decision records retain the worker's submitted clock times, the manager's decision and its accepted revision.

Migration 005 adds the Shifts app catalog. The roster ID and revision still identify the same normalized facts as a named file. Draft copies receive their own IDs and generated revisions. The catalog uses the existing WebOS quota and preview checks and the same assignment, report and decision relationships as My files.

Migration 007 removes unreferenced roster drafts and assignments with no submitted reports when an owner retires. A submitted report keeps its issued and observed schedules. A manager’s approval also retains the exact accepted roster revision. The current attendance grant lets the worker view their own history in **Crew attendance** after the roster closes. A submitted report can stay pending in that history. The closed roster accepts no further submissions, withdrawals or approvals. Revoking membership ends the worker’s view while the original records remain.

The arborist fixture records four scheduled hours and three hours of attendance. The rate supports a local cost estimate. Authority to approve billable hours or post a payable belongs to separate workflows.

Regenerate the schema with `python3 server/schema/generate.py`. Apply the numbered migrations in order using the existing WebOS migration owner and Files role. The native tests run against a disposable database through the actual non-owner Files role. They cover round trips, rejected imports, current revision checks, a recovered draft, two sites with identical staff IDs and separate account scopes.

## Crew reporting and manager review

A manager binds a specific saved roster to an existing WebOS business. Each assignment identifies one historical shift row and one immutable worker account. Active grants and current membership control submission and viewing. Changing the site, employee or scheduled hours retires the assignment. Removing a grant, membership or project also retires it. Reusing a local shift ID or later restoring a membership requires a fresh assignment.

Each submitted report is identified by its request UUID and by its position within the assignment. It references the exact shift edition the worker saw and records status, clock times, note and submission time. One decision per report records the decision, actor and time. An approval references the accepted Files edition. Withdrawal and return leave the personal roster at its prior revision. The next report has a new identity and preserves the earlier decision. Manager approval updates only that site's attendance entry and preserves existing notes. A changed clock entry requires review before it can be replaced. Worker's notes and managerial decisions remain in the scoped review history.

Looking up an assignment only returns its scheduled worker, site, hours, role and report history. A worker has no access to the roster's rates, personnel records or other people's assignments through these commands. The manager can see historical decisions after a worker's membership is removed. Payroll approval and billing use the separate Time Tracking workflow.

## Published staffing

The scheduler shares one saved site's week with named business members. Each publication points to the exact native roster edition and the site's coverage requirements and time zone from that edition. Employees can open their own published assignments and the requests they participate in. The site supervisor can review the full week.

Employees request leave for a scheduled day or propose that another employee take a shift. A swap requires the receiving employee's separate decision. The supervisor resolves the change against the current roster, with checks for existing attendance, overlapping shifts and availability. Approval appends a native publication, records time off or an approved swap, and reissues the affected crew assignments in the same transaction. Earlier editions and their coverage remain readable.

## No-show relief

A site dispatcher uses **No-show and relief** for an in-progress published shift with an open Field Service visit. Reporting the no-show retires the outgoing assignments and publishes the roster slot as uncovered. The replacement receives the site instructions, open issues and the pinned visit notes. Accepting acknowledges the assignment. Coverage resumes when the worker records arrival, which publishes the replacement and hands them the same open visit. The recorded gap runs from the original scheduled start to the signed arrival.
