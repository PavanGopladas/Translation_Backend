# Background Translation Backend (LLM + Optional RAG)

Zero-dependency Node.js 24+ TypeScript backend that keeps AI provider API keys off the mobile device and performs low-latency contextual speech/text translation with optional glossary RAG.

## Environment Variables

Edit `backend/.env` (already created from `.env.example` and ignored by Git):

- `PORT` (default `8787`)
- `LLM_PROVIDER` (`gemini` or `openai`, default `gemini`)
- `GEMINI_API_KEY` (required when `LLM_PROVIDER=gemini`)
- `GEMINI_MODEL` (default `gemini-3.5-flash-lite`)
- `GEMINI_THINKING_BUDGET` (default `0` for lowest real-time latency)
- `OPENAI_API_KEY` (required when `LLM_PROVIDER=openai`)
- `OPENAI_MODEL` (default `gpt-4o-mini`)
- `APP_CLIENT_TOKEN` (optional Bearer token; when set, Android must send the matching token in Settings)
- `REQUEST_TIMEOUT_MS` (default `15000`)
- `RATE_LIMIT_RPM` (default `60`)
- `MAX_AUDIO_BYTES` (default `2097152`)

## Run Locally

```powershell
cd backend
$env:GEMINI_API_KEY="your-key-here"
npm start
```

## Run Tests

```powershell
cd backend
npm test
```
