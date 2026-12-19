import { expect, test } from 'vitest';
import { editOrgDocument } from '../edit-org-document';

test('scheduledRead_returnsDateAndRepeater_whenPresent', () => {
  editOrgDocument('* TODO Daily\nSCHEDULED: <2026-05-13 Wed +1d>\n', (doc) => {
    const h = doc.headlineAt(0);
    expect(h?.scheduled.value?.date).toBe('2026-05-13');
    expect(h?.scheduled.value?.active).toBe(true);
    expect(h?.scheduled.value?.repeater?.type).toBe('+');
    expect(h?.scheduled.value?.repeater?.value).toBe(1);
    expect(h?.scheduled.value?.repeater?.unit).toBe('d');
  });
});

test('closedRead_returnsInactiveTimestamp_withTime', () => {
  editOrgDocument('* DONE Task\nCLOSED: [2026-05-13 Wed 10:00]\n', (doc) => {
    const h = doc.headlineAt(0);
    expect(h?.closed.value?.date).toBe('2026-05-13T10:00');
    expect(h?.closed.value?.hasTime).toBe(true);
    expect(h?.closed.value?.active).toBe(false);
  });
});

test('planningValue_isUndefined_whenSlotAbsent', () => {
  editOrgDocument('* TODO Task\n', (doc) => {
    const h = doc.headlineAt(0);
    expect(h?.scheduled.value).toBeUndefined();
    expect(h?.deadline.value).toBeUndefined();
    expect(h?.closed.value).toBeUndefined();
  });
});

test('scheduledSet_updatesDate_preservingRepeater', () => {
  const next = editOrgDocument(
    '* TODO Daily\nSCHEDULED: <2026-05-13 Wed +1d>\n',
    (doc) => {
      doc.headlineAt(0)?.scheduled.set(new Date(2026, 4, 14));
    }
  );
  expect(next).toBe('* TODO Daily\nSCHEDULED: <2026-05-14 Thu +1d>\n');
});

test('scheduledSet_overridesRepeater_viaOptions', () => {
  const next = editOrgDocument(
    '* TODO Daily\nSCHEDULED: <2026-05-13 Wed +1d>\n',
    (doc) => {
      doc.headlineAt(0)?.scheduled.set(new Date(2026, 4, 14), {
        repeater: { type: '+', value: 2, unit: 'w' },
      });
    }
  );
  expect(next).toBe('* TODO Daily\nSCHEDULED: <2026-05-14 Thu +2w>\n');
});

test('scheduledSet_clearsRepeater_whenOptionNull', () => {
  const next = editOrgDocument(
    '* TODO Daily\nSCHEDULED: <2026-05-13 Wed +1d>\n',
    (doc) => {
      doc
        .headlineAt(0)
        ?.scheduled.set(new Date(2026, 4, 14), { repeater: null });
    }
  );
  expect(next).toBe('* TODO Daily\nSCHEDULED: <2026-05-14 Thu>\n');
});

test('closedSet_insertsClosedFirst_whenScheduledExists', () => {
  const next = editOrgDocument(
    '* TODO Task\nSCHEDULED: <2026-05-13 Wed>\nBody\n',
    (doc) => {
      doc.headlineAt(0)?.closed.set(new Date(2026, 4, 13, 10, 0));
    }
  );
  expect(next).toBe(
    '* TODO Task\nCLOSED: [2026-05-13 Wed 10:00] SCHEDULED: <2026-05-13 Wed>\nBody\n'
  );
});

test('closedSet_setsDate_whenNoPlanningLineExists', () => {
  const next = editOrgDocument('* TODO Task\nBody\n', (doc) => {
    doc.headlineAt(0)?.closed.set(new Date(2026, 4, 13, 10, 0));
  });
  expect(next).toBe('* TODO Task\nCLOSED: [2026-05-13 Wed 10:00]\nBody\n');
});

test('scheduledSet_addsToPlanningLine_whenOnlyClosedExists', () => {
  const next = editOrgDocument(
    '* TODO Task\nCLOSED: [2026-05-13 Wed 10:00]\nBody\n',
    (doc) => {
      doc.headlineAt(0)?.scheduled.set(new Date(2026, 4, 14), {
        repeater: { type: '+', value: 1, unit: 'd' },
      });
    }
  );
  expect(next).toBe(
    '* TODO Task\nCLOSED: [2026-05-13 Wed 10:00] SCHEDULED: <2026-05-14 Thu +1d>\nBody\n'
  );
});

test('closedClear_removesEntirePlanningLine_whenLastSlot', () => {
  const next = editOrgDocument(
    '* TODO Task\nCLOSED: [2026-05-13 Wed 10:00]\nBody\n',
    (doc) => {
      doc.headlineAt(0)?.closed.clear();
    }
  );
  expect(next).toBe('* TODO Task\nBody\n');
});

test('closedClear_preservesRemainingPlanningEntries', () => {
  const next = editOrgDocument(
    '* TODO Task\nCLOSED: [2026-05-13 Wed 10:00] SCHEDULED: <2026-05-14 Thu>\n',
    (doc) => {
      doc.headlineAt(0)?.closed.clear();
    }
  );
  expect(next).toBe('* TODO Task\nSCHEDULED: <2026-05-14 Thu>\n');
});

test('closedClear_isNoOp_whenSlotAbsent', () => {
  const content = '* TODO Task\n';
  expect(
    editOrgDocument(content, (doc) => doc.headlineAt(0)?.closed.clear())
  ).toBe(content);
});

test('advanceRepeater_advancesDate_withDailyRepeater', () => {
  const next = editOrgDocument(
    '* TODO Daily\nSCHEDULED: <2026-05-13 Wed +1d>\n',
    (doc) => {
      const advanced = doc
        .headlineAt(0)
        ?.scheduled.advanceRepeater(new Date(2026, 4, 13, 12, 0));
      expect(advanced).toBe(true);
    }
  );
  expect(next).toBe('* TODO Daily\nSCHEDULED: <2026-05-14 Thu +1d>\n');
});

test('advanceRepeater_returnsFalse_whenNoRepeater', () => {
  editOrgDocument('* TODO Task\nSCHEDULED: <2026-05-13 Wed>\n', (doc) => {
    expect(
      doc.headlineAt(0)?.scheduled.advanceRepeater(new Date(2026, 4, 13))
    ).toBe(false);
  });
});

test('rewindRepeater_invertsAdvance_forDailyRepeater', () => {
  const advanced = editOrgDocument(
    '* TODO Daily\nSCHEDULED: <2026-05-13 Wed +1d>\n',
    (doc) => {
      doc
        .headlineAt(0)
        ?.scheduled.advanceRepeater(new Date(2026, 4, 13, 12, 0));
    }
  );
  expect(advanced).toContain('SCHEDULED: <2026-05-14 Thu +1d>');

  const next = editOrgDocument(advanced, (doc) => {
    expect(doc.headlineAt(0)?.scheduled.rewindRepeater()).toBe(true);
  });
  expect(next).toBe('* TODO Daily\nSCHEDULED: <2026-05-13 Wed +1d>\n');
});

test('rewindRepeater_clampsToLastDay_forMonthlyDate', () => {
  const next = editOrgDocument(
    '* TODO Monthly\nSCHEDULED: <2026-03-31 Tue +1m>\n',
    (doc) => {
      doc.headlineAt(0)?.scheduled.rewindRepeater();
    }
  );
  expect(next).toBe('* TODO Monthly\nSCHEDULED: <2026-02-28 Sat +1m>\n');
});

test('rewindRepeater_returnsFalse_whenNoRepeater', () => {
  editOrgDocument('* TODO Task\nSCHEDULED: <2026-05-13 Wed>\n', (doc) => {
    expect(doc.headlineAt(0)?.scheduled.rewindRepeater()).toBe(false);
  });
});

const scheduleAfter = (content: string, edit: Parameters<typeof editOrgDocument>[1]): string =>
  editOrgDocument(content, edit);

test('scheduledRead returns the end of a time range and of a date range', () => {
  editOrgDocument(
    '* A\nSCHEDULED: <2026-01-10 Sat 10:00-11:30>\n* B\nSCHEDULED: <2026-01-10 Sat>--<2026-01-12 Mon>\n',
    (doc) => {
      expect(doc.headlineAt(0)?.scheduled.value?.to).toBe('2026-01-10T11:30');
      expect(doc.headlines()[1]?.scheduled.value?.to).toBe('2026-01-12');
    }
  );
});

test('scheduledSet keeps a time range and its duration when the date moves', () => {
  const result = scheduleAfter('* TODO Fake\nSCHEDULED: <2026-01-10 Sat 10:00-11:30>\n', (doc) =>
    doc.headlineAt(0)?.scheduled.set(new Date(2026, 0, 12, 14, 0))
  );

  expect(result).toBe('* TODO Fake\nSCHEDULED: <2026-01-12 Mon 14:00-15:30>\n');
});

test('scheduledSet clears the end when to is null', () => {
  const result = scheduleAfter('* TODO Fake\nSCHEDULED: <2026-01-10 Sat 10:00-11:30>\n', (doc) =>
    doc.headlineAt(0)?.scheduled.set(new Date(2026, 0, 10, 10, 0), { to: null })
  );

  expect(result).toBe('* TODO Fake\nSCHEDULED: <2026-01-10 Sat 10:00>\n');
});

test('scheduledSet rewrites a date range and keeps the other planning entries', () => {
  const result = scheduleAfter(
    '* TODO Fake\nDEADLINE: <2026-01-20 Tue> SCHEDULED: <2026-01-10 Sat>--<2026-01-12 Mon>\n',
    (doc) => doc.headlineAt(0)?.scheduled.set(new Date(2026, 0, 11))
  );

  expect(result).toContain('SCHEDULED: <2026-01-11 Sun>--<2026-01-13 Tue>');
  expect(result).toContain('DEADLINE: <2026-01-20 Tue>');
  expect(result.match(/SCHEDULED:/g)).toHaveLength(1);
});

test('scheduledSet turns a single date into a range when given an end on another day', () => {
  const result = scheduleAfter('* TODO Fake\nSCHEDULED: <2026-01-10 Sat>\n', (doc) =>
    doc.headlineAt(0)?.scheduled.set(new Date(2026, 0, 10), { to: new Date(2026, 0, 12) })
  );

  expect(result).toBe('* TODO Fake\nSCHEDULED: <2026-01-10 Sat>--<2026-01-12 Mon>\n');
});

test('scheduledAdvanceRepeater shifts the end of a time range with the start', () => {
  const result = scheduleAfter('* TODO Fake\nSCHEDULED: <2026-01-10 Sat 10:00-11:30 +1w>\n', (doc) =>
    doc.headlineAt(0)?.scheduled.advanceRepeater(new Date(2026, 0, 10, 12, 0))
  );

  expect(result).toBe('* TODO Fake\nSCHEDULED: <2026-01-17 Sat 10:00-11:30 +1w>\n');
});

test('scheduledSet keeps the end time of a range whose start has no time', () => {
  const result = scheduleAfter('* TODO Fake\nSCHEDULED: <2026-01-10 Sat>--<2026-01-11 Sun 15:45>\n', (doc) =>
    doc.headlineAt(0)?.scheduled.set(new Date(2026, 0, 12))
  );

  expect(result).toBe('* TODO Fake\nSCHEDULED: <2026-01-12 Mon>--<2026-01-13 Tue 15:45>\n');
});

test('scheduledSet keeps an untimed end of a range whose start has a time', () => {
  const result = scheduleAfter('* TODO Fake\nSCHEDULED: <2026-01-10 Sat 10:00>--<2026-01-11 Sun>\n', (doc) =>
    doc.headlineAt(0)?.scheduled.set(new Date(2026, 0, 12, 9, 0))
  );

  expect(result).toBe('* TODO Fake\nSCHEDULED: <2026-01-12 Mon 09:00>--<2026-01-13 Tue>\n');
});

test('scheduledSet writes an explicit end with its own time precision', () => {
  const result = scheduleAfter('* TODO Fake\nbody\n', (doc) =>
    doc.headlineAt(0)?.scheduled.set(new Date(2026, 0, 10, 10, 0), {
      withTime: true,
      to: new Date(2026, 0, 10, 11, 30),
      toWithTime: true,
    })
  );

  expect(result).toContain('SCHEDULED: <2026-01-10 Sat 10:00-11:30>');
});

test('scheduledSet moves a date range across a daylight saving change by whole days', () => {
  const previousZone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  const result = scheduleAfter('* TODO Fake\nSCHEDULED: <2026-03-07 Sat>--<2026-03-09 Mon>\n', (doc) =>
    doc.headlineAt(0)?.scheduled.set(new Date(2026, 2, 14))
  );
  process.env.TZ = previousZone;

  expect(result).toBe('* TODO Fake\nSCHEDULED: <2026-03-14 Sat>--<2026-03-16 Mon>\n');
});
