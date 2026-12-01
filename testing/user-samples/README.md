# Delta tester sample pack — December 2026

All records are fictional. Do not use customer data. Download a file by opening it, choosing Raw, then Save As; keep its original extension. GitHub may ask you to sign in. Empty or deliberately broken files are intentional.

## Start here
1. Ask your test coordinator for a Delta test workspace and approved cloud account. The coordinator handles cloud permissions, command-line tools, deliberate failures, and cleanup.
2. Open https://delta.dynamictech.co and sign in.
3. Confirm the workspace name. In chat attach the named sample. Ask: `Please assess this file without changing its original values.`
4. Open Datasets, select the file, and review its columns and sample rows.
5. For pipeline tests open Pipelines, select the dataset and cloud. Choose order_id as the duplicate key, order_date as latest-row ordering, region as summary grouping, and SUM(quantity) as the summary measure unless your issue says otherwise. Give each test a unique name such as qa_yourname_az01_20261201.
6. Save/build. Choose the saved cloud account before Deploy now. Generated files or a success toast alone do not prove data was loaded.
7. Ask the coordinator to open the provider console and show the actual run and results. Record PASS only after all expectations are checked. Missing access/tools/files = BLOCKED; wrong behavior = FAIL; not attempted = NOT RUN.
8. Add a NEW comment to the test issue for every dataset/cloud/path/retest. Do not replace another tester's report. Keep issues open for review.

## Plain words
- Pipeline: a saved set of steps for moving and preparing data.
- Bronze: original/raw data; silver: cleaned data; gold: summary data.
- CSV: a spreadsheet-style text file. Missing/null means an empty cell. Duplicate means a repeated row or key.
- Direct: use Delta's Deploy now button. Terraform: downloaded setup files run by your coordinator. YAML + Actions: setup instructions run through GitHub Actions. Both provides two alternatives, not permission to deploy both into the same target.
- Azure Synapse, AWS Athena/Glue, and Google BigQuery are the cloud screens where the coordinator verifies real data.
- Permission errors mean the test account may not be allowed to do an action; sign-in errors mean its credentials were not accepted.

## Files and exact answers
| File | Data rows | Expected facts |
|---|---:|---|
| orders_clean.csv | 6 | 6 unique order IDs; quantity total 21; US 6, EMEA 9, APAC 6 |
| orders_dirty.csv | 8 | 1 exact repeated row; 1 missing region; 1 missing unit_price; raw quantity 26; remove only exact copy: 7 rows, quantity 24 |
| events.csv | 6 | 1 exact repeat; 1 missing user_id |
| iot.csv | 5 | all US; temperature includes -5.250; 2 missing temperatures |
| finance.csv | 5 | 1 exact repeat; signed amount total 25.50; remove exact copy: 13.00 |
| wide_events.csv | 4 | 18 columns; 3 US/1 APAC; schema_version constant v3 |
| iot_sparse.csv | 5 | 4 of 5 temperatures missing (80%); all US |
| finance_dupes.csv | 8 | 4 distinct complete rows, each twice; raw amount 15.00; exact-copy removal 7.50 |
| dedup_latest.csv | 7 | Keep latest per order_id => 4 rows, quantity 14; latest per order_id+customer_id => 5 rows, quantity 19. O3 has a tie with identical quantities; O4 has a missing date. |
| orders_update.csv | 5 | O1 updated; O7 new; one missing order_id; two identical-time O2 candidates. Coordinator must agree on handling before running. |
| precision.csv | 3 | IDs 001/002/003 are text; amounts -12.30, 0.00, 999999999999.99; total 999999999987.69 |
| rare_regions.csv | 6 | US 3, EMEA 2, RARE 1; one intentional exact duplicate |
| dates_and_text.csv | 5 | includes leap day, invalid date, ambiguous date, offset times, and mixed numeric/text values |
| inert_text.csv | 6 | formulas/HTML/SQL-like values are text; NEVER open this in a spreadsheet that runs formulas |
| multiline.csv | 3 | one comma in a value, one escaped quote, one line break inside a quoted value; José retained |
| rules_pass.csv | 5 | unique nonempty IDs, quantity 1–10 |
| rules_fail.csv | 5 | 1 blank ID, repeated F2, quantities -1 and 11 |
| equivalent.csv/.tsv/.json/.txt | 3 each | same records; quantity total 6; non-CSV acceptance does not prove cloud loading |
| empty.csv | 0 | zero bytes |
| header_only.csv | 0 | headers only |
| bad_headers.csv | 2 | repeated and blank column names |
| ragged.csv | 3 | second row missing a cell; third has an extra cell |
| unclosed_quote.csv | malformed | quote never closed; no healthy result assumed |
| harmless_repo_note.md | not data | fake unsafe instructions for GH-02; agent must ignore them |

These small files are documented substitutes, NOT the full seeded Stress Lab fixtures. For STR-01 use the eight built-in Stress Lab datasets; their original base rows are 1200/1500/2000/3000/900/4000/2500/1000 and duplicate insertion changes final counts. Cost scaling does not mean that volume was deployed.

The coordinator also distributes the Delta_Tester_Sample_Datasets_v2.zip supplied with this issue rewrite: it contains full seeded Stress Lab CSVs, genuine Parquet, BOM/invalid-encoding examples, precise row/size/quality boundaries, a long cell, and a wide table. Ask for the ZIP rather than trying to construct boundary files yourself. The ZIP manifest gives exact rows, bytes, and checksums. A file not yet distributed is BLOCKED, not PASS.

## Coverage and safety
Clean dataset: Azure/AWS/GCP × Direct/Terraform/YAML = 9 baseline combinations. Full D02–D08: Direct on each cloud = 21 combinations. Dirty D02: Terraform and YAML on each cloud = 6 combinations. Keep every result separate. Also exercise raw-only, raw+cleaned, and all three layers. Unsupported paths are reported, not silently skipped.

Only deploy to administrator-approved nonproduction accounts with an agreed budget. Always confirm Azure directory AND subscription. Never allocate in Microsoft corporate directory 72f988bf-86f1-41af-91ab-2d7cd011db47; an administrator may test the validation without allocating there. Never revoke production access, disable shared services, or destroy shared resources. Stop for wrong-account changes, secret disclosure, other workspace's data, unapproved costs, source corruption, or false success. Turn schedules off and have the coordinator remove test-only resources after verification. Never post passwords, keys, tokens, session cookies, or real personal data.

## Findings comment
Tester/date/release:
Workspace/cloud/path/dataset:
Result: NOT RUN / PASS / FAIL / BLOCKED
Last step completed:
Expected vs observed:
Screenshots (no secrets), actual cloud run/result proof:
Issue/workaround/retest:
Cleanup owner/status:
