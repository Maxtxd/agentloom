import { defineFlow, DEFAULT_MODEL } from '../src/index.js';

function describeChange(input) {
  if (input.diff) return `Review this diff:\n\n${input.diff}`;
  if (input.path) {
    return (
      `Read the file at "${input.path}" with the read_file tool (relative to the workspace root) ` +
      'and review it.'
    );
  }
  return (
    'No diff or path was supplied. State briefly that there is nothing to review, then list ' +
    'the five checks you would run first on an unknown change.'
  );
}

/**
 * Static review with parallel specialist reviewers and a lead who merges.
 *
 *   agentloom run flows/code-review.js --mock --input path=src/index.js
 *   OPENAI_API_KEY=sk-... agentloom run flows/code-review.js --input-file pr.json
 */
export default defineFlow({
  name: 'code-review',
  description: 'Parallel security and maintainability reviews merged by a lead reviewer.',
  agents: {
    security: {
      provider: 'openai',
      model: DEFAULT_MODEL,
      system:
        'You are a security reviewer. Report only real, reachable issues with concrete file or ' +
        'line references and a fix. Classify each finding as high, medium, or low. If you find ' +
        'nothing, say so plainly.',
      tools: ['read_file', 'subagent'],
      maxSteps: 5,
    },
    maintainer: {
      provider: 'openai',
      model: DEFAULT_MODEL,
      system:
        'You are a senior maintainer reviewing for correctness, edge cases, error handling, ' +
        'naming, and test gaps. Be specific and concise. If the change is clean, say so plainly.',
      tools: ['read_file', 'subagent'],
      maxSteps: 5,
    },
    lead: {
      provider: 'openai',
      model: DEFAULT_MODEL,
      system:
        'You are the review lead. Merge the specialist reports into one ordered list of ' +
        'findings, most severe first. Deduplicate, drop anything unsupported, and end with a ' +
        'one-line verdict: approve, approve with nits, or request changes.',
      tools: [],
      maxSteps: 1,
    },
  },
  nodes: [
    {
      id: 'security_review',
      agent: 'security',
      prompt: ({ input }) => `${describeChange(input)}\n\nFocus: security.`,
    },
    {
      id: 'maintainability_review',
      agent: 'maintainer',
      prompt: ({ input }) => `${describeChange(input)}\n\nFocus: correctness and maintainability.`,
    },
    {
      id: 'final_review',
      agent: 'lead',
      deps: ['security_review', 'maintainability_review'],
      prompt: ({ results }) =>
        `## Security review\n${results.security_review.text}\n\n` +
        `## Maintainability review\n${results.maintainability_review.text}\n\n` +
        'Produce the merged review and verdict.',
    },
  ],
});
