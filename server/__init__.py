"""Open an accepted roster in its owner's authenticated WebOS Files session."""


def read_native_project(db, names, item, ordinal):
    row = db.execute(
        'SELECT webos_shifts.open_native(%s, %s, %s)', (names, item, ordinal)
    ).fetchone()
    return row[0]
