# Providers docker-agent can run, and how Docker Agent sets them up

Roadmap 0.8 milestone 23, step 1. One row per entry of the pinned docker-agent's catalog
(`pkg/model/provider/catalog/providers.json` at v1.168.1, generated into
`src/runtime/providers.generated.ts`) and per extra route Docker Agent offers. The gallery text (name,
group, description, key page, docs page) is in `src/runtime/provider-info.ts`; a unit test fails
when the catalog gains an entry without info.

Marks, as in `docs/DOCKER-AGENT-FACTS.md`: **[source]** read in the pinned source or its
`docs/providers/<name>/index.md`; **[run]** checked with the real runtime and a fake server or a
missing cloud login (`test/integration/provider-setup.test.ts`). No real key of any provider was
used; descriptions and key pages come from the upstream docs pages (Anthropic's key page from the
user's own `dwork` project).

Columns: **Sign-in** is what the user gives Docker Agent. **Values** are plain fields stored in
`settings.json` and written into a `config.yaml` provider block. **Models** says how Docker Agent lists
them (`docker-agent-desktop-bridge list-models`). **Before** is what Docker Agent 0.7.x offered. **Now** is the gallery's
setup kind.

| Catalog name | Shown as | Sign-in | Key variable | Values | Models | Before | Now |
|---|---|---|---|---|---|---|---|
| `anthropic` | Anthropic | key | `ANTHROPIC_API_KEY` | — | Anthropic list API | key, drop-down | gallery: key [source] |
| `openai` | OpenAI | key | `OPENAI_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `chatgpt` | ChatGPT | sign-in | `CHATGPT_OAUTH_TOKEN` (not used by Docker Agent) | — | the account's own list (0.7.2) | sign-in (0.7.1) | gallery: sign-in [source] |
| `github-copilot` | GitHub Copilot | key | `GITHUB_TOKEN`, `GH_TOKEN` | — | catalog only | key, drop-down | gallery: key [source] |
| `google` | Google Gemini | key | `GOOGLE_API_KEY`, `GEMINI_API_KEY` | — | Gemini list API | key, drop-down | gallery: key [source] |
| `mistral` | Mistral AI | key | `MISTRAL_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `openrouter` | OpenRouter | key | `OPENROUTER_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `api-route` | API Route | key | `API_ROUTE_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `lunaroute` | Lunaroute | key | `LUNAROUTE_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `orcarouter` | OrcaRouter | key | `ORCAROUTER_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `atlascloud` | Atlas Cloud | key | `ATLASCLOUD_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `popnow` | PopNow | key | `POPNOW_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `opper` | Opper | key | `OPPER_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `runcrate` | Runcrate | key | `RUNCRATE_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `cloudgpu` | CloudGPU | key | `CLOUDGPU_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `obscurify` | Obscurify.ai | key | `OBSCURIFY_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `hopbase` | HopBase | key | `HOPBASE_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `straitly` | Straitly | key | `STRAITLY_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `morse` | Morse | key | `MORSE_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `baseten` | Baseten | key | `BASETEN_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `ovhcloud` | OVHcloud AI Endpoints | key | `OVH_AI_ENDPOINTS_ACCESS_TOKEN` | — | GET /models | key, drop-down | gallery: key [source] |
| `daoxe` | DaoXE | key | `DAOXE_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `groq` | Groq | key | `GROQ_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `fireworks-ai` | Fireworks AI | key | `FIREWORKS_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `deepseek` | DeepSeek | key | `DEEPSEEK_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `cerebras` | Cerebras | key | `CEREBRAS_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `togetherai` | Together AI | key | `TOGETHER_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `huggingface` | Hugging Face | key | `HF_TOKEN` | — | GET /models | key, drop-down | gallery: key [source] |
| `moonshotai` | Moonshot AI | key | `MOONSHOT_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `vercel` | Vercel AI Gateway | key | `AI_GATEWAY_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `amazon-bedrock` | Amazon Bedrock | key or cloud login | `AWS_BEARER_TOKEN_BEDROCK` | region, profile | catalog only | key, drop-down | gallery: form with values [run] |
| `opencode` | OpenCode Zen | key | `OPENCODE_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `opencode-go` | OpenCode Go | key | `OPENCODE_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `azure` | Azure OpenAI | key + values | `AZURE_API_KEY` | baseUrl, apiVersion | catalog only | not offered | gallery: form with values [run] |
| `cloudflare-ai-gateway` | Cloudflare AI Gateway | key + values | `CLOUDFLARE_API_TOKEN` | accountId, gatewayId | catalog only | not offered | gallery: form with values [source] |
| `cloudflare-workers-ai` | Cloudflare Workers AI | key + values | `CLOUDFLARE_API_TOKEN` | accountId | catalog only | not offered | gallery: form with values [run] |
| `minimax` | MiniMax | key | `MINIMAX_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `nebius` | Nebius Token Factory | key | `NEBIUS_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `nvidia` | NVIDIA NIM | key | `NVIDIA_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `ollama` | Ollama | none | — | baseUrl | GET /models | not offered | gallery: local [run] |
| `requesty` | Requesty | key | `REQUESTY_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `xai` | xAI | key | `XAI_API_KEY` | — | GET /models | key, drop-down | gallery: key [source] |
| `dmr` | Docker Model Runner | none | — | — | catalog only | not offered | gallery: local [source] |
| `vertex` (route on `google`) | Google Vertex AI | cloud login | — | project, location | catalog only | not offered | gallery [run] |
| `lmstudio` (route, custom endpoint http://localhost:1234/v1) | LM Studio | none | — | address | GET /models | Custom endpoint only | gallery [source] |
| `vllm` (route, custom endpoint http://localhost:8000/v1) | vLLM | none | — | address | GET /models | Custom endpoint only | gallery [source] |
| `localai` (route, custom endpoint http://localhost:8080/v1) | LocalAI | none | — | address | GET /models | Custom endpoint only | gallery [source] |

## How the values reach docker-agent

- A catalog provider with values gets a block named after it in `config.yaml`, with
  `provider: <name>`, so the catalog's behaviour (headers, query parameters, merged system
  messages) stays: `applyProviderDefaults` in `pkg/model/provider/defaults.go` takes a custom
  provider of the model's name first and sets `Provider` from it **[source]**.
- Azure: `base_url`, `token_key: AZURE_API_KEY`, `provider_opts.api_version`, which the catalog's
  `query_params` turns into `?api-version=` **[run]**. The key is sent as `Authorization: Bearer`
  **[run]**.
- Cloudflare: the catalog's `${CLOUDFLARE_ACCOUNT_ID}` / `${CLOUDFLARE_GATEWAY_ID}` template is
  filled in by Docker Agent and written as `base_url`, so no account id has to be in the environment
  **[run]** (Workers AI; the gateway shape is the same template, **[source]**).
- Bedrock: `provider_opts.region` and `profile`; with a Bedrock API key also `token_key:
  AWS_BEARER_TOKEN_BEDROCK`. Without a key docker-agent uses the AWS credential chain; a missing
  profile fails the run with "failed to get shared config profile, <name>" **[run]**.
- Vertex AI (`vertex`): a block with `provider: google` and `provider_opts.project` and
  `location` makes the Google client use Vertex with Application Default Credentials
  (`pkg/model/provider/gemini/client.go`) **[source]**; without them the run fails with "failed
  to find default credentials" **[run]**.
- Ollama: no block at `http://localhost:11434/v1`; another address is a block with `base_url`,
  and without `token_key` no key is sent **[run]**.
- Docker Model Runner: no block; docker-agent finds the runner through Docker's context
  (upstream `docs/providers/dmr`) **[source]**. Docker Agent only probes `localhost:12434/engines/v1` to say
  whether it answers.
- LM Studio, vLLM, LocalAI: custom endpoints with their usual address (1234, 8000, 8080), as
  before **[source]**.

## Still out

Claude subscription (the harness runs with `--dangerously-skip-permissions`, against rule 9),
Nativ and Rapid-MLX (Apple Silicon only; macOS is out of scope), an authenticated Cloudflare AI
Gateway (needs the `cf-aig-authorization` header, which the alias does not send, upstream
`docs/providers/cloudflare-ai-gateway`), and Bedrock role assumption (`role_arn`), which the form
does not offer.
