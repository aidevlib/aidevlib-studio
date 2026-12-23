// oxlint-disable-next-line no-control-regex
const ANSI_INTRODUCER_PATTERN = /[\u001b\u0090\u0098\u009b\u009d-\u009f]/
// oxlint-disable-next-line no-control-regex
const CSI_SEQUENCE_PATTERN = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g
// oxlint-disable-next-line no-control-regex
const ESCAPE_SEQUENCE_PATTERN = /\u001b[ -/]*[0-~]/g

/**
 * Strips CSI and short ANSI escape sequences at display time while leaving OSC/DCS strings
 * untouched so truncated output never swallows trailing text up to a later terminator.
 */
export function stripToolAnsiSequences(output: string): string {
  if (!ANSI_INTRODUCER_PATTERN.test(output)) return output
  return output.replace(CSI_SEQUENCE_PATTERN, '').replace(ESCAPE_SEQUENCE_PATTERN, '')
}
