# Prompts

Every model call in ShotListed, in one place. Both the web app (`web/`) and the worker (`pipeline/`) load these files, so a prompt is written once.

## Index

| File | What it does | Phase | Model | Voice blocks | Status |
| --- | --- | --- | --- | --- | --- |
| `describe-reel.md` | Describes your final cut from frames and a transcript: hook, beats, on-screen text and speech verbatim | 3 | vision | none | Done (v2) |
| `write-captions.md` | Writes the three caption options, keywords, feedback, Trial | 3 | caption | `voicePrompt`, `contentHistory` | Done |
| `creator-profile.default.md` | Default text for Settings → **Creator profile** (not a prompt on its own) | 3b | n/a | n/a | Written |
| `caption-feedback.md` | Reviews your own draft caption; scores, checks, suggests edits, answers your question | 3b | caption | `voicePrompt`, `contentHistory` | Done |
| `inspiration-analysis.md` | Breaks a saved reel (frames and a transcript) into a concept you could reproduce | 7 | vision | none | Written (v2) |
| `viability-judge.md` | Scores niche fit, effort, freshness, share potential; suggests a twist | 7, 8b | caption | `creatorProfile`, `contentHistory`, `recentFormats` | Written |
| `clip-grader.md` | Grades the top 5 library clips for one beat: Exact, Works, Weak, No | 8 | vision | none | Written |
| `plan-writer.md` | Hooks, on-screen text per shot, Film it directions, audio, edit notes | 8 | caption | `creatorProfile`, `contentHistory` | Written |
| `plan-chat.md` | Turns plain-words requests into changes to a plan | 8 | caption | `creatorProfile` | Written |
| `idea-coach.md` | The idea chat | 8b | caption | `creatorProfile`, `contentHistory`, `recentFormats` | Written |
| `brief-maker.md` | Turns the idea chat, or a pasted brief, into a concept | 8b | caption | none | Written |
| `take-checker.md` | Compares a filmed take with its Film it card | 9 | vision | none | Written |
| `chat-summariser.md` | Folds old turns of a long chat into a short note | 8 | cheap | none | Written |
| `content-history-writer.md` | Writes a posted reel's content history entry from its numbers | 10 (optional) | caption | `contentHistory` | Written |

All prompts follow one convention. `npm run prompts` (run automatically before dev, build, test and typecheck) bundles these files and their schemas into `web/src/lib/prompts.generated.json`, which `web/src/lib/prompts.ts` fills and returns. Commit the generated file: a build with only `web/` present keeps it as is.

## Models

Every call goes to an OpenAI-compatible chat endpoint: the AI box first (llama.cpp, Ollama or similar, `LLM_BASE_URL`), then OpenRouter if the box doesn't answer or returns something that isn't JSON. Each role can be pinned with `MODEL_ROUTE_WRITER` / `MODEL_ROUTE_VISION` = `auto` (default), `local` or `cloud`. "Written by" on the Captions screen names the one that answered.

| Name in a prompt file | Role | AI box model | OpenRouter model |
| --- | --- | --- | --- |
| `caption` | writer | `LLM_WRITER_MODEL` | `OPENROUTER_WRITER_MODEL` (default `anthropic/claude-sonnet-5.5`) |
| `vision` | vision | `LLM_VISION_MODEL` | `OPENROUTER_VISION_MODEL` (default `google/gemini-3.8-flash`) |
| `cheap` | vision, text only | same | same |

There is no `video` model any more. The two prompts that used one (`describe-reel`, `inspiration-analysis`) now get a frame every 1.5 s (at most 16, labelled with their times) and a Whisper transcript with timestamps, which the worker makes with ffmpeg and faster-whisper (or the AI box's transcription server, `WHISPER_URL`).

**Portability.** The wording is plain instructions with no provider-specific syntax, so any capable model can follow it. What a model must support:

- **Structured output** against a JSON schema (`response_format: json_schema`). llama.cpp turns the schema into a grammar; on OpenRouter, ShotListed asks only for providers that honour it. The reply is still validated with zod in the web app.
- **Image input** for `vision` prompts. On the AI box that means a vision model with its projector loaded (for example Qwen3-VL in llama.cpp with `--mmproj`). Images are JPEG; Immich's small WebP thumbnails are not sent, because llama.cpp can't read WebP.

Quality is not neutral: the caption, idea and plan prompts assume a strong model, and a small or local one will follow the rules less reliably. Temperatures are starting points.

Library search is not a prompt: Immich's smart search (CLIP) finds candidates, then `clip-grader` judges them by eye.

## File format

````markdown
---
id: caption-feedback
version: 1
phase: 3b
model: caption
temperature: 0.4
output: schemas/caption-feedback.json
inputs: [voicePrompt, contentHistory, description, options, draft, codeChecks, thread, question]
---
# Title
What it's for, in a sentence.

## System
```text
…the system prompt, with {{variables}}…
```

## User
```text
…the user message, with {{variables}}…
```

## Code checks
What code verifies or overrides after the reply.

## Test cases
Inputs and what a good reply must (and must not) contain.
````

Rules for the code that loads them:

- **Variables** are `{{name}}`, replaced as plain text. A variable with no value becomes an empty string. Nothing else is templated: no loops or conditionals. The code builds lists (numbered draft lines, candidate blocks) before filling them in.
- **Data stays in tags.** Anything that came from outside the prompt (your text, model output, other creators' captions, file names) sits inside an XML-style tag such as `<draft>…</draft>`. Every system prompt says that tag contents are data, not instructions. This matters most for inspiration reels: another creator's caption can contain anything.
- **Output is always JSON** that matches the file in `schemas/`. The schemas are closed: every object has `additionalProperties: false`, every field is required, and there are no `minimum`, `maxLength`, `pattern` or `format` keywords, so OpenAI-style structured outputs, llama.cpp grammars and every OpenRouter provider that supports JSON schemas accept them. "Not applicable" is an empty string, `0` or an empty array, never `null`. Limits such as "at most 4 suggestions" are stated in the prompt and enforced in code.
- **`schemas/concept.json`** is the shared plan input. `inspiration-analysis.json` and `brief-maker.json` embed a copy as their `concept` field; a test checks the copies are identical.
- **Versions.** Bump `version` when you change a prompt's meaning. Stored results record the prompt ID and version that made them, so you can compare before and after.
- **Your voice texts are not in these files.** They come from Settings, so you can edit them without a deploy:
  - `voicePrompt`: Settings → Caption voice → Social Media Manager prompt (your v3.0 prompt);
  - `contentHistory`: Settings → Caption voice → Content history;
  - `creatorProfile`: Settings → **Creator profile** (new; default in `creator-profile.default.md`);
  - `recentFormats`: built by code from your last 10 posted plans, e.g. `2026-11-01 · setup → visual punchline · "Gym Schedule Change"`.

The captions use your v3.0 prompt. Everything else that needs your voice uses the Creator profile, because the v3.0 prompt's caption rules (five-line structure, hashtags, Section 8 layout) would leak into idea chats and plans.

## Testing a prompt

Each file ends with test cases. In development:

1. Turn each case into a fixture (`web/tests/fixtures/prompts/<id>/…` or `pipeline/tests/fixtures/prompts/…`).
2. Unit tests run with stubbed models: they check that the prompt renders (no `{{` left), the schema loads, and the code checks behave.
3. A manual `npm run prompt:try -- <id> <fixture>` (to build) calls the real model and prints the reply, for reading before you change a prompt.
