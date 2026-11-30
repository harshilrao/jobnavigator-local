# Remote JobNavigator Repo Analysis

## Source: https://github.com/vesaias/JobNavigator.git

### Architecture Overview
- **Backend**: Python 3.11+, FastAPI, SQLAlchemy, PostgreSQL
- **Frontend**: React + Vite + TypeScript (similar to local)
- **AI**: Multi-provider LLM client (Claude API, Ollama, OpenAI, OpenRouter, Codex CLI, Claude Code, LM Studio)
- **Scraping**: JobSpy via Python worker + Node bridge
- **PDF**: Playwright with warm browser singleton
- **Templates**: Jinja2 with base64-embedded fonts, filesystem-discovered

---

## Resume Tailoring (`/resumes/tailor`)

### Flow
1. **POST /resumes/tailor** → returns `run_id` (202)
2. Background worker (`_tailor_impl`) runs with semaphore gate (`tailoring_max_concurrent`)
3. **Phase 1**: Read base resume + job + prompt → close DB session
4. **Phase 1b**: Resolve JD (job.description → live fetch → cached_page_text)
5. **Phase 2**: LLM call with structured prompt
6. **Phase 3**: Persist tailored copy as new `Resume` row (`is_base=False`, `parent_id`=base)
7. **Optional**: Chain scoring job (`analyze_job`) with depth from `tailor_auto_quick_score` setting

### Key Features
- **Persona as base**: `base_resume_id="persona"` uses `Persona.resume_content`
- **Configurable prompts**: `cv_tailor_prompt` setting, `persona_tailor_prompt` for persona base
- **Two-attempt JSON parsing**: Retries with `_JSON_ONLY_NUDGE` on failure
- **Suggested bullets**: LLM returns `suggested_bullets` per role for user review
- **Experience merge**: Persona experience merged into base via `_merge_persona_experience` (company + title-root matching, bullet dedup via Jaccard)
- **Prompt fence**: JD wrapped with `fence(jd_text[:6000], "JOB POSTING")`
- **Scope key**: `f"{base_resume_id}:{job_id or 'freeform'}"` prevents duplicate runs

### LLM Prompt Structure
```
System: "You are an expert resume tailor. Rewrite the resume to align with the job description using the JD's exact vocabulary. Do NOT invent experience, skills, or facts not present in the original resume. Only reformulate, reframe, and reorder existing content. If something is missing, map to the closest truthful concept."

User: {resume_json} + {job_description} (fenced)
```

### Output Schema
```json
{
  "summary": "string",
  "experience": [{"bullets": [], "suggested_bullets": [], "description": ""}],
  "skills": {}
}
```

---

## Cover Letter Generation (`/cover-letters/generate`)

### Flow
1. **POST /cover-letters/generate** → returns `run_id` (202)
2. Background worker (`_generate_impl`) runs with same semaphore as tailoring
3. **Phase 1**: Read resume/job/prompt/voice → close DB session
4. **Phase 1b**: Resolve JD (same as tailoring)
5. **Phase 2**: LLM call with **prompt caching** (Claude API)
   - **Cached prefix**: resume + preferences + schema (stable per resume)
   - **Suffix**: JD + voice_instruction + length_instruction
6. **Phase 3**: Persist as `CoverLetter` row

### Key Features
- **Voice presets**: Configurable via `cover_letter_voice_presets` setting (array of `{id, instruction}`)
- **Default voice**: `cover_letter_default_voice` setting
- **Length options**: concise (~200 words), standard (~300), detailed (~400)
- **Persona as base**: `resume_id="persona"` uses `Persona.resume_content`
- **Prompt template**: `cover_letter_prompt` setting with `{voice_instruction}`, `{length_instruction}`, `{job_description}` placeholders
- **Structured output**: `{greeting, body_paragraphs[], closing, signature}`
- **Templates**: Jinja2 (`template.html.j2`) with base64 fonts, `bold` filter for `**text**`
- **PDF export**: Playwright, zero margins, Google Fonts only, tracer link rewriting

### Voice Resolution
```python
def resolve_voice_instruction(db, voice_id):
    presets = json.loads(get_setting(db, "cover_letter_voice_presets"))
    # 1. Explicit voice_id → preset
    # 2. cover_letter_default_voice setting
    # 3. First preset
    # 4. Fallback: "Professional, concise, concrete. No corporate filler."
```

### Cover Letter JSON Data Structure
```json
{
  "header": {"name": "", "contact_items": []},
  "recipient": {"company": "", "manager": "", "address": ""},
  "date": "December 15, 2024",
  "greeting": "Dear Hiring Team,",
  "body_paragraphs": ["...", "..."],
  "closing": "Sincerely,",
  "signature": "Candidate Name"
}
```

---

## Shared Infrastructure

### Background Job System (`job_monitor.py`)
- `launch_background(job_type, func, trigger, scope_key, target_job_id, meta, func_kwargs)`
- Semaphore gates: `tailoring` (shared by resume tailor + cover letter + scoring)
- In-flight tracking via `/monitor/active` and `/monitor/in-flight`
- Deduplication via `scope_key` (e.g., `cl:resume_id:job_id` or `cl:cover_letter_id`)

### LLM Client (`llm_client.py`)
- **Multi-provider**: `claude_api`, `claude_code`, `codex_cli`, `openai`, `openrouter`, `opencode_go`, `lmstudio`, `ollama`
- **Per-feature config**: `cv_tailor`, `cover_letter`, `email`, `autofill`, `pdf` each have own provider/model/effort settings
- **Prompt caching**: Only `claude_api` supports `cached_prefix` (ephemeral cache_control)
- **Reasoning effort**: Per-provider values, headroom for reasoning models
- **Automatic fallback**: Primary → fallback provider with retries

### JSON Parsing (`model_json.py`)
- `first_json_object()`: Finds first balanced `{...}` (string/escape aware)
- `parse_model_json()`: Tries first object, then whole reply
- `require_model_json()`: Raises `ModelReplyError` with user-friendly message

### Settings System
- Per-account key-value store in `settings` table
- Owner-only settings (LLM config, tracer links)
- Feature-specific keys: `{feature}_llm_provider`, `{feature}_llm_model`, `{feature}_llm_effort`

### Persona System
- Singleton `Persona` per account
- `resume_content`: Full canonical resume JSON (used as base for tailoring/letters)
- `preferences`: User's "why this role/company" beats (used in cover letter prompt)

### Templates
- **Resume**: `backend/resume_templates/{name}/template.html.j2` + `meta.json` + `fonts/`
- **Cover Letter**: `backend/cover_letter_templates/{name}/template.html.j2` + `meta.json` + `fonts/`
- Auto-discovered via `template_paths()` (validates folder structure, blocks symlinks)
- Fonts base64-embedded in HTML for Playwright (file:// blocked)

### PDF Export (`_render_pdf`)
- Warm Playwright browser singleton (`_get_browser()`)
- JavaScript disabled, network restricted to `fonts.googleapis.com` + `fonts.gstatic.com`
- Zero margins, `print_background=True`
- Footer support via `footer_template` (opt-in per resume)
- Tracer link rewriting: contact URLs → `/cv/{token}` redirects with click tracking

### Tracer Links
- `TracerLink` model: `token`, `destination_url`, `source_label`, `resume_id` OR `cover_letter_id`
- Deterministic tokens: `{job_short_id}{label_stub}` for job-linked docs
- Shared tokens: Resume + Cover Letter for same job share token
- Click tracking via `TracerClickEvent` (bot filtering)

---

## Database Models (Key Fields)

### Resume
- `id`, `name`, `is_base`, `parent_id`, `job_id`, `template`, `page_format`, `json_data`
- `created_at`, `updated_at`

### CoverLetter
- `id`, `name`, `job_id`, `resume_id`, `from_persona`, `template`, `page_format`, `json_data`
- `voice`, `length`, `created_at`, `updated_at`

### Job
- `id`, `title`, `company`, `description`, `cached_page_text`, `url`, `short_id`, `status`
- `cv_scores` (dict: resume_name → score), `scoring_report`, `best_cv`, `best_cv_score`

### Persona
- `resume_content` (dict), `preferences` (dict)

### Settings
- `key`, `value`, `account_id` (NULL = global default)

### TracerLink / TracerClickEvent
- Click tracking with bot detection

---

## API Endpoints Summary

### Resumes
- `GET /resumes` - list with filters
- `GET /resumes/shelf` - assembled shelf (bases + copies grouped)
- `POST /resumes` - create
- `POST /resumes/copy` - copy base for job (no LLM)
- `POST /resumes/tailor` - background tailor (202)
- `GET /resumes/{id}` - get with json_data
- `PATCH /resumes/{id}` - update
- `DELETE /resumes/{id}` - delete + cascade children
- `GET /resumes/{id}/preview` - HTML preview
- `GET /resumes/{id}/pdf` - PDF export
- `GET /resumes/{id}/docx` - Word export
- `POST /resumes/import-pdf` - PDF → structured JSON via LLM
- `POST /resumes/{id}/score-check` - background score against job

### Cover Letters
- `GET /cover-letters` - list with context
- `POST /cover-letters` - create
- `GET /cover-letters/{id}` - get with json_data
- `PATCH /cover-letters/{id}` - update (including re-pair job/resume)
- `DELETE /cover-letters/{id}` - delete (preserves shared tracer links)
- `GET /cover-letters/{id}/pdf` - PDF export
- `POST /cover-letters/generate` - background generate (202)
- `GET /cover-letters/templates` - list discovered templates

### Templates (both)
- `GET /resumes/templates` / `GET /cover-letters/templates`

---

## Implementation Gaps for Local Project

| Category | Missing in Local |
|----------|------------------|
| Background Jobs | `job_monitor` system, semaphores, in-flight tracking |
| Settings | Per-account key-value store, feature-specific LLM config |
| Persona | Singleton model with `resume_content` + `preferences` |
| Resume Model | Persistent `Resume` entity (not `GeneratedDocument`), `is_base`, `parent_id`, `suggested_bullets` |
| CoverLetter Model | Persistent entity with `voice`, `length`, `from_persona` |
| Prompts | Configurable `cv_tailor_prompt`, `cover_letter_prompt`, `persona_tailor_prompt` |
| Voice Presets | `cover_letter_voice_presets`, `cover_letter_default_voice` |
| Templates | Filesystem Jinja2 discovery, font embedding, `bold` filter |
| PDF Export | Playwright singleton, zero margins, footer, tracer rewriting |
| Prompt Caching | Claude API `cached_prefix` for cover letters |
| Scoring Chain | Auto-score after tailor |
| JSON Parsing | Tolerant `first_json_object` |
| Tracer Links | Click tracking with deterministic tokens |
| Experience Merge | Persona → base resume bullet merging |

---

## Priority Implementation Order

1. **Settings system** - Foundation for configurable prompts/LLM
2. **Background job monitor** - Required for async tailor/generate
3. **Persona model** - Base for persona-as-resume
4. **Resume/CoverLetter models** - Replace GeneratedDocument with persistent entities
4. **LLM client enhancements** - Prompt caching, multi-provider config
5. **Resume tailoring** - Background, suggested_bullets, experience merge
6. **Cover letter generation** - Background, voice presets, prompt caching
7. **Templates** - Jinja2 + font embedding
8. **PDF Export** - Playwright singleton, tracer links
9. **Scoring chain** - Post-tailor scoring