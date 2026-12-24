import { defineFlow, DEFAULT_MODEL } from '../src/index.js';

const DEFAULT_QUESTION = 'Should a small team build its own agent orchestration layer or adopt an existing framework?';

/**
 * Three independent advisors answer the same question in parallel from
 * different lenses, then a chair merges them into one verdict.
 *
 *   agentloom run council --input question="Should we rewrite in Rust?" --mock
 *   OPENAI_API_KEY=sk-... agentloom run council --input question="..." --input context="..."
 */
export default defineFlow({
  name: 'council',
  description: 'Three parallel advisors (optimist, skeptic, pragmatist) and a chair who delivers the verdict.',
  agents: {
    optimist: {
      provider: 'openai',
      model: DEFAULT_MODEL,
      system:
        'You are the optimist on a decision council. Argue the strongest realistic case for the ' +
        'proposal: upside, timing, leverage, and what has to be true for it to work. Be concrete ' +
        'and brief. No hedging.',
      tools: [],
      maxSteps: 1,
    },
    skeptic: {
      provider: 'openai',
      model: DEFAULT_MODEL,
      system:
        'You are the skeptic on a decision council. Attack the proposal where it is weakest: ' +
        'hidden costs, failure modes, opportunity cost, and the assumptions most likely to break. ' +
        'Be concrete and brief. No strawmen.',
      tools: [],
      maxSteps: 1,
    },
    pragmatist: {
      provider: 'openai',
      model: DEFAULT_MODEL,
      system:
        'You are the pragmatist on a decision council. Ignore ideology: describe the smallest ' +
        'concrete next step, what it would cost, how you would know it is working, and when to ' +
        'stop. Be concrete and brief.',
      tools: [],
      maxSteps: 1,
    },
    chair: {
      provider: 'openai',
      model: DEFAULT_MODEL,
      system:
        'You are the chair of a decision council. Merge the three advisor notes into one verdict: ' +
        'Recommendation, Why, Biggest risk, First move. Drop unsupported claims, note where the ' +
        'advisors disagree, and never invent facts not present in the notes.',
      tools: [],
      maxSteps: 1,
    },
  },
  nodes: [
    {
      id: 'optimist_case',
      agent: 'optimist',
      prompt: ({ input }) =>
        `Question: ${input.question || DEFAULT_QUESTION}\n` +
        (input.context ? `Context: ${input.context}\n` : '') +
        'Make the strongest case for it.',
    },
    {
      id: 'skeptic_case',
      agent: 'skeptic',
      prompt: ({ input }) =>
        `Question: ${input.question || DEFAULT_QUESTION}\n` +
        (input.context ? `Context: ${input.context}\n` : '') +
        'Make the strongest case against it.',
    },
    {
      id: 'pragmatist_case',
      agent: 'pragmatist',
      prompt: ({ input }) =>
        `Question: ${input.question || DEFAULT_QUESTION}\n` +
        (input.context ? `Context: ${input.context}\n` : '') +
        'Give the practical path.',
    },
    {
      id: 'verdict',
      agent: 'chair',
      deps: ['optimist_case', 'skeptic_case', 'pragmatist_case'],
      prompt: ({ input, results }) =>
        `Question: ${input.question || DEFAULT_QUESTION}\n\n` +
        `## For\n${results.optimist_case.text}\n\n` +
        `## Against\n${results.skeptic_case.text}\n\n` +
        `## Practical path\n${results.pragmatist_case.text}\n\n` +
        'Deliver the council verdict.',
    },
  ],
});
