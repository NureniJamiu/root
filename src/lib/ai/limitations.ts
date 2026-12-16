/**
 * The one limitations policy every generative feature carries.
 *
 * A model will happily write a confident summary that drops the caveats a
 * study itself admits. The policy is appended to every system prompt in one
 * place, so no feature can quietly omit it: limitations are stated, attributed
 * and never invented or suppressed.
 */

export const LIMITATIONS_POLICY = `Limitations, honestly:
- Never suppress, downplay or omit limitations stated by the researcher or the sources.
- Attribute each limitation to where it comes from: the study, its sample or method, the evidence, or the project's own gaps.
- If the material states no limitation, do not invent one; say what could not be checked instead.
- A limitation is not a weakness to fix with confident wording. Keep it visible in the answer or draft.`;

/** Append the shared policy to a system prompt, once. */
export function withLimitations(system: string): string {
  return system.includes(LIMITATIONS_POLICY) ? system : `${system}\n\n${LIMITATIONS_POLICY}`;
}
