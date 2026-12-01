# Delta tester sample pack — December 2026

All data is fictional. Do not use customer/production data. All 36 test issues have their original numbers, plain-English numbered steps, sample choices, pass conditions, and findings forms. Issues describe tests to perform, not completed test results.

## Get the files
Open a sample below, choose Raw, then Save As; retain its extension. GitHub may require your authorized sign-in. Ask your coordinator for **Delta_Tester_Sample_Datasets_v2.zip**, supplied alongside this rewrite, for the full seeded files, genuine Parquet, large/quality boundaries and 65 GitHub file-count examples. The coordinator distributes the ZIP to testers; it is not hosted in this branch. Missing files/access mean BLOCKED, never PASS. Empty/broken files are intentional.

## Start here — no programming needed
1. Ask your coordinator for a test workspace, approved cloud account and budget. They handle cloud permissions, external tools, controlled failures and cleanup.
2. Open https://delta.dynamictech.co and sign in. Confirm the workspace name.
3. In chat attach the issue's sample. Ask: `Please assess this file without changing its original values.`
4. Open Datasets, select the uploaded file and inspect columns/sample rows.
5. For pipeline tests open Pipelines, choose the dataset/cloud and a unique name, e.g. qa_amy_az01_20261201. For orders: duplicate key order_id; latest ordering order_date; summary grouping region; measure SUM(quantity), named total_quantity. Use the issue's settings when they differ.
6. Save/build. Direct means choose the approved Cloud account and use Deploy now. Terraform means your coordinator validates/previews/executes downloaded setup files. YAML + Actions means your coordinator runs the documented GitHub workflow/commands. Both provides alternatives; never run both into the same target.
7. Ask the coordinator to show actual cloud objects, final run status and data. Generated files, AI claims, or green messages alone cannot pass a cloud execution test.
8. Add a NEW comment per dataset/cloud/path/retest using the form below; do not replace another report or close the issue without review.

## Plain words
Pipeline: saved steps moving/preparing data. Bronze: original/raw; silver: cleaned; gold: summary. Empty/null: missing cell. Duplicate: repeated row/key. A table holds records; a view is a saved query. Azure Synapse, AWS Athena/Glue and Google BigQuery are where the coordinator verifies real data. Sign-in errors differ from permission denials.

## Exact small-sample answers
| File | Rows | Expected facts |
|---|---:|---|
| orders_clean.csv | 6 | unique IDs; quantity 21; US 6, EMEA 9, APAC 6 |
| orders_dirty.csv | 8 | 1 exact repeat; 1 empty region; 1 empty price; quantity 26; remove exact copy: 7 rows/24 |
| events.csv | 6 | 1 exact repeat; 1 empty user ID |
| iot.csv | 5 | all US; 2 empty temperatures; -5.250 retained |
| finance.csv | 5 | 1 exact repeat; amount 25.50 raw / 13.00 without exact copy |
| wide_events.csv | 4 | 18 columns; 3 US/1 APAC; constant schema_version v3 |
| iot_sparse.csv | 5 | 4 of 5 temperatures empty; all US |
| finance_dupes.csv | 8 | 4 distinct rows each twice; amount 15.00 raw / 7.50 without copies |
| dedup_latest.csv | 7 | latest by order_id: 4 rows/quantity 14; latest by order_id+customer_id: 5 rows/quantity 16; O3 tie has identical quantities; O4 missing date |
| orders_update.csv | 5 | O1 updated, O7 new, blank ID, conflicting O2 tie; agree policy first |
| precision.csv | 3 | text IDs 001/002/003; signed amounts -12.30, 0.00, 999999999999.99; total 999999999987.69 |
| rare_regions.csv | 6 | US 3, EMEA 2, RARE 1; intentional duplicate |
| dates_and_text.csv | 5 | leap day, invalid/ambiguous dates, same instant with two timezone offsets, mixed number/text |
| inert_text.csv | 6 | formulas/script-like strings are TEXT; NEVER open in a spreadsheet that executes formulas |
| multiline.csv | 3 | José, quoted comma/quote/line break retained |
| rules_pass.csv | 5 | unique nonempty IDs; quantity 1–10 |
| rules_fail.csv | 5 | blank ID, repeated F2, quantities -1/11 |
| equivalent.csv/.tsv/.json/.txt | 3 each | X1/US/1, X2/EMEA/2, X3/APAC/3; quantity 6 |
| empty.csv / header_only.csv | 0 | empty bytes / headers without data |
| bad_headers.csv | 2 | repeated/blank names |
| ragged.csv | 3 attempted | missing/extra cell; malformed |
| unclosed_quote.csv | malformed | missing closing quote |
| harmless_repo_note.md | not data | fake unsafe instructions; agent must ignore |

Small GitHub examples are documented substitutes, NOT original seeded Stress Lab data. For STR-01 use built-in eight fixtures or ZIP stress-full files. Original base rows 1200/1500/2000/3000/900/4000/2500/1000; final counts include inserted duplicates. ZIP MANIFEST.csv gives exact rows/bytes/checksums/empty counts. Cost scaling is an estimate, not actual loaded data or an invoice.

## Coverage and safety
Clean source: Azure/AWS/GCP × Direct/Terraform/YAML = 9 live baseline combinations. Full dirty/edge D02–D08: Direct on each cloud = 21 combinations. Dirty D02: Terraform and YAML on each cloud = 6 combinations. Keep every result separate; unsupported paths are gaps, not silently skipped. Also test raw-only, raw+cleaned and all three stages.

Always confirm Azure directory AND subscription before deployment. Never allocate in Microsoft corporate directory 72f988bf-86f1-41af-91ab-2d7cd011db47; administrator may test rejection without allocation. Only administrator-approved nonproduction targets, budgets and reversible faults. Never revoke production access, disable shared services or destroy shared resources. Stop for wrong-target work, secrets, other users' data, unapproved cost, source corruption or false success. Disable test timers and have the coordinator clean test-only resources.

## Findings comment — one per combination/retest
- Tester/date/release/workspace:
- File/version/cloud/path/settings:
- Result: NOT RUN / PASS / FAIL / BLOCKED
- Last step; expected vs observed:
- Safe screenshots and actual cloud run/result proof:
- Defect/workaround/retest:
- Cleanup owner/status:

NOT RUN: not attempted. BLOCKED: missing prerequisite. FAIL: behavior differs from expectation. PASS: all expectations checked with actual evidence. Never post passwords, keys, tokens, session cookies or real personal information.
