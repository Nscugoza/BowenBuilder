import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { parseBarrowEmail, parseBarrowReport } from '../supabase/functions/_shared/barrow-parse.mjs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function worksheet({ inspection, caseNumber, type, status, date, address, parcel, comments, result }) {
  return [
    `INSPECTION WORKSHEET (${inspection})`,
    'FOR BARROW COUNTY',
    `${caseNumber}Case Number: Case Module: Permit`,
    `${date} ${status}Inspection Status:Inspection Date:`,
    `${type}Inspection Type:Inspector: BV Inspector1`,
    `Job Address: Parcel Number:${address}`,
    'Winder, GA 30680',
    parcel,
    'Company Name NameContact Type',
    'Teresa MillerApplicant',
    'Bowen & Bowen Home Builders Nick ScugozaContractor',
    'BOWEN & BOWEN CONSTRUCTION CO INCProperty Owner',
    'CommentsChecklist Item Results',
    ...comments,
    'General Comments - Checklist item used to track',
    'general comments, not specific to any other checklist',
    'item',
    result,
    'Page 1 of 130 N. Broad Street, Winder, Georgia 30680 *Additional service fees will be applied if paying by card or eCheck.*December 10, 2026'
  ].join('\n');
}

function forwarded(inspection, address, result) {
  return [
    '',
    'Nick Scugoza IV, Superintendent',
    'Begin forwarded message:',
    '',
    'From: BarrowCountydonotreply@eplmail.tylerapp.com',
    'Subject: Inspection has been completed for RESBLDG0626-00949 Inspection: [none]',
    '',
    'The following inspection was completed please see the attached document for details on inspection results.',
    '',
    inspection,
    '',
    address,
    '',
    `Inspection Result: ${result}`,
    '',
    '30 North Broad Street',
    'Winder, GA 30680'
  ].join('\n');
}

const hvacSheet = worksheet({
  inspection: 'INSP-011361-2026',
  caseNumber: 'RESBLDG0626-00949',
  type: 'Rough HVAC',
  status: 'Passed',
  date: '12/10/2026',
  address: '1044 Goldfinch Trl',
  parcel: 'XX110A 073',
  comments: ['All prior deficiencies have been corrected', 'Exhaust fan is connected to the duct'],
  result: 'Pass'
});
const plumbingSheet = worksheet({
  inspection: 'INSP-011362-2026',
  caseNumber: 'RESBLDG0626-00949',
  type: 'Rough Plumbing',
  status: 'Passed',
  date: '12/10/2026',
  address: '1044 Goldfinch Trl',
  parcel: 'XX110A 073',
  comments: ['All prior deficiencies have been corrected', 'Roof boots installed'],
  result: 'Pass'
});
const electricalSheet = worksheet({
  inspection: 'INSP-011363-2026',
  caseNumber: 'RESBLDG0626-00950',
  type: 'Final Electrical',
  status: 'Passed',
  date: '12/10/2026',
  address: '1040 Goldfinch Trl',
  parcel: 'XX110A 074',
  comments: [
    'Grounding wire is connected to the grounding conductor',
    'GFCI receptacle in the garage',
    'Breaker in the panel',
    'Ready for power'
  ],
  result: 'Pass'
});
const failedSheet = worksheet({
  inspection: 'INSP-010762-2026',
  caseNumber: 'RESBLDG0626-00949',
  type: 'Rough HVAC',
  status: 'Re-inspection required',
  date: '11/19/2026',
  address: '1044 Goldfinch Trl',
  parcel: 'XX110A 073',
  comments: ['Duct is not connected to the exhaust fan in the secondary full bathroom downstairs'],
  result: 'Fail'
});

function parsedFor(sheet, inspection, address, result, subject) {
  const report = forwarded(inspection, address, result) + '\n--- worksheet ---\n' + sheet;
  return parseBarrowReport(report, subject);
}

test('value-before-label worksheets keep the inspection type and drop the page footer', () => {
  const hvac = parsedFor(hvacSheet, 'INSP-011361-2026', '1044 GOLDFINCH', 'Passed', 'Fwd: Inspection has been completed for RESBLDG0626-00949 Inspection: [none]');
  assert.equal(hvac.inspection_number, 'INSP-011361-2026');
  assert.equal(hvac.inspection_type, 'Rough HVAC');
  assert.equal(hvac.inspection_date, '12/10/2026');
  assert.equal(hvac.status, 'Passed');
  assert.equal(hvac.inspector, 'BV Inspector1');
  assert.equal(hvac.case_number, 'RESBLDG0626-00949');
  assert.equal(hvac.case_module, 'Permit');
  assert.equal(hvac.job_address, '1044 Goldfinch Trl, Winder, GA 30680');
  assert.equal(hvac.parcel_number, 'XX110A 073');
  assert.equal(hvac.contacts[0].name, 'Teresa Miller');
  assert.equal(hvac.checklist[0].result, 'Pass');
  assert.equal(hvac.checklist[0].comments, 'All prior deficiencies have been corrected / Exhaust fan is connected to the duct');
  assert.equal(hvac.checklist[0].item, 'General Comments - Checklist item used to track general comments, not specific to any other checklist item');
  assert.doesNotMatch(JSON.stringify(hvac.checklist), /Broad Street|Page 1 of/);

  const plumbing = parsedFor(plumbingSheet, 'INSP-011362-2026', '1044 GOLDFINCH', 'Passed', 'Fwd: Inspection has been completed for RESBLDG0626-00949 Inspection: [none]');
  assert.equal(plumbing.inspection_type, 'Rough Plumbing');
  assert.equal(plumbing.checklist[0].comments, 'All prior deficiencies have been corrected / Roof boots installed');

  const electrical = parsedFor(electricalSheet, 'INSP-011363-2026', '1040 GOLDFINCH', 'Passed', 'Fwd: Inspection has been completed for RESBLDG0626-00950 Inspection: [none]');
  assert.equal(electrical.inspection_type, 'Final Electrical');
  assert.equal(electrical.case_number, 'RESBLDG0626-00950');
  assert.equal(electrical.job_address, '1040 Goldfinch Trl, Winder, GA 30680');
  assert.equal(electrical.parcel_number, 'XX110A 074');
  assert.match(electrical.checklist[0].comments, /Ready for power/);
  assert.doesNotMatch(electrical.checklist[0].comments, /Broad Street/);
});

test('a value-before-label re-inspection required worksheet is Failed', () => {
  const failed = parseBarrowEmail({
    subject: 'Inspection has been completed for RESBLDG0626-00949 Inspection: [none]',
    body: forwarded('INSP-010762-2026', '1044 GOLDFINCH', 'Re-inspection required'),
    worksheet: failedSheet
  });
  assert.equal(failed.inspection_type, 'Rough HVAC');
  assert.equal(failed.inspection_date, '11/19/2026');
  assert.equal(failed.status, 'Re-inspection required');
  assert.equal(failed.result, 'failed');
  assert.equal(failed.needs_reinspection, true);
  assert.equal(failed.checklist[0].result, 'Fail');
  assert.equal(failed.checklist[0].comments, 'Duct is not connected to the exhaust fan in the secondary full bathroom downstairs');
  assert.doesNotMatch(failed.checklist[0].comments, /Page 1 of/);
});

test('cards re-parse an empty inspection type from report_text and show the type', () => {
  const sourceStart = html.indexOf('async function bcParseReportText(');
  const sourceEnd = html.indexOf('async function bcFetchSchedule(');
  const source = html.slice(sourceStart, sourceEnd);
  assert.match(source, /inspection_type/);
  assert.match(source, /parseBarrowReport/);
  assert.match(source, /barrow-parse\.mjs/);
  assert.match(source, /select\('email_id,subject,report_text'\)/);
  assert.match(html, /bcEl\('p', type, 'bc-type'\)/);
  assert.match(html, /#bcDialog \.bc-type\{[^}]*font-weight:800/);
});
