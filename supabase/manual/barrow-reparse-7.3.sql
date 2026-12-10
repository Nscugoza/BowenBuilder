-- BowenBuilder 7.3 one-off backfill. Do not run this from CI.
-- Do not run supabase db push.
--
-- The live rows were parsed when the PDF text put each value before its
-- label, so inspection_type and the checklist comments were wrong.
-- This merges the corrected fields and leaves match_method and
-- sender_authentication alone.
--
-- d67d12da-85ce-4138-96a3-ef192f4f35c1  INSP-011361-2026  Rough HVAC
-- cfda7fe4-d293-465c-a3ec-90e85d3b818e  INSP-011362-2026  Rough Plumbing
-- 853acbd8-55c6-4a4a-9fbc-377cb2d3977d  INSP-011363-2026  Final Electrical

update public.barrow_imports
set parsed = coalesce(parsed, '{}'::jsonb) || $barrow${
  "case_module": "Permit",
  "case_number": "RESBLDG0626-00949",
  "inspection_number": "INSP-011361-2026",
  "inspection_type": "Rough HVAC",
  "inspection_date": "12/10/2026",
  "status": "Passed",
  "result": "passed",
  "follow_up": false,
  "needs_reinspection": false,
  "disposition": "passed",
  "inspector": "BV Inspector1",
  "job_address": "1044 Goldfinch Trl, Winder, GA 30680",
  "parcel_number": "XX110A 073",
  "contacts": [
    {"role": "Applicant", "name": "Teresa Miller"},
    {"role": "Contractor", "name": "Bowen & Bowen Home Builders Nick Scugoza"},
    {"role": "Property Owner", "name": "BOWEN & BOWEN CONSTRUCTION CO INC"}
  ],
  "checklist": [
    {
      "item": "General Comments - Checklist item used to track general comments, not specific to any other checklist item",
      "result": "Pass",
      "comments": "All prior deficiencies have been corrected / Exhaust fan is connected to the duct"
    }
  ]
}$barrow$::jsonb
where email_id = 'd67d12da-85ce-4138-96a3-ef192f4f35c1';

update public.barrow_imports
set parsed = coalesce(parsed, '{}'::jsonb) || $barrow${
  "case_module": "Permit",
  "case_number": "RESBLDG0626-00949",
  "inspection_number": "INSP-011362-2026",
  "inspection_type": "Rough Plumbing",
  "inspection_date": "12/10/2026",
  "status": "Passed",
  "result": "passed",
  "follow_up": false,
  "needs_reinspection": false,
  "disposition": "passed",
  "inspector": "BV Inspector1",
  "job_address": "1044 Goldfinch Trl, Winder, GA 30680",
  "parcel_number": "XX110A 073",
  "contacts": [
    {"role": "Applicant", "name": "Teresa Miller"},
    {"role": "Contractor", "name": "Bowen & Bowen Home Builders Nick Scugoza"},
    {"role": "Property Owner", "name": "BOWEN & BOWEN CONSTRUCTION CO INC"}
  ],
  "checklist": [
    {
      "item": "General Comments - Checklist item used to track general comments, not specific to any other checklist item",
      "result": "Pass",
      "comments": "All prior deficiencies have been corrected / Roof boots installed"
    }
  ]
}$barrow$::jsonb
where email_id = 'cfda7fe4-d293-465c-a3ec-90e85d3b818e';

update public.barrow_imports
set parsed = coalesce(parsed, '{}'::jsonb) || $barrow${
  "case_module": "Permit",
  "case_number": "RESBLDG0626-00950",
  "inspection_number": "INSP-011363-2026",
  "inspection_type": "Final Electrical",
  "inspection_date": "12/10/2026",
  "status": "Passed",
  "result": "passed",
  "follow_up": false,
  "needs_reinspection": false,
  "disposition": "passed",
  "inspector": "BV Inspector1",
  "job_address": "1040 Goldfinch Trl, Winder, GA 30680",
  "parcel_number": "XX110A 074",
  "contacts": [
    {"role": "Applicant", "name": "Teresa Miller"},
    {"role": "Contractor", "name": "Bowen & Bowen Home Builders Nick Scugoza"},
    {"role": "Property Owner", "name": "BOWEN & BOWEN CONSTRUCTION CO INC"}
  ],
  "checklist": [
    {
      "item": "General Comments - Checklist item used to track general comments, not specific to any other checklist item",
      "result": "Pass",
      "comments": "Grounding wire is connected to the grounding conductor / GFCI receptacle in the garage / Breaker in the panel / Ready for power"
    }
  ]
}$barrow$::jsonb
where email_id = '853acbd8-55c6-4a4a-9fbc-377cb2d3977d';
