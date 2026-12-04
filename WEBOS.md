# Shifts on WebOS

The independent source is src/shifts plus the root MIT license from HeyPuter/everything at 4942b165249ac1bec4109063cee242824877309e. Run npm ci, npm test -- --maxWorkers=2 --testTimeout=30000, and npm run build. The package retains the original dependency lock and Lucide notices in public/legal.

webos/index.mjs mounts the WebOS binary studio for .shifts. webos/editor.js connects the upstream scheduler, team, attendance, swaps, availability, reporting and CSV tools to its memory backend. The parent's scoped-editor-storage.js supplies mountJsonProject. Apps prepare replacements independently and acknowledge edits through the existing Files revision contract. Shifts stores upstream backup collections and schemaVersion 1 inside its app-identified version 1 document. The upstream validator runs before import. Local schedule printing, calendar exports and manual attendance remain available. Public week publishing and external staff contact are separate service candidates. Time Tracking and payroll reporting are overlap candidates.

Signed-in managers use **Management → People & Projects → Shifts → Open** to find their rosters, **Save** to commit an accepted PostgreSQL revision and **Download** to generate a portable `.shifts` export. Use **Open from My files** for an existing named roster. **Crew attendance** works from either saved roster. An assigned worker can submit a clock report from their own Shifts window.

## Physical phone replay

1. Sign in, open Management → People & Projects → Shifts, add an employee, then open Schedule and add a shift assigned to that person. Open Coverage and working-time limits, add a weekday requirement for a role, and close the dialog.
2. Use **Save as** to name the roster. Close Shifts. In a fresh sign-in open it from **Shifts → Open**. Check the assignment and coverage, edit the shift note and save. Reopen and check the note.
3. Open the same roster in a second signed-in window. Save a newer edit from the first window. Check that the stale save in the second window preserves the newer edit and offers a recovery copy.
4. In Anon add an employee, save and reopen in the same temporary Files. Check a fresh guest tab starts empty.
