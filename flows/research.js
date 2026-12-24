import { defineFlow, DEFAULT_MODEL } from '../src/index.js';

const DEFAULT_TOPIC = 'local-first multi-agent orchestration';

/**
 * Plan -> two research angles in parallel -> synthesized brief.
 *
 * Run locally with no API keys:
 *   agentloom run flows/research.js --mock --input topic="agent memory"
 *
 * Run against a real provider:
 *   OPENAI_API_KEY=sk-... agentloom run flows/research.js --input topic="agent memory"
 */
export default defineFlow({
  name: 'research',
  description: 'Plans a topic, researches two angles in parallel, then synthesizes a brief.',
  agents: {
    planner: {
      provider: 'openai',
      model: DEFAULT_MODEL,
      system:
        'You are a research planner. Given a topic and audience, return 3-5 sharp, answerable ' +
        'research questions as a numbered list. No preamble.',
      tools: [],
      maxSteps: 1,
    },
    researcher: {
      provider: 'openai',
      model: DEFAULT_MODEL,
      system:
        'You are a careful researcher. Answer only the questions assigned to you. Be concrete: ' +
        'facts, numbers, trade-offs, named projects. If a narrow sub-question would save work, ' +
        'use the subagent tool to delegate it and fold the answer back into your response.',
      tools: ['subagent'],
      maxSteps: 4,
    },
    writer: {
      provider: 'openai',
      model: DEFAULT_MODEL,
      system:
        'You are a technical writer. Merge the research notes into a tight brief with sections: ' +
        'Summary, Key findings, Risks and open questions, Recommendation. Do not invent facts ' +
        'that are not present in the notes.',
      maxSteps: 1,
    },
  },
  nodes: [
    {
      id: 'plan',
      agent: 'planner',
      prompt: ({ input }) =>
        `Topic: ${input.topic || DEFAULT_TOPIC}\n` +
        `Audience: ${input.audience || 'engineers'}\n` +
        'Return the research questions.',
    },
    {
      id: 'landscape',
      agent: 'researcher',
      deps: ['plan'],
      prompt: ({ input, results }) =>
        `Topic: ${input.topic || DEFAULT_TOPIC}\n` +
        `Research questions:\n${results.plan.text}\n\n` +
        'Angle: state of the art, prior art, and the main competing approaches. Answer the ' +
        'questions from this angle only.',
    },
    {
      id: 'risks',
      agent: 'researcher',
      deps: ['plan'],
      prompt: ({ input, results }) =>
        `Topic: ${input.topic || DEFAULT_TOPIC}\n` +
        `Research questions:\n${results.plan.text}\n\n` +
        'Angle: risks, failure modes, security concerns, and open problems. Answer the ' +
        'questions from this angle only.',
    },
    {
      id: 'brief',
      agent: 'writer',
      deps: ['landscape', 'risks'],
      prompt: ({ input, results }) =>
        `Topic: ${input.topic || DEFAULT_TOPIC}\n\n` +
        `## Landscape notes\n${results.landscape.text}\n\n` +
        `## Risks notes\n${results.risks.text}\n\n` +
        'Write the final brief.',
    },
  ],
});
