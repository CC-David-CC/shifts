# Shifts for WebOS

Plan staff coverage, assign shifts, track availability and attendance, and review swap requests. Open **Management → People & Projects → Shifts** to create a schedule and add staff.

Signed in, use **Shifts → Open** to find your rosters. **Save** records the schedule, coverage and attendance in PostgreSQL with the accepted revision. **Download** generates an editable `.shifts` backup. **Open from My files** opens an existing named roster. Anon schedules are temporary within the guest session.

Use **Crew attendance** to assign an existing team member to report a particular shift. The worker can submit and withdraw clock times for that shift. A manager can return the report for correction or approve attendance while keeping the scheduled times and report history. [Roster facts and permissions](server/README.md)

In **Schedule → Published schedules**, record a local copy of the visible week. After a roster change, add a change note and publish a new revision. Open the history or download a CSV for any revision, including its overnight end dates and scheduled minutes after breaks.

With Node 24.22.3, run `npm ci`, `npm test -- --maxWorkers=2`, and `npm run build`. The JavaScript editor is packaged in `dist/` for the WebOS Desktop document host. [Integration and review notes](WEBOS.md)

[Original HeyPuter source revision](https://github.com/HeyPuter/everything/tree/4942b165249ac1bec4109063cee242824877309e/src/shifts) · [MIT license](LICENSE) · [Third-party notices](public/legal)

Name the first schedule and add locations in the location bar. Each location has its own staff, schedule, attendance, and labor settings. Dates and clock controls follow the chosen IANA time zone. The Location report shows each site's hours and cost in its own currency and downloads a CSV. Calendar exports from a named location use absolute event times in the receiving calendar. Save the entire workspace as one roster and download a portable copy when needed.

The server integration rebuilds a signed-in owner’s schedule from the accepted revision in PostgreSQL. The local editor also supports temporary guest schedules. See the [database model and access checks](server/README.md).
