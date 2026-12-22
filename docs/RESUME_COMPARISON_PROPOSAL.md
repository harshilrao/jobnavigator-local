# Application Autopilot with a reference resume

**Proposal for JobNavigator** · The user chooses a posting and a base resume once. The agent writes a separate example, compares it to the applicant’s actual history and proposes improvements to a copy of the base. The upload stays unchanged. Only the reviewed application draft can feed the cover letter and export.

## Two agents, one worker

Use the current local Ollama model twice, with separate contexts. The writer explores how a strong applicant might describe the role. A second agent reviews each claim independently. The existing TypeScript worker controls what enters the application, computes scores and saves progress. Both roles can run sequentially on the same computer.

```mermaid
flowchart TD
  J["Selected job and base resume"] --> R["Read posting and freeze source version"]
  R --> B["Original text, parsed resume and role IDs"]
  R --> K["Required, core and preferred keyword groups"]
  B -->|"Exact role titles and IDs only"| W["Writer creates an illustrative resume"]
  K --> W
  W -->|"Proposed bullets, split into claims"| C["Reviewer compares claims by role"]
  B -->|"Full source and prior confirmations"| C
  C -->|"Same facts, clearer wording"| M["Merge into a copy of the base"]
  C -->|"New experience or unclear attribution"| Q["One grouped question for the applicant"]
  C -->|"Contradiction or duplicate"| X["Exclude the claim"]
  Q -->|"Selected skills and accepted wording"| M
  Q -->|"Skip"| X
  M --> V["Validate changes and recalculate both measures"]
  V -->|"Uncovered facts still available"| T["One focused revision"]
  T --> C
  V -->|"Target reached or no useful change"| F["Review final resume and matching cover letter"]
  F --> A["Approve, export and open existing handoff"]
```

### When to ask for the resume

If a base is already selected in Jobs, reuse it. If none is available, ask once to upload or choose one before the writer starts. Job analysis can run while the applicant chooses. An exact previous job title must come from the base. If the user prefers to see an example first, ask for titles alone, then map each proposed section to a real role after upload. Regenerate any section whose title or role does not match.

Keep each role’s original title, including unusual wording. Never rename a previous job to the posting title. Two roles with identical titles have different IDs. The writer gets the title and ID for each role, the job requirements and optional project names. Contact information, employers, dates and education stay in the base. The writer may propose experience missing from the upload. Its example is always marked **Illustrative** and stays outside the exportable document collection.

## How a bullet earns a place

The reviewer receives the source, proposed text and the job requirements in a fresh model call. Split a bullet into atomic claims. Judge each separately against the source role and any applicant-confirmed additions. The proposal itself can never support another claim.

| Reviewer finding | Worker action | Salesforce example |
| --- | --- | --- |
| Equivalent wording with a matching source passage | Verify the passage and role, then allow a clearer rewrite | Expand LWC to Lightning Web Components |
| Present in another role, a heading or the skills list | Preserve the original scope or ask where it was used | A Cloud & DevOps heading cannot establish a deployment task at Conga |
| New work or skill | Offer individual checkboxes, a destination and an editable sentence. Supporting notes are optional | Salesforce APIs and Web Services leaves REST and SOAP open |
| Stronger responsibility, number, employer, date or credential | Remove unsupported details. Resolve conflicting history in the base separately | Using Apex does not establish team leadership or a 30% improvement |
| Repeated or irrelevant point | Drop it | Keep one engineering degree and distinct postgraduate certificates |

**Example** · A writer proposes “Led a Salesforce Flow rollout using REST and SOAP APIs, reducing processing time by 30%.” The reviewer separates leadership, Flow, REST, SOAP and the metric. If the applicant confirms only Flow and REST for the Salesforce Developer role, a possible sentence is “Worked with Salesforce Flow and REST APIs.” Nothing about leadership, SOAP, the rollout or the percentage carries over. The applicant sees the exact wording and can edit, skip or undo it.

## What 80% means

Freeze the same requirement groups for every comparison. The proposed primary target is **at least 80% of distinct required and core groups supported in the actual draft**. Each group counts once. A matched alternative satisfies one group. Preferred skills are reported separately. The numerator includes only terms in the draft supported by the base or confirmed by the applicant. A summary mention alone cannot establish role-specific experience. A mandatory missing skill remains visible even above the threshold.

Keep the existing weighted match alongside coverage. It gives different credit for skills, experience, summary and preferred terms. Report eligibility separately, including years of experience or authorization. Neither metric should imply a hiring decision.

| Illustrative Salesforce work entry | Supported groups | Coverage | Existing weighted match |
| --- | ---: | ---: | ---: |
| Current draft | 4 of 8 | 50% | 67% |
| Add Flow and REST | 6 of 8 | 75% | 83% |
| Add Flow, REST and SOAP API | 7 of 8 | 87.5% | 87% |
| Add all four gaps including DevOps | 8 of 8 | 100% | 91% |

The match figures use a local reconstruction of the posted example with the existing scoring functions. Each addition is hypothetical and assumes confirmation for the selected work entry. The first count covers Apex, Lightning Web Components, Salesforce and SOQL. Seven of eight is the smallest whole-group count that reaches 80%.

Stop once coverage meets the target and all available mandatory claims have been addressed, or earlier when the remaining gaps require new facts. Allow one additional writer pass for supported gaps missed during the first pass. Keep the strongest version that preserves the source and user edits. Never ask repeatedly about a skipped claim. A valid draft below target can proceed with the gaps visible.

## Integration plan

1. **Extract and draft.** Extend [the application worker](../apps/api/src/modules/applications/run.worker.ts) after its posting and source checks. Freeze the current scoring version, role IDs and keyword groups. Save a private reference draft on [ApplicationRun](../apps/api/src/modules/applications/run.model.ts). Keep the current optimizer available as a fallback when the writer is unavailable.
2. **Compare and watch.** Add an independent comparison call that returns a role ID, individual claim, proposed text, linked keyword groups, source location and decision. Require a verified source span and equivalent meaning for an automatic rewrite. A quote alone is insufficient. Send uncertain claims to the applicant. Run deterministic checks for duplicates, title and date changes, unsupported numbers and lost content every time a draft changes.
3. **Confirm and merge.** Reuse [the keyword controls](../apps/web/src/components/ApplicationKeywords.tsx) and [the addition service](../apps/api/src/modules/applications/run.keywords.ts). Show the smallest useful set of candidate additions in one place, with no preselected claims. Save the exact accepted sentence and role, confirmation time and revision. Keep declined proposals out of the final resume, cover letter and answers.
4. **Review and export.** Calculate coverage from the merged draft with [the existing keyword groups](../packages/shared/src/resumeMatch.ts). Generate the letter from the merged revision only. Preserve the current approval, export and application handoff. A changed source or posting invalidates dependent comparisons. A change to an answer alone leaves document work intact.

The initial release needs no additional model server, queue or database migration. Use optional fields for reference content, claim decisions, coverage and pass count. Reuse owner checks, leases, revision checks and retry limits. Keep old runs readable. If the comparison fails, retain the base draft and allow manual keyword review.

### Acceptance checks

- A user who already picked a resume sees no second upload prompt. Both previous titles are preserved exactly.
- A reference-only skill never changes a score. An approved addition updates only its chosen role and the draft. Undo restores the previous score.
- Identical job titles at different employers stay distinct. A supported technology cannot move between employers automatically.
- Selecting Flow and REST leaves SOAP and unconfirmed metrics out of every downstream artifact.
- A stalled run below target remains usable. A restarted worker reuses completed comparisons and never appends the same sentence twice.
- A new posting or source version cannot inherit stale approval. The original document is unchanged after export.
