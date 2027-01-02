/**
 * Third-party gateways that llmwiki can send chat and tool calls to.
 *
 * One entry per gateway. Adding a gateway means adding its entry here, its own
 * page under configuration/gateways/, one line in docs.json, and one line in
 * the plain list on configuration/gateways.mdx. That list is Markdown because
 * the page's Markdown export, which agents and search read, does not run
 * components.
 *
 * `vendorSays` is the vendor's own statement about routing or retention, in
 * short form, condensed from the warning on the gateway's page. It is not a guarantee that llmwiki verified.
 */
export const GATEWAYS = [
  {
    id: "atlara",
    name: "Atlara",
    keyVar: "ATLARA_API_KEY",
    defaultModel: "DeepSeek-V4.1-Flash",
    embeddings: false,
    caution: "Unless you turn it off, a request may be served by another participant's device.",
    vendorSays: "Atlara's terms say requests can run on its shared compute network unless you turn that off per organization or per API key.",
  },
  {
    id: "atlascloud",
    name: "Atlas Cloud",
    keyVar: "ATLASCLOUD_API_KEY",
    defaultModel: "qwen/qwen3.5-35b-a3b",
    embeddings: false,
    vendorSays: "Atlas Cloud says it may keep customer content for up to seven days on standard services, and offers zero retention to eligible enterprise customers. Upstream providers' own practices may also apply.",
  },
  {
    id: "hopscotch",
    name: "Hopscotch",
    keyVar: "HOPSCOTCH_API_KEY",
    defaultModel: "z-ai/glm-5.3",
    embeddings: false,
    vendorSays: "Hopscotch says it records request metadata, not content, except prompts it refuses under its abuse rules, which it keeps encrypted for a year. Requiring zero retention from upstream providers \"is off until set\", and Hopscotch calls it \"a record we keep, not a test we run\".",
  },
  {
    id: "kunavo",
    name: "Kunavo",
    keyVar: "KUNAVO_API_KEY",
    defaultModel: "claude-haiku-4-5",
    embeddings: false,
    vendorSays: "Kunavo's draft privacy policy (effective 10 December 2026) says it keeps prompts and outputs for up to 180 days. Requests can pass through up to three unnamed upstream channels.",
  },
  {
    id: "morse",
    name: "Morse",
    keyVar: "MORSE_API_KEY",
    defaultModel: "z-ai/glm-5.3-flash-uncensored",
    embeddings: false,
    caution: "The default model is an uncensored variant.",
    vendorSays: "Morse says its private tier's provider keeps nothing, and calls that \"a promise, not a proof\".",
  },
  {
    id: "nodecode",
    name: "Nodecode",
    keyVar: "NODECODE_API_KEY",
    defaultModel: "nodecode-cyber-v1",
    embeddings: false,
    caution: "The default model is an abliterated DeepSeek derivative that DeepSeek did not release.",
    vendorSays: "Nodecode says it runs in the EU with memory-only zero data retention.",
  },
  {
    id: "orcarouter",
    name: "OrcaRouter",
    keyVar: "ORCAROUTER_API_KEY",
    defaultModel: "openai/gpt-4o-mini",
    embeddings: true,
    vendorSays: "OrcaRouter says requests may go through a reseller channel unless its enterprise \"First-party only\" policy is on.",
  },
  {
    id: "runcrate",
    name: "Runcrate",
    keyVar: "RUNCRATE_API_KEY",
    defaultModel: "Qwen/Qwen3-235B-A22B-Instruct-2507",
    embeddings: false,
    vendorSays: "Runcrate says third-party providers chosen per request serve each call, with no upstream zero-retention, no-training or regional guarantee.",
  },
  {
    id: "sidehop",
    name: "Sidehop",
    keyVar: "SIDEHOP_API_KEY",
    defaultModel: "glm-5.3",
    embeddings: false,
    vendorSays: "Sidehop says it normally discards content after serving it, with some exceptions. With zero retention on for a key, it uses only upstreams that committed not to keep prompts, but the option is not available for every model.",
  },
  {
    id: "straitly",
    name: "Straitly",
    keyVar: "STRAITLY_API_KEY",
    defaultModel: "deepseek/deepseek-v4-1-flash-1017",
    embeddings: false,
    vendorSays: "Straitly says it discards prompts and completions after delivery, and keeps billing metadata, refusal reasons and provider errors, which can quote parts of a request. It does not say who runs the default model or how long that company keeps content.",
  },
  {
    id: "trustedrouter",
    name: "TrustedRouter",
    keyVar: "TRUSTEDROUTER_API_KEY",
    defaultModel: "cerebras/gpt-oss-120b",
    embeddings: false,
    vendorSays: "TrustedRouter says ordinary inference keeps no prompts or outputs. Upstream retention depends on the route, and llmwiki does not ask for zero retention unless you set it. On 27 December 2026 every route for the default model was marked zero retention.",
  },
  {
    id: "xindu",
    name: "Xindu",
    keyVar: "XINDU_API_KEY",
    defaultModel: "gpt-6.3-astra",
    embeddings: false,
    vendorSays: "Xindu says it stores full conversations for three days by default. The period can vary. Its notice does not specify retention by the upstream provider.",
  },
]

/** Drop-down that shows one gateway's key facts and links to its page. */
export const GatewayPicker = ({ gateways }) => {
  const [selectedId, setSelectedId] = useState(gateways[0].id)
  const gateway = gateways.find((entry) => entry.id === selectedId)
  // Gateways that serve no embeddings fail the compile preflight unless refreshes are off.
  const setupCommands = [
    `export LLMWIKI_PROVIDER=${gateway.id}`,
    `export ${gateway.keyVar}=...`,
    ...(gateway.embeddings ? [] : ["export LLMWIKI_EMBEDDINGS=off"]),
    "llmwiki compile",
  ].join("\n")
  const Fact = ({ label, children }) => (
    <div>
      <dt className="text-xs font-semibold uppercase text-zinc-500 dark:text-zinc-400">{label}</dt>
      <dd className="m-0 mt-1 text-sm text-zinc-900 dark:text-zinc-100">{children}</dd>
    </div>
  )

  return (
    <section
      aria-label="Gateway picker"
      className="not-prose my-6 rounded-md border border-zinc-200 bg-zinc-50 p-5 dark:border-zinc-700 dark:bg-zinc-900"
    >
      <label htmlFor="gateway-picker" className="text-sm font-semibold text-zinc-700 dark:text-zinc-200">
        Choose a gateway
      </label>
      <select
        id="gateway-picker"
        value={selectedId}
        onChange={(event) => setSelectedId(event.target.value)}
        className="ml-3 rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm text-zinc-900 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
      >
        {gateways.map((entry) => (
          <option key={entry.id} value={entry.id}>{entry.name}</option>
        ))}
      </select>

      <div className="mt-5 rounded-md border border-zinc-200 bg-white p-5 dark:border-zinc-700 dark:bg-zinc-950">
        <h3 className="m-0 text-lg font-semibold text-zinc-950 dark:text-white">{gateway.name}</h3>
        {gateway.caution && (
          <p className="mb-0 mt-3 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
            {gateway.caution}
          </p>
        )}
        <dl className="mt-4 grid gap-4 sm:grid-cols-3">
          <Fact label="Key variable"><code>{gateway.keyVar}</code></Fact>
          <Fact label="Default model"><code>{gateway.defaultModel}</code></Fact>
          <Fact label="Embeddings">{gateway.embeddings ? "Served by this gateway" : "Use another provider"}</Fact>
        </dl>
        <p className="mb-0 mt-4 text-sm text-zinc-700 dark:text-zinc-300">
          <span className="font-semibold">What the vendor says: </span>{gateway.vendorSays}
        </p>
        <pre className="mb-0 mt-4 overflow-x-auto rounded bg-zinc-950 p-3 text-xs leading-5 text-zinc-100"><code>{setupCommands}</code></pre>
        <a href={`/configuration/gateways/${gateway.id}`} className="mt-4 inline-block text-sm font-semibold text-emerald-700 dark:text-emerald-400">
          Full {gateway.name} setup →
        </a>
      </div>
    </section>
  )
}
