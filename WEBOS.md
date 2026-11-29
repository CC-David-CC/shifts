# Shifts on WebOS

The independent source is src/shifts plus the root MIT license from HeyPuter/everything at 4942b165249ac1bec4109063cee242824877309e. Run npm ci, npm test -- --maxWorkers=2 --testTimeout=30000, and npm run build. The package retains the original dependency lock and Lucide notices in public/legal.

webos/index.mjs mounts the WebOS binary studio for .shifts. webos/editor.js connects the upstream scheduler, team, attendance, swaps, availability, reporting and CSV tools to its memory backend. The parent's scoped-editor-storage.js supplies mountJsonProject. Apps prepare replacements independently and acknowledge edits through the existing Files revision contract. Shifts stores upstream backup collections and schemaVersion 1 inside its app-identified version 1 document. The upstream validator runs before import. Local schedule printing, calendar exports and manual attendance remain available. Public week publishing and external staff contact are separate service candidates. Time Tracking and payroll reporting are overlap candidates.

## Physical phone replay

1. Sign in, open Office → Shifts, add an employee, then open Schedule and add a shift assigned to that person. Open Coverage and working-time limits, add a weekday requirement for a role, and close the dialog.
2. Save as a .shifts project in My files. Close the app. In a fresh sign-in open it from Files. Check the assignment and coverage, edit the shift note and save. Reopen and check the note.
3. Repeat with an occupied Save as filename while an edit is pending. Confirm the occupied file is untouched and the edit can be saved elsewhere.
4. In Anon add an employee, save and reopen in the same temporary Files. Check a fresh guest tab starts empty.
